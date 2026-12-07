// Service worker: starts the picker, captures and crops the screenshot, talks to the native bridge.
importScripts(
  'lib/crop.js',
  'lib/bytes.js',
  'lib/capture.js',
  'lib/targets.js',
  'lib/imagewait.js',
  'lib/segment.js',
  'lib/scene.js',
  'lib/component.js',
  'lib/history.js',
  'scene-main.js',
  'component-main.js',
);

const HOST = 'com.pick_and_pass.bridge';
const NATIVE_TIMEOUT_MS = 15000;
const NATIVE_SEND_TIMEOUT_MS = 35000; // a send to Rex can take the host up to 25 s; it stops pasting by then
// The picker's fetch gives up after 3 s; this leaves room for encoding and the message hop.
const IMAGE_WAIT_MS = 4500;
const {
  cropRect,
  fitWithin,
  toBase64,
  guardImage,
  nativeError,
  createImageWaits,
  smartBox,
  cleanScene,
  cleanComponent,
} = globalThis.P2C;
const { sendStatus, storedPick, pickBytes, openDb, savePick, getPick, deletePick, addSend, prune, pickUnused } =
  globalThis.P2C;
const { getSend, restagePick, cutLabel, targetLabel, basename } = globalThis.P2C;

// tabId -> {token, shotUrl}: the screenshot a probe took, which the pick of that smart box reuses.
const probes = new Map();
// captureVisibleTab calls made (the e2e test reads this).
globalThis.__p2cCaptures = 0;

// tabId -> Promise<{pickId, thumb, size}>; the same record is kept in chrome.storage.session in case this worker restarts.
const staging = new Map();
const stagingNonces = new Map(); // tabId -> the secret of the prompt frame of the pick in staging (also in the record)
const stagingTokens = new Map(); // tabId -> the picker's token of the pick in staging, so a picker cancel names it

// The staging of a pick waits here for the picker's image message (lib/imagewait.js).
const imageWaits = createImageWaits(IMAGE_WAIT_MS);

// An adapter that has not answered by then is left behind (a page can make it loop).
const SCENE_TIMEOUT_MS = 500;
const isCoord = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e6;

// What the page's own chart library says is at `at` (viewport css px), or undefined: the option is off, the adapter
// threw or was slow, or the result failed cleanScene. Only a point and the picked element's rect go to the page, never the prompt.
// Everything that comes back is page data (untrusted).
async function sceneFor(tabId, at) {
  if (!at || !isCoord(at.x) || !isCoord(at.y)) return undefined;
  const r = at.rect;
  if (!r || !['x', 'y', 'width', 'height'].every((k) => isCoord(r[k]))) return undefined;
  try {
    if (!(await chrome.storage.local.get({ sceneAdapters: true })).sceneAdapters) return undefined;
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(resolve, SCENE_TIMEOUT_MS);
    });
    const run = chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      world: 'MAIN',
      func: p2cScene,
      args: [at.x, at.y, { x: r.x, y: r.y, width: r.width, height: r.height }],
    });
    run.catch(() => {});
    try {
      return cleanScene((await Promise.race([run, late]))?.[0]?.result);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return undefined;
  }
}

// What the page's frontend framework (React/Vue/Svelte/Angular/Astro) says owns the picked element, or undefined.
// Only the selector, optional same-origin frame selectors and fallback point/rect go to the page, never the prompt.
async function componentFor(tabId, info) {
  if (!info || typeof info.selector !== 'string') return undefined;
  const frameSelectors = Array.isArray(info.frame?.selectors) ? info.frame.selectors : null;
  const at = info.componentAt;
  const safeAt =
    !frameSelectors &&
    at &&
    isCoord(at.x) &&
    isCoord(at.y) &&
    at.rect &&
    ['x', 'y', 'width', 'height'].every((k) => isCoord(at.rect[k]))
      ? {
          x: at.x,
          y: at.y,
          rect: { x: at.rect.x, y: at.rect.y, width: at.rect.width, height: at.rect.height },
        }
      : null;
  try {
    if (!(await chrome.storage.local.get({ componentInspector: true })).componentInspector) return undefined;
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(resolve, SCENE_TIMEOUT_MS);
    });
    const run = chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      world: 'MAIN',
      func: p2cComponent,
      args: [info.selector, frameSelectors, safeAt],
    });
    run.catch(() => {});
    try {
      return cleanComponent((await Promise.race([run, late]))?.[0]?.result);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return undefined;
  }
}

