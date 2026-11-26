// Service worker: starts the picker, captures and crops the screenshot, talks to the native bridge.
importScripts('lib/crop.js', 'lib/bytes.js', 'lib/capture.js', 'lib/targets.js');

const HOST = 'com.pick_to_claude.bridge';
const NATIVE_TIMEOUT_MS = 15000;
// The picker's fetch gives up after 3 s; this leaves room for encoding and the message hop.
const IMAGE_WAIT_MS = 3500;
const { cropRect, fitWithin, toBase64, guardImage, nativeError } = globalThis.P2C;

// tabId -> Promise<{pickId, thumb, size}>; the same record is kept in chrome.storage.session in case this worker restarts.
const staging = new Map();

// tabId -> {token, resolve}: the staging that waits for the picker's image message of that pick.
const imageWaits = new Map();

// A promise of the image for pick `token`: the picker's message, an error after IMAGE_WAIT_MS, or undefined when the pick is dropped.
function expectImage(tabId, token, url) {
  imageWaits.get(tabId)?.resolve(undefined);
  return new Promise((resolve) => {
    const finish = (image) => {
      clearTimeout(timer);
      if (imageWaits.get(tabId)?.token === token) imageWaits.delete(tabId);
      resolve(image);
    };
    const timer = setTimeout(() => finish({ url, error: 'the image did not arrive in time' }), IMAGE_WAIT_MS);
    imageWaits.set(tabId, { token, resolve: finish });
  });
}

async function startPicker(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['lib/selector.js', 'lib/bytes.js', 'lib/capture.js', 'picker.js'],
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
  } catch (err) {
    console.warn('pick-to-claude: cannot start the picker on this page:', err.message);
  }
}

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'start-pick') startFrom(tab);
});
chrome.action.onClicked.addListener((tab) => startFrom(tab));

// One native request; rejects with a plain message on a missing host, a timeout or {ok:false}.
function native(msg) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The bridge did not answer within 15 seconds')), NATIVE_TIMEOUT_MS);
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

// Crops the screenshot, stages it through the bridge and records the pick for the prompt page.
async function stagePick(tabId, info, shotUrl, imagePromise) {
  const bitmap = await createImageBitmap(await (await fetch(shotUrl)).blob());
  const crop = cropRect({ rect: info.rect, viewport: info.viewport, image: bitmap });
  const png = await canvasBlob(bitmap, crop, fitWithin(crop.sw, crop.sh, 2000), 'image/png');
  const thumbBlob = await canvasBlob(bitmap, crop, fitWithin(crop.sw, crop.sh, 320), 'image/jpeg');
  const shotPng = toBase64(await png.arrayBuffer());
  const rest = (info.html?.length ?? 0) + (info.text?.length ?? 0) + JSON.stringify(info.styles ?? {}).length;
  const image = await imagePromise;
  const staged = await native({
    op: 'stage',
    pick: {
      url: info.url,
      selector: info.selector,
      tag: info.tag,
      rect: info.rect,
      viewport: info.viewport,
      scale: crop.scale,
      clipped: crop.clipped,
      region: info.region,
      shotPng,
      html: info.html,
      styles: info.styles,
      text: info.text,
      image: guardImage(image, shotPng.length + rest),
    },
  });
  const record = {
    pickId: staged.pickId,
    thumb: `data:image/jpeg;base64,${toBase64(await thumbBlob.arrayBuffer())}`,
    size: { width: Math.round(info.rect.width), height: Math.round(info.rect.height) },
  };
  await chrome.storage.session.set({ [`pending:${tabId}`]: record });
  return record;
}

async function onPicked(msg, sender) {
  const tabId = sender.tab.id;
  const imagePromise = msg.imageUrl ? expectImage(tabId, msg.token, msg.imageUrl) : undefined;
  let shotUrl;
  try {
    shotUrl = await chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: 'png' });
  } catch (err) {
    imageWaits.get(tabId)?.resolve(undefined);
    return { type: 'error', error: err.message };
  }
  const staged = stagePick(tabId, msg, shotUrl, imagePromise);
  staged.catch(() => {});
  staging.set(tabId, staged);
  return { type: 'captured', tabId };
}

async function currentPick(tabId) {
  const pending = staging.get(tabId);
  if (pending) return pending;
  const saved = (await chrome.storage.session.get(`pending:${tabId}`))[`pending:${tabId}`];
  if (!saved) throw new Error('No picked element for this tab');
  return saved;
}

// Drops the pick record; tells the page to remove its prompt iframe unless the picker itself asked (it is gone already).
async function forget(tabId, { notify = true } = {}) {
  imageWaits.get(tabId)?.resolve(undefined);
  staging.delete(tabId);
  await chrome.storage.session.remove(`pending:${tabId}`);
  if (notify) await chrome.tabs.sendMessage(tabId, { type: 'close' }).catch(() => {});
}

async function onCancel(tabId, notify) {
  imageWaits.get(tabId)?.resolve(undefined); // a cancel must not wait for a slow image
  try {
    const { pickId } = await currentPick(tabId);
    await native({ op: 'discard', pickId });
  } catch {}
  await forget(tabId, { notify });
}

const handlers = {
  picked: onPicked,
  image: async (msg, sender) => {
    const wait = imageWaits.get(sender.tab?.id);
    if (wait?.token === msg.token) wait.resolve(msg.image);
    return { ok: true };
  },
  getPick: async (msg) => ({ ok: true, pick: await currentPick(msg.tabId) }),
  targets: async () => ({ ok: true, ...(await native({ op: 'targets' })) }),
  send: async (msg) => {
    const { ok, detail, queued } = await native({
      op: 'send',
      pickId: msg.pickId,
      prompt: msg.prompt,
      target: msg.target,
      submit: msg.submit,
    });
    return { ok, detail, queued };
  },
  close: async (msg, sender) => {
    await forget(msg.tabId ?? sender.tab?.id);
    return { ok: true };
  },
  cancel: async (msg, sender) => {
    await onCancel(msg.tabId ?? sender.tab?.id, msg.tabId !== undefined);
    return { ok: true };
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  handler(msg, sender).then(sendResponse, (err) => sendResponse({ ok: false, error: err.message }));
  return true;
});