async function startPicker(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['lib/selector.js', 'lib/bytes.js', 'lib/capture.js', 'lib/place.js', 'lib/canvas.js', 'picker.js'],
  });
}
globalThis.startPicker = startPicker;

async function activeTabId() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab?.id;
}

async function startFrom(tab) {
  const tabId = tab?.id ?? (await activeTabId());
  if (tabId === undefined) return;
  try {
    await startPicker(tabId);
    clearBadge(tabId);
  } catch (err) {
    console.warn('pick-and-pass: cannot start the picker on this page:', err.message);
    showBlocked(tabId);
  }
}

const DEFAULT_TITLE = 'Pick an element to pass to your coding agent'; // manifest action.default_title
const blockedTimers = new Map();
function showBlocked(tabId) {
  clearTimeout(blockedTimers.get(tabId));
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#b91c1c' }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: '!' }).catch(() => {});
  chrome.action
    .setTitle({
      tabId,
      title: "Pick and Pass can't run on this page (browser pages and the Chrome Web Store are off limits).",
    })
    .catch(() => {});
  blockedTimers.set(
    tabId,
    setTimeout(() => {
      blockedTimers.delete(tabId);
      clearBadge(tabId);
    }, 5000),
  );
}
function clearBadge(tabId) {
  clearTimeout(blockedTimers.get(tabId));
  blockedTimers.delete(tabId);
  chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
  chrome.action.setTitle({ tabId, title: DEFAULT_TITLE }).catch(() => {});
}

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'start-pick') startFrom(tab);
  if (command === 'open-history') chrome.tabs.create({ url: chrome.runtime.getURL('history.html') });
});
chrome.action.onClicked.addListener((tab) => startFrom(tab));

// One native request; rejects with a plain message on a missing host, a timeout or {ok:false}.
// Every request carries the owner's keep-picks setting (options page) as retentionDays.
async function native(msg) {
  const { retentionDays } = await chrome.storage.local.get({ retentionDays: 7 });
  const timeout = msg.op === 'pick-folder' ? 125000 : msg.op === 'send' ? NATIVE_SEND_TIMEOUT_MS : NATIVE_TIMEOUT_MS;
  return nativeCall({ ...msg, retentionDays }, timeout);
}

function nativeCall(msg, timeoutMs = NATIVE_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`The bridge did not answer within ${timeoutMs / 1000} seconds`)),
      timeoutMs,
    );
    chrome.runtime.sendNativeMessage(HOST, msg, (reply) => {
      clearTimeout(timer);
      const err = chrome.runtime.lastError;
      if (err) return reject(new Error(nativeError(err.message)));
      if (!reply) return reject(new Error('The bridge sent no reply'));
      if (reply.ok === false) return reject(new Error(reply.error));
      resolve(reply);
    });
  });
}

async function canvasBlob(bitmap, crop, size, type) {
  const canvas = new OffscreenCanvas(size.width, size.height);
  canvas.getContext('2d').drawImage(bitmap, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, size.width, size.height);
  return canvas.convertToBlob({ type });
}

// --- history (IndexedDB of this extension; settings historyOn and historyDays) ---
let historyDb;
const history = () => {
  if (!historyDb) {
    const p = openDb().then((db) => {
      // A closed connection (deleted or upgraded elsewhere) is opened anew next time.
      const reset = () => {
        if (historyDb === p) historyDb = undefined;
      };
      db.addEventListener('versionchange', reset);
      db.addEventListener('close', reset);
      return db;
    });
    p.catch(() => {
      if (historyDb === p) historyDb = undefined;
    });
    historyDb = p;
  }
  return historyDb;
};
const historySettings = () => chrome.storage.local.get({ historyOn: true, historyDays: 30 });

// The bridge copy and the history copy of a pick nobody will send (best effort).
async function dropStaged(pickId) {
  try {
    await native({ op: 'discard', pickId });
  } catch {}
  try {
    const db = await history();
    if (await pickUnused(db, pickId)) await deletePick(db, pickId);
  } catch {}
}

// Keeps the picked page data for resend. Never fails the pick.
async function keepPick(record, pick) {
  try {
    if (!(await historySettings()).historyOn) return;
    const stored = storedPick(pick);
    await savePick(await history(), {
      pickId: record.pickId,
      t: Date.now(),
      bytes: pickBytes(stored, record.thumb), // after storedPick: a dropped image must not count
      thumb: record.thumb,
      pick: stored,
    });
  } catch {}
}

// The picks that a prompt has open (chrome.storage.session pending:<tab>): prune keeps them however old they are.
async function openPickIds() {
  const all = await chrome.storage.session.get(null);
  return Object.entries(all)
    .filter(([k, v]) => k.startsWith('pending:') && typeof v?.pickId === 'string')
    .map(([, v]) => v.pickId);
}

// Only these extension pages may send a message type that acts on the history or the bridge's copies.
// (The history page and the prompt iframe are extension pages, but both can sit in a tab, so check the url, not sender.tab.)
const fromPage = (sender, ...pages) => {
  if (sender?.id !== chrome.runtime.id || typeof sender.url !== 'string') return false;
  try {
    const u = new URL(sender.url);
    const base = new URL(chrome.runtime.getURL(''));
    return u.origin === base.origin && pages.some((p) => u.pathname === `/${p}`);
  } catch {
    return false;
  }
};
const NOT_ALLOWED = 'This message is not allowed from here';
const NOT_ACTIVE = 'Bring this tab to the front, then pick again.';
// The picker: this extension's content script in the top frame of a tab (never an extension page).
const fromPicker = (sender) =>
  sender?.id === chrome.runtime.id &&
  sender.frameId === 0 &&
  Number.isInteger(sender.tab?.id) &&
  !String(sender.url ?? '').startsWith(chrome.runtime.getURL(''));
// The prompt of this tab: a page can frame prompt.html with any ?tab=, but the frame's own tab is what counts, and
// only the real frame knows the pick's secret (the picker puts it in the iframe's fragment, which no request carries).
const sameText = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && a === b;
// `gone`: a message that only closes or cancels is also allowed when the tab has no pick record at all (nothing to
// read or send then, and the prompt must still be able to close itself).
async function fromPrompt(msg, sender, gone = false) {
  if (!fromPage(sender, 'prompt.html') || !Number.isInteger(msg?.tabId) || msg.tabId !== sender.tab?.id) return false;
  const key = `pending:${msg.tabId}`;
  const nonce = stagingNonces.get(msg.tabId) ?? (await chrome.storage.session.get(key))[key]?.nonce;
  const given = new URLSearchParams(new URL(sender.url).hash.slice(1)).get('n');
  if (nonce === undefined) return gone;
  return typeof nonce === 'string' && sameText(given, nonce);
}
const pickerOnly = (fn) => async (msg, sender) => {
  if (!fromPicker(sender)) throw new Error(NOT_ALLOWED);
  return fn(msg, sender);
};
const promptOnly =
  (fn, gone = false) =>
  async (msg, sender) => {
    if (!(await fromPrompt(msg, sender, gone))) throw new Error(NOT_ALLOWED);
    return fn(msg, sender);
  };
const only = (pages, fn) => async (msg, sender) => {
  if (!fromPage(sender, ...pages)) throw new Error(NOT_ALLOWED);
  return fn(msg, sender);
};

// The target of a resend as the prompt would build it; the bridge validates it again.
function resendTarget(t) {
  const isNew = t?.kind === 'new-session';
  const cleanOpt = (v) => (typeof v === 'string' && /^[A-Za-z0-9._[\]-]{1,60}$/.test(v) ? v : undefined);
  const model = isNew ? cleanOpt(t.model) : undefined;
  const effort = isNew ? cleanOpt(t.effort) : undefined;
  return {
    kind: t?.kind,
    blockId: t?.blockId,
    herdrId: t?.herdrId,
    modId: t?.modId,
    sessionId: t?.sessionId,
    cwd: t?.cwd,
    label: cutLabel(String(t?.label ?? (isNew ? basename(t?.cwd) : targetLabel(t ?? {})) ?? '')),
    ...(t?.kind === 'desktop' && (t.mode === 'copy' || t.mode === 'link') && { mode: t.mode }),
    ...(isNew && typeof t.agent === 'string' && { agent: t.agent.slice(0, 20) }),
    ...(isNew && typeof t.terminal === 'string' && { terminal: t.terminal.slice(0, 40) }),
    ...(model && { model }),
    ...(effort && { effort }),
  };
}

const cut = (v, n) => (typeof v === 'string' ? v.slice(0, n) : undefined);
const TARGET_KEYS = [
  'kind',
  'label',
  'modId',
  'blockId',
  'herdrId',
  'sessionId',
  'cwd',
  'agent',
  'model',
  'effort',
  'terminal',
  'mode',
  'via',
];

// Adds one send to the history, prunes, and tells an open history page. Never fails the send.
async function recordSend(msg, reply, error) {
  try {
    const { historyOn, historyDays } = await historySettings();
    if (!historyOn) return;
    const db = await history();
    const stored = await getPick(db, msg.pickId);
    let origin;
    try {
      origin = new URL(stored?.pick?.url).origin;
    } catch {}
    const target = Object.fromEntries(
      TARGET_KEYS.filter((k) => msg.target?.[k] !== undefined).map((k) => [k, msg.target[k]]),
    );
    await addSend(db, {
      t: Date.now(),
      pickId: msg.pickId,
      bridgePickId: msg.bridgePickId ?? msg.pickId,
      ...(msg.resentFrom !== undefined && { resentFrom: msg.resentFrom }),
      origin,
      prompt: msg.prompt,
      target,
      submit: msg.submit,
      status: sendStatus(msg.target?.kind, reply, error?.message),
      ...(reply?.detail && { detail: cut(reply.detail, 500) }),
      ...(error && { error: cut(error.message, 500) }),
      attachments: (Array.isArray(msg.attachments) ? msg.attachments : [])
        .slice(0, 5)
        .map((a) => ({ name: cut(a?.name, 200), bytes: Number(a?.bytes) || 0 })),
    });
    await prune(db, { days: historyDays, pinned: await openPickIds() });
    chrome.runtime.sendMessage({ type: 'history-changed' }).catch(() => {});
  } catch {}
}

// Applies the history limits; runs at every worker start, when historyOn or historyDays changes and after each send.
async function pruneHistory() {
  try {
    const { historyDays } = await historySettings();
    const r = await prune(await history(), { days: historyDays, pinned: await openPickIds() });
    if (r.sendIds.length || r.pickIds.length) chrome.runtime.sendMessage({ type: 'history-changed' }).catch(() => {});
  } catch {}
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.historyDays || changes.historyOn)) pruneHistory();
});
pruneHistory();

// Crops the screenshot, stages it through the bridge and records the pick for the prompt page.
async function stagePick(tabId, info, shotUrl, imagePromise, sceneAt) {
  const scenePromise = sceneFor(tabId, sceneAt);
  const componentPromise = componentFor(tabId, info);
  const bitmap = await createImageBitmap(await (await fetch(shotUrl)).blob());
  let crop;
  let png;
  let thumbBlob;
  try {
    crop = cropRect({ rect: info.rect, viewport: info.viewport, image: bitmap });
    png = await canvasBlob(bitmap, crop, fitWithin(crop.sw, crop.sh, 2000), 'image/png');
    thumbBlob = await canvasBlob(bitmap, crop, fitWithin(crop.sw, crop.sh, 320), 'image/jpeg');
  } finally {
    bitmap.close();
  }
  const shotPng = toBase64(await png.arrayBuffer());
  const rest = (info.html?.length ?? 0) + (info.text?.length ?? 0) + JSON.stringify(info.styles ?? {}).length;
  const image = await imagePromise;
  const scene = await scenePromise;
  const component = await componentPromise;
  const pick = {
    url: info.url,
    selector: info.selector,
    tag: info.tag,
    rect: info.rect,
    viewport: info.viewport,
    scale: crop.scale,
    clipped: crop.clipped,
    region: info.region,
    regionSource: info.regionSource,
    canvas: info.canvas,
    scene,
    component,
    frame: info.frame,
    shotPng,
    html: info.html,
    styles: info.styles,
    text: info.text,
    image: guardImage(image, shotPng.length + rest),
  };
  let staged;
  try {
    staged = await native({ op: 'stage', pick });
  } catch (err) {
    // Bridge not installed yet: fall back to browser-only clipboard mode so users can copy picks immediately.
    if (!String(err?.message ?? '').startsWith('Bridge not installed.')) throw err;
    staged = null;
  }
  // A newer pick, a cancel or the tab going away replaced this one while it staged: drop it and record nothing.
  if (stagingTokens.get(tabId) !== info.token) {
    if (staged) await dropStaged(staged.pickId);
    throw new Error('This pick was replaced by a newer one');
  }
  const compSummary = component
    ? {
        framework: component.framework,
        name: component.name,
        ...(component.file ? { file: component.file } : {}),
        ...(component.line ? { line: component.line } : {}),
      }
    : undefined;
  const record = staged
    ? {
        pickId: staged.pickId,
        thumb: `data:image/jpeg;base64,${toBase64(await thumbBlob.arrayBuffer())}`,
        size: { width: Math.round(info.rect.width), height: Math.round(info.rect.height) },
        ...(compSummary ? { component: compSummary } : {}),
        nonce: info.nonce, // the secret of the prompt frame (survives a worker restart); never sent to a page or the prompt
        token: info.token, // the picker's name for this pick; a cancel from it carries the same
      }
    : {
        localOnly: true,
        pickId: null,
        thumb: `data:image/jpeg;base64,${toBase64(await thumbBlob.arrayBuffer())}`,
        size: { width: Math.round(info.rect.width), height: Math.round(info.rect.height) },
        ...(compSummary ? { component: compSummary } : {}),
        localCtx: {
          url: info.url,
          selector: info.selector,
          frame: info.frame,
          rect: info.rect,
          clipped: crop.clipped,
          region: info.region,
          regionSource: info.regionSource,
          component,
          scene,
          html: typeof info.html === 'string' ? info.html.slice(0, 4000) : undefined,
          text: typeof info.text === 'string' ? info.text.slice(0, 1000) : undefined,
          styles: info.styles,
        },
        nonce: info.nonce,
        token: info.token,
      };
  if (staged) await keepPick(record, pick);
  // A newer pick, a cancel or the tab going away replaced this one while it staged: drop it and record nothing.
  if (stagingTokens.get(tabId) !== info.token) {
    if (staged) await dropStaged(staged.pickId);
    throw new Error('This pick was replaced by a newer one');
  }
  await chrome.storage.session.set({ [`pending:${tabId}`]: record });
  return record;
}

// A screenshot of the visible tab. Chrome allows two captures a second; one retry after the pause it asks for.
async function captureTab(windowId) {
  for (let attempt = 0; ; attempt++) {
    try {
      globalThis.__p2cCaptures++;
      return await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
    } catch (err) {
      if (attempt > 0 || !String(err.message).includes('MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND')) throw err;
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
  }
}

// The box (viewport css px) of the object at msg.point inside msg.rect, or null; keeps the screenshot for the pick.
async function onProbe(msg, sender) {
  if (!sender.tab.active) throw new Error(NOT_ACTIVE);
  const tabId = sender.tab.id;
  const shotUrl = await captureTab(sender.tab.windowId);
  const bitmap = await createImageBitmap(await (await fetch(shotUrl)).blob());
  let crop;
  let img;
  try {
    crop = cropRect({ rect: msg.rect, viewport: msg.viewport, image: bitmap });
    const canvas = new OffscreenCanvas(crop.sw, crop.sh);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, crop.sw, crop.sh);
    img = ctx.getImageData(0, 0, crop.sw, crop.sh);
  } finally {
    bitmap.close();
  }
  const seed = {
    x: (msg.point.x - Math.max(0, msg.rect.x)) * crop.scale,
    y: (msg.point.y - Math.max(0, msg.rect.y)) * crop.scale,
  };
  const box = smartBox(img, seed);
  const alive = await chrome.tabs.get(tabId).then(
    () => true,
    () => false,
  );
  if (alive) probes.set(tabId, { token: msg.token, shotUrl });
  if (!box) return { ok: true, box: null };
  return {
    ok: true,
    box: {
      x: (crop.sx + box.x) / crop.scale,
      y: (crop.sy + box.y) / crop.scale,
      width: box.width / crop.scale,
      height: box.height / crop.scale,
    },
  };
}

async function onPicked(msg, sender) {
  if (!sender.tab.active) return { type: 'error', error: NOT_ACTIVE };
  if (typeof msg.nonce !== 'string' || !/^[0-9a-f]{32}$/.test(msg.nonce))
    return { type: 'error', error: 'The pick has no valid prompt secret' };
  const tabId = sender.tab.id;
  stagingNonces.set(tabId, msg.nonce); // before the capture: a page-framed prompt of this tab must find the secret already
  let shotUrl;
  const probe = probes.get(tabId);
  probes.delete(tabId);
  try {
    shotUrl = msg.probeToken && probe?.token === msg.probeToken ? probe.shotUrl : await captureTab(sender.tab.windowId);
  } catch (err) {
    if (stagingNonces.get(tabId) === msg.nonce) stagingNonces.delete(tabId);
    return { type: 'error', error: err.message };
  }
  if (stagingNonces.get(tabId) !== msg.nonce) return { type: 'error', error: 'This pick was replaced by a newer one' };
  const imagePromise = msg.imageUrl ? imageWaits.expect(tabId, msg.token, msg.imageUrl) : undefined;
  const staged = stagePick(tabId, msg, shotUrl, imagePromise, sender.frameId === 0 ? msg.sceneAt : undefined);
  staged.catch(() => {});
  staging.set(tabId, staged);
  stagingTokens.set(tabId, msg.token);
  return { type: 'captured', tabId };
}

// A send has started for the tab's current pick: from now on a cancel or a gone tab only forgets it (D1).
async function markSent(tabId, pickId) {
  try {
    const rec = await currentPick(tabId);
    if (rec.pickId !== pickId) return;
    rec.sent = true;
    const key = `pending:${tabId}`;
    if ((await chrome.storage.session.get(key))[key]?.pickId === pickId)
      await chrome.storage.session.set({ [key]: rec });
  } catch {}
}

async function currentPick(tabId) {
  const pending = staging.get(tabId);
  if (pending) return pending;
  const saved = (await chrome.storage.session.get(`pending:${tabId}`))[`pending:${tabId}`];
  if (!saved) throw new Error('No picked element for this tab');
  return saved;
}

// Drops the pick record; tells the page to remove its prompt iframe unless the picker itself asked (it is gone already).
// `only`: the staging entry the caller saw when it began; a newer pick for the tab (a stale cancel that is still
// awaiting) is left alone, or its folder would be untracked and a later Esc could not discard it.
async function forget(tabId, opts = {}) {
  const { notify = true } = opts;
  if ('only' in opts && staging.get(tabId) !== opts.only) return;
  if ('onlyNonce' in opts && stagingNonces.get(tabId) !== opts.onlyNonce) return;
  imageWaits.drop(tabId);
  probes.delete(tabId);
  staging.delete(tabId);
  stagingTokens.delete(tabId);
  stagingNonces.delete(tabId);
  await chrome.storage.session.remove(`pending:${tabId}`);
  if (notify) await chrome.tabs.sendMessage(tabId, { type: 'close' }).catch(() => {});
}

// A cancel names the pick it cancels: the prompt by its pickId (null until it has loaded it), the picker by the
// token of the pick it sent (kept in the pick's record, so it still matches after the service worker restarts).
// One that names none (the hover Esc) drops only any probe screenshot and leaves any earlier pick's record alone;
// one that names a pick that is no longer the tab's current pick (a slow, stale cancel) leaves the newer pick alone.
async function onCancel(tabId, notify, { pickId: named, token } = {}) {
  if (named === undefined && token === undefined) {
    probes.delete(tabId);
    if (notify) await chrome.tabs.sendMessage(tabId, { type: 'close' }).catch(() => {});
    return;
  }
  const seen = staging.get(tabId);
  const seenNonce = stagingNonces.get(tabId);
  // A pick still in staging that this cancel names (stagingTokens is a cache of the record's token): a cancel must not
  // wait for its slow image. A named pickId only exists once staging is over, so there is no image wait to drop.
  if (named === null || (token !== undefined && stagingTokens.get(tabId) === token)) imageWaits.drop(tabId);
  try {
    const current = await currentPick(tabId);
    if (named === undefined ? current.token !== token : named !== null && named !== current.pickId) return;
    if (stagingNonces.get(tabId) === seenNonce) imageWaits.drop(tabId);
    const { pickId } = current;
    if (pickId && !current.sent) await dropStaged(pickId);
  } catch {}
  await forget(tabId, { notify, only: seen, onlyNonce: seenNonce });
}

// The tab closed or its page went away: the prompt went with it. The pick goes like a cancel, unless it was sent (D1, D2).
// `token`: the pick the caller decided on; a newer pick that landed meanwhile is left alone.
async function dropTab(tabId, token) {
  const seen = staging.get(tabId);
  const seenNonce = stagingNonces.get(tabId);
  let rec;
  try {
    rec = await currentPick(tabId);
  } catch {}
  const now = rec?.token ?? stagingTokens.get(tabId);
  if (token !== undefined && now !== undefined && now !== token) return;
  if (rec?.pickId && !rec.sent) await dropStaged(rec.pickId);
  await forget(tabId, { notify: false, only: seen, onlyNonce: seenNonce });
}

// Drops the tab's pick when the picker in its top frame no longer holds it (a reload or navigation removed it).
async function checkTab(tabId) {
  const key = `pending:${tabId}`;
  const token = stagingTokens.get(tabId) ?? (await chrome.storage.session.get(key))[key]?.token;
  if (token === undefined) return;
  let alive;
  try {
    alive = (await chrome.tabs.sendMessage(tabId, { type: 'alive' }, { frameId: 0 }))?.token;
  } catch {}
  if (alive !== token) await dropTab(tabId, token);
}

// At every worker start: the saved picks of tabs that are gone, or whose page went away, are dropped.
async function checkAllTabs() {
  const all = await chrome.storage.session.get(null);
  for (const key of Object.keys(all)) {
    const m = /^pending:(\d+)$/.exec(key);
    if (!m) continue;
    const tabId = Number(m[1]);
    const exists = await chrome.tabs.get(tabId).then(
      () => true,
      () => false,
    );
    await (exists ? checkTab(tabId) : dropTab(tabId));
  }
}

const handlers = {
  picked: pickerOnly(onPicked),
  probe: pickerOnly(onProbe),
  image: pickerOnly(async (msg, sender) => {
    imageWaits.deliver(sender.tab.id, msg.token, msg.image);
    return { ok: true };
  }),
  getPick: promptOnly(async (msg) => {
    const { nonce, ...pick } = await currentPick(msg.tabId);
    return { ok: true, pick };
  }),
  ping: only(['options.html'], async () => ({ ok: true, ...(await native({ op: 'ping' })) })),
  pickFolder: promptOnly(async () => ({ ok: true, ...(await native({ op: 'pick-folder' })) })),
  // history.html is not web-accessible; prompt.html is, so it must present the tab's per-pick nonce.
  targets: async (msg, sender) => {
    if (!fromPage(sender, 'history.html') && !(await fromPrompt(msg, sender))) throw new Error(NOT_ALLOWED);
    return { ok: true, ...(await native({ op: 'targets' })) };
  },
  send: promptOnly(async (msg) => {
    if ((await currentPick(msg.tabId)).pickId !== msg.pickId) throw new Error(NOT_ALLOWED);
    await markSent(msg.tabId, msg.pickId);
    let reply;
    let failure;
    try {
      reply = await native({
        op: 'send',
        pickId: msg.pickId,
        prompt: msg.prompt,
        target: msg.target,
        submit: msg.submit,
      });
    } catch (err) {
      failure = err;
    }
    await recordSend(msg, reply, failure);
    if (failure) throw failure;
    const { ok, detail, queued } = reply;
    return { ok, detail, queued };
  }),
  // The file bytes go to the bridge only; the reply is {file, type, bytes} for the chip.
  attach: promptOnly(async (msg) => {
    if ((await currentPick(msg.tabId)).pickId !== msg.pickId) throw new Error(NOT_ALLOWED);
    const { ok, file, type, bytes } = await native({
      op: 'attach',
      pickId: msg.pickId,
      name: msg.name,
      base64: msg.base64,
    });
    return { ok, file, type, bytes };
  }),
  // The history page deleted the last entry of a pick: drop the bridge's copy too (best effort, the caller ignores a failure).
  discard: only(['history.html'], async (msg) => {
    // A prompt still has this pick open: Delete all must not take its files away.
    if ((await openPickIds()).includes(msg.pickId)) return { ok: true, kept: true };
    await native({ op: 'discard', pickId: msg.pickId });
    return { ok: true };
  }),
  // Sends the stored prompt and pick again, to the chosen target: stages the pick anew (the stored pick is untrusted).
  resend: only(['history.html'], async (msg) => {
    const db = await history();
    const s = await getSend(db, msg.id);
    if (!s) throw new Error('This entry no longer exists.');
    const stored = await getPick(db, s.pickId);
    if (!stored?.pick) {
      const { historyDays } = await historySettings();
      throw new Error(`This entry's page data is no longer kept. History keeps it for ${historyDays} days.`);
    }
    const target = resendTarget(msg.target);
    const submit = target.kind === 'new-session' || target.kind === 'herdr-pane' || msg.submit === true;
    const staged = await native({
      op: 'stage',
      pick: restagePick(stored.pick, { cleanScene, cleanComponent, guardImage }),
    });
    let reply;
    let failure;
    try {
      reply = await native({ op: 'send', pickId: staged.pickId, prompt: s.prompt, target, submit });
    } catch (err) {
      failure = err;
    }
    await recordSend(
      { pickId: s.pickId, bridgePickId: staged.pickId, resentFrom: s.id, prompt: s.prompt, target, submit },
      reply,
      failure,
    );
    if (failure) throw failure;
    const { ok, detail, queued } = reply;
    return { ok, detail, queued };
  }),
  detach: promptOnly(async (msg) => {
    if ((await currentPick(msg.tabId)).pickId !== msg.pickId) throw new Error(NOT_ALLOWED);
    const { ok } = await native({ op: 'detach', pickId: msg.pickId, file: msg.file });
    return { ok };
  }),
  nudge: promptOnly(async (msg) => {
    await chrome.tabs.sendMessage(msg.tabId, { type: 'nudge', dx: msg.dx, dy: msg.dy });
    return { ok: true };
  }),
  resize: promptOnly(async (msg) => {
    await chrome.tabs.sendMessage(msg.tabId, { type: 'resize', height: msg.height });
    return { ok: true };
  }),
  dropProbe: pickerOnly(async (msg, sender) => {
    probes.delete(sender.tab.id);
    return { ok: true };
  }),
  close: promptOnly(async (msg) => {
    const tabId = msg.tabId;
    const seen = staging.get(tabId);
    const seenNonce = stagingNonces.get(tabId);
    // A close names its pick; one for an older pick leaves the current one open.
    if (msg.pickId !== undefined) {
      const current = await currentPick(tabId).catch(() => undefined);
      if (current && current.pickId !== msg.pickId) return { ok: true };
    }
    await forget(tabId, { only: seen, onlyNonce: seenNonce });
    return { ok: true };
  }, true),
  cancel: async (msg, sender) => {
    if (await fromPrompt(msg, sender, true)) await onCancel(msg.tabId, true, { pickId: msg.pickId });
    else if (fromPicker(sender)) await onCancel(sender.tab.id, false, { token: msg.token });
    else throw new Error(NOT_ALLOWED);
    return { ok: true };
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = Object.hasOwn(handlers, msg?.type) ? handlers[msg.type] : undefined;
  if (!handler) return false;
  handler(msg, sender).then(sendResponse, (err) => sendResponse({ ok: false, error: err.message }));
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  dropTab(tabId).catch(() => {});
});
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading') probes.delete(tabId);
  if (info.status) checkTab(tabId).catch(() => {});
});
checkAllTabs().catch(() => {});
