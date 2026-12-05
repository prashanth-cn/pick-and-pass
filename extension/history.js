// History page: the sends kept in this extension's IndexedDB. Every string that came from a page or a session
// (prompt, selector, URL, target and attachment names, error text) is set with textContent or an attribute, never as HTML.
const $ = (id) => document.getElementById(id);
const { targetKey, tildePath, openDb, listSends, getPick, deleteSend, deletePick, clearAll, pickUnused, pickIds } =
  globalThis.P2C;
const {
  optionText,
  targetLabel,
  cutLabel,
  basename,
  orderTargets,
  modAsPane,
  newSessionTargets,
  sessionOptions,
  pickAgent,
  pickTerminal,
  modQueuedText,
  MODELS,
  EFFORTS,
} = globalThis.P2C;

const STATUS_LABELS = {
  sent: 'Sent',
  delivered: 'Delivered',
  queued: 'Queued',
  unconfirmed: 'Unconfirmed',
  failed: 'Failed',
};
const KIND_LABELS = {
  mod: 'Claude Code',
  'rex-pane': 'Rex pane',
  'herdr-pane': 'Herdr',
  'new-session': 'New session',
  desktop: 'Claude desktop',
  clipboard: 'Clipboard',
};

const content = $('content');
const statusLine = $('status-line');
let db;
let sends = [];
let shortcut = 'the toolbar button';
const expanded = new Set();
const openForms = new Map(); // send id -> its open Resend box, kept across re-renders
const thumbCache = new Map(); // pick id -> thumbnail data URL ('' = none): a re-render does not read the pick record again
let shotUrl;

function el(tag, { text, cls, attrs } = {}, ...kids) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  for (const [k, v] of Object.entries(attrs ?? {})) node.setAttribute(k, v);
  node.append(...kids.filter(Boolean));
  return node;
}

function say(text, error = false) {
  statusLine.textContent = text;
  statusLine.className = error ? 'error' : 'muted';
}

// No home folder is stored with a send, so guess it from the path (/Users/me, /home/me).
const tilde = (cwd) => tildePath(cwd, cwd?.match(/^\/(?:Users|home)\/[^/]+/)?.[0]);
const labelOf = (s) =>
  s.target?.label || (s.target?.cwd ? s.target.cwd.split('/').filter(Boolean).pop() : '') || 'Unknown target';
const kindLabel = (s) => KIND_LABELS[s.target?.kind] ?? s.target?.kind ?? 'Unknown';

function matches(s, { q, kind, status }) {
  if (kind && s.target?.kind !== kind) return false;
  if (status && s.status !== status) return false;
  if (!q) return true;
  const hay = [s.prompt, s.origin, s.target?.label, s.target?.cwd].filter(Boolean).join('\n').toLowerCase();
  return hay.includes(q.toLowerCase());
}

const filters = () => ({ q: $('q').value.trim(), kind: $('kind').value, status: $('status').value });

// Thumbnails are read one row at a time, when the row scrolls into view (a pick record also holds its screenshot).
const thumbs = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    thumbs.unobserve(e.target);
    loadThumb(e.target);
  }
});

async function loadThumb(box) {
  try {
    const id = box.dataset.pick;
    if (!thumbCache.has(id)) {
      const pick = await getPick(db, id);
      thumbCache.set(id, pick?.thumb?.startsWith('data:image/jpeg;base64,') ? pick.thumb : '');
    }
    const thumb = thumbCache.get(id);
    if (!thumb) return;
    const img = el('img', { attrs: { alt: 'Screenshot of the picked element', src: thumb } });
    box.textContent = '';
    box.append(img);
  } catch {}
}

function thumbBox(s) {
  const box = el('div', { cls: 'thumb', text: 'No preview' });
  box.dataset.pick = s.pickId;
  thumbs.observe(box);
  return box;
}

function row(s) {
  const prompt = el('button', {
    cls: 'prompt',
    text: s.prompt,
    attrs: {
      type: 'button',
      'aria-expanded': String(expanded.has(s.id)),
      title: expanded.has(s.id) ? 'Show less of the prompt' : 'Show the whole prompt',
    },
  });
  prompt.addEventListener('click', () => {
    if (expanded.delete(s.id)) prompt.setAttribute('aria-expanded', 'false');
    else {
      expanded.add(s.id);
      prompt.setAttribute('aria-expanded', 'true');
    }
    prompt.title = expanded.has(s.id) ? 'Show less of the prompt' : 'Show the whole prompt';
  });
  const note = s.error ?? s.detail;
  const attachments = s.attachments?.length ?? 0;
  const buttons = el('div', { cls: 'actions' });
  const add = (label, fn, cls) => {
    const b = el('button', { text: label, cls, attrs: { type: 'button' } });
    b.addEventListener('click', fn);
    buttons.append(b);
  };
  const formBox = openForms.get(s.id) ?? el('div', { cls: 'resend' });
  if (!openForms.has(s.id)) formBox.hidden = true;
  add('Resend', () => toggleResend(s, formBox));
  add('Open screenshot', () => openScreenshot(s));
  add('Copy prompt', () => copyPrompt(s));
  add('Delete', () => removeSend(s), 'danger');
  const li = el(
    'li',
    { cls: 'row' },
    thumbBox(s),
    el(
      'div',
      { cls: 'body' },
      el(
        'div',
        { cls: 'meta' },
        el('span', { cls: 'target', text: labelOf(s) }),
        el('span', { cls: 'badge', text: kindLabel(s) }),
        el('span', {
          cls: `badge status-badge ${s.status}`,
          text: STATUS_LABELS[s.status] ?? String(s.status),
          attrs: note ? { title: note } : {},
        }),
        s.origin && el('span', { cls: 'muted', text: s.origin }),
        el('time', { cls: 'muted', text: new Date(s.t).toLocaleString() }),
      ),
      prompt,
      note && el('div', { cls: s.error ? 'note error' : 'note', text: note }),
      attachments > 0 &&
        el('div', {
          cls: 'note',
          text: `${attachments} ${attachments === 1 ? 'attachment' : 'attachments'} (not kept)`,
        }),
      buttons,
      formBox,
    ),
  );
  li.dataset.id = String(s.id);
  return li;
}

// --- resend: the stored prompt and pick to the same or another target ---
const OTHER_NEW = 'new-session';
const OPTION_LABELS = { model: 'Model', effort: 'Effort' };

// {key, text, target}[] in groups: the row's own target first, then Claude Code sessions, Rex panes, new sessions, desktop.
// The lists and the model and effort values are the prompt's (lib/targets.js), and the bridge checks them again.
function resendChoices(
  s,
  { mods = [], panes = [], sessions = [], desktop = false, terminals = [], home = '' },
  recent,
) {
  const out = [];
  const seen = new Set();
  const add = (target, text) => {
    const key = targetKey(target);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ key, text, target });
  };
  const own = s.target ?? {};
  const live = [...mods, ...panes].find((t) => own.kind && targetKey(t) === targetKey(own));
  const deskCopy = 'Claude desktop (copy, then paste with Cmd+V)';
  const deskLink = 'Claude desktop: new session (prompt filled in)';
  if (own.kind === 'new-session' && own.cwd && terminals.length) {
    add(
      { kind: 'new-session', cwd: own.cwd, ...(own.sessionId && { sessionId: own.sessionId }) },
      `New session in ${tildePath(own.cwd, home)}`,
    );
  } else if (own.kind === 'desktop' && desktop) {
    add(
      own.mode === 'link' ? { kind: 'desktop', mode: 'link' } : { kind: 'desktop' },
      own.mode === 'link' ? deskLink : deskCopy,
    );
  } else if (live) add(live, optionText(live, home));
  for (const t of orderTargets(mods, recent)) add(t, optionText(t, home));
  for (const t of orderTargets(panes, recent)) add(t, optionText(t, home));
  if (terminals.length) {
    for (const t of newSessionTargets({ panes: [...mods.map(modAsPane), ...panes], sessions, recent, home }))
      add(t, `New session in ${tildePath(t.cwd, home)}`);
  }
  if (desktop) {
    add({ kind: 'desktop' }, deskCopy);
    add({ kind: 'desktop', mode: 'link' }, deskLink);
  }
  add({ kind: 'clipboard' }, 'Copy to clipboard');
  return out;
}

async function toggleResend(s, box) {
  if (!box.hidden) {
    box.hidden = true;
    box.textContent = '';
    openForms.delete(s.id);
    return;
  }
  box.hidden = false;
  openForms.set(s.id, box);
  box.textContent = 'Loading targets…';
  let reply;
  let recent = {};
  let savedTerminal = '';
  let savedAgent = '';
  try {
    reply = await chrome.runtime.sendMessage({ type: 'targets' });
    if (!reply?.ok) throw new Error(reply?.error ?? 'No answer from the extension');
    ({
      recent,
      sessionTerminal: savedTerminal,
      sessionAgent: savedAgent,
    } = await chrome.storage.local.get({ recent: {}, sessionTerminal: '', sessionAgent: '' }));
  } catch (err) {
    box.textContent = `Failed: ${err.message}`;
    box.className = 'resend error';
    return;
  }
  box.className = 'resend';
  buildResend(
    s,
    box,
    resendChoices(s, reply, recent),
    reply.terminals ?? [],
    savedTerminal,
    reply.agents ?? [],
    savedAgent,
  );
}

function buildResend(s, box, choices, terminals = [], savedTerminal = '', agents = [], savedAgent = '') {
  box.textContent = '';
  const select = el('select', { attrs: { 'aria-label': 'Target', class: 'resend-target' } });
  for (const c of choices) select.append(el('option', { text: c.text, attrs: { value: c.key } }));
  const fallbackAgent = { id: 'claude', name: 'Claude Code', models: MODELS, efforts: EFFORTS };
  const agentList = agents.length ? agents : [fallbackAgent];
  const agentSel = el('select', { attrs: { 'aria-label': 'Agent' } });
  for (const a of agentList) agentSel.append(el('option', { text: a.name, attrs: { value: a.id } }));
  agentSel.value = pickAgent(agentList, s.target?.agent ?? savedAgent);
  const currentAgent = () => agentList.find((a) => a.id === agentSel.value) ?? agentList[0] ?? fallbackAgent;
  const fillOption = (sel, name, list, value) => {
    sel.textContent = '';
    sel.append(el('option', { text: `${OPTION_LABELS[name]}: default`, attrs: { value: '' } }));
    for (const v of list) sel.append(el('option', { text: v, attrs: { value: v } }));
    sel.value = list.includes(value) ? value : '';
  };
  const model = el('select', { attrs: { 'aria-label': OPTION_LABELS.model } });
  const effort = el('select', { attrs: { 'aria-label': OPTION_LABELS.effort } });
  const syncAgent = (wantModel = model.value, wantEffort = effort.value) => {
    const a = currentAgent();
    fillOption(model, 'model', a.models ?? MODELS, wantModel);
    fillOption(effort, 'effort', a.efforts ?? EFFORTS, wantEffort);
  };
  syncAgent(s.target?.model, s.target?.effort);
  agentSel.addEventListener('change', () => syncAgent());
  const terminal = el('select', { attrs: { 'aria-label': 'Start in' } });
  for (const t of terminals) terminal.append(el('option', { text: t.name, attrs: { value: t.id } }));
  terminal.value = pickTerminal(terminals, s.target?.terminal ?? savedTerminal);
  const opts = el('span', { cls: 'resend-opts' }, agentSel, terminal, model, effort);
  const submit = el('input', { attrs: { type: 'checkbox' } });
  submit.checked = s.submit !== false;
  const submitLabel = el('label', { cls: 'check' }, submit, ' Press Enter after pasting');
  const send = el('button', { text: 'Send', attrs: { type: 'button' } });
  const result = el('p', { cls: 'muted', attrs: { role: 'status' } });
  const chosen = () => choices.find((c) => c.key === select.value);
  const onChange = () => {
    const kind = chosen()?.target.kind;
    opts.hidden = kind !== 'new-session';
    submitLabel.hidden = kind === 'new-session' || kind === 'herdr-pane' || kind === 'desktop' || kind === 'clipboard';
    send.textContent = kind === 'new-session' ? 'Start session' : 'Send';
  };
  select.addEventListener('change', onChange);
  if (choices.length === 0) {
    result.textContent = 'No target is available. Start a Claude Code session or install a terminal, then try again.';
    send.disabled = true;
  }
  onChange();
  send.addEventListener('click', async () => {
    const c = chosen();
    if (!c) return;
    const t = c.target;
    const isNew = t.kind === 'new-session';
    send.disabled = true;
    result.className = 'muted';
    result.textContent = 'Sending…';
    try {
      const r = await chrome.runtime.sendMessage({
        type: 'resend',
        id: s.id,
        submit: isNew || t.kind === 'herdr-pane' || submit.checked,
        target: {
          kind: t.kind,
          blockId: t.blockId,
          herdrId: t.herdrId,
          modId: t.modId,
          sessionId: t.sessionId,
          cwd: t.cwd,
          label: cutLabel(isNew ? basename(t.cwd) : targetLabel(t)),
          ...(t.kind === 'desktop' && t.mode && { mode: t.mode }),
          ...(isNew && {
            agent: currentAgent().id,
            terminal: terminal.value,
            ...sessionOptions(model.value, effort.value, currentAgent().models, currentAgent().efforts),
          }),
        },
      });
      if (!r?.ok) throw new Error(r?.error ?? 'No answer from the extension');
      result.textContent = t.kind === 'mod' && r.queued ? modQueuedText(cutLabel(targetLabel(t))) : r.detail;
    } catch (err) {
      result.className = 'error';
      result.textContent = `Failed: ${err.message}`;
    }
    send.disabled = false;
  });
  box.append(
    select,
    opts,
    submitLabel,
    send,
    (s.attachments?.length ?? 0) > 0 && el('p', { cls: 'muted', text: 'Attachments are not resent.' }),
    result,
  );
}

// {header, items}[] in the order the newest send of each group appears.
function groupsOf(list) {
  const groups = new Map();
  for (const s of list) {
    const t = s.target ?? {};
    const key = t.kind === 'mod' ? `mod:${t.modId}` : t.kind === 'desktop' ? 'desktop' : targetKey(t);
    if (!groups.has(key)) {
      const cwd = t.cwd ? ` — ${tilde(t.cwd)}` : '';
      groups.set(key, { header: `${labelOf(s)}${cwd}`, items: [] });
    }
    groups.get(key).items.push(s);
  }
  return [...groups.values()];
}

function listOf(items) {
  return el('ul', { cls: 'list' }, ...items.map(row));
}

function emptyBlock(title, text, button) {
  const box = el('div', { cls: 'empty' }, el('strong', { text: title }), el('div', { cls: 'muted', text }));
  if (button) {
    const b = el('button', { text: button.label, attrs: { type: 'button' } });
    b.addEventListener('click', button.run);
    box.append(b);
  }
  return box;
}

function draw() {
  thumbs.disconnect();
  content.textContent = '';
  content.setAttribute('aria-busy', 'false');
  const shown = sends.filter((s) => matches(s, filters()));
  $('count').textContent =
    sends.length === 0
      ? ''
      : shown.length === sends.length
        ? `${sends.length} ${sends.length === 1 ? 'entry' : 'entries'}`
        : `Showing ${shown.length} of ${sends.length}`;
  $('clear').disabled = sends.length === 0;
  if (sends.length === 0) {
    content.append(
      emptyBlock('Nothing here yet', `No sends yet. Pick an element with ${shortcut} and send it to Claude.`),
    );
    return;
  }
  if (shown.length === 0) {
    content.append(
      emptyBlock('No matches', 'No entries match the search and filters.', {
        label: 'Clear filters',
        run: () => {
          $('q').value = '';
          $('kind').value = '';
          $('status').value = '';
          render();
          $('q').focus();
        },
      }),
    );
    return;
  }
  if (!$('group').checked) {
    content.append(listOf(shown));
    return;
  }
  for (const g of groupsOf(shown)) content.append(el('section', {}, el('h2', { text: g.header }), listOf(g.items)));
}

// Re-renders keep open Resend boxes (with their status) and the focus (E5).
function render() {
  const focused = document.activeElement;
  const row = focused?.closest?.('li.row');
  const key =
    row &&
    (focused.classList.contains('prompt') ? '.prompt' : focused.closest('.actions') ? focused.textContent : null);
  for (const id of openForms.keys()) if (!sends.some((s) => s.id === id)) openForms.delete(id);
  draw();
  if (focused?.isConnected) {
    if (document.activeElement !== focused) focused.focus();
    return;
  }
  const fresh = row && content.querySelector(`li.row[data-id="${row.dataset.id}"]`);
  if (!fresh || !key) return;
  const target =
    key === '.prompt'
      ? fresh.querySelector('.prompt')
      : [...fresh.querySelectorAll('.actions button')].find((b) => b.textContent === key);
  target?.focus();
}

function showError(err) {
  thumbs.disconnect();
  content.textContent = '';
  content.setAttribute('aria-busy', 'false');
  content.append(
    emptyBlock('Could not read the history', `${err?.message ?? err}. Reload this page to try again.`, {
      label: 'Retry',
      run: load,
    }),
  );
}

function showLoading() {
  content.setAttribute('aria-busy', 'true');
  content.textContent = '';
  for (let i = 0; i < 3; i++) content.append(el('div', { cls: 'skeleton' }));
}

async function load({ quiet = false } = {}) {
  if (!quiet) showLoading();
  try {
    if (!db) {
      db = await openDb();
      const mine = db;
      db.addEventListener('versionchange', () => {
        if (db === mine) db = undefined;
      });
    }
    sends = await listSends(db);
    render();
  } catch (err) {
    db = undefined;
    showError(err);
  }
}

// base64 of the screenshot -> an object URL (revoked when the dialog closes).
function pngUrl(base64) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
}

async function openScreenshot(s) {
  const dialog = $('shot');
  const img = $('shot-img');
  try {
    const pick = await getPick(db, s.pickId);
    if (!pick?.pick?.shotPng) return say('Screenshot no longer kept.', true);
    if (shotUrl) URL.revokeObjectURL(shotUrl);
    shotUrl = pngUrl(pick.pick.shotPng);
    img.src = shotUrl;
    dialog.showModal();
  } catch (err) {
    say(`Could not open the screenshot: ${err.message}`, true);
  }
}

$('shot').addEventListener('close', () => {
  $('shot-img').removeAttribute('src');
  if (shotUrl) URL.revokeObjectURL(shotUrl);
  shotUrl = undefined;
});
$('shot-close').addEventListener('click', () => $('shot').close());
$('shot').addEventListener('click', (e) => {
  if (e.target === $('shot')) $('shot').close(); // a click on the backdrop
});

async function copyPrompt(s) {
  try {
    await navigator.clipboard.writeText(s.prompt);
    say('Copied.');
  } catch {
    say('Could not copy. Select the prompt text and copy it by hand.', true);
  }
}

async function removeSend(s) {
  try {
    await deleteSend(db, s.id);
    // The send's own resend copy goes with it; the shared pick goes with its last send.
    if (s.bridgePickId && s.bridgePickId !== s.pickId) {
      chrome.runtime.sendMessage({ type: 'discard', pickId: s.bridgePickId }).catch(() => {});
    }
    if (await pickUnused(db, s.pickId)) {
      await deletePick(db, s.pickId);
      thumbCache.delete(s.pickId);
      chrome.runtime.sendMessage({ type: 'discard', pickId: s.pickId }).catch(() => {});
    }
    sends = sends.filter((x) => x.id !== s.id);
    render();
    say('Deleted.');
  } catch (err) {
    say(`Could not delete: ${err.message}`, true);
  }
}

$('clear').addEventListener('click', () => {
  $('confirm-text').textContent = `Delete all ${sends.length} entries? This cannot be undone.`;
  $('confirm').showModal();
});
$('confirm-cancel').addEventListener('click', () => $('confirm').close());
$('confirm-ok').addEventListener('click', async () => {
  $('confirm').close();
  let bridgeIds;
  try {
    // Every bridge copy this history knows: the pick of each record and the copy each send was made from.
    bridgeIds = [...new Set([...(await pickIds(db)), ...sends.map((s) => s.bridgePickId ?? s.pickId)])];
    await clearAll(db);
    thumbCache.clear();
    sends = [];
    render();
    say('Deleted all entries.');
  } catch (err) {
    return say(`Could not delete: ${err.message}`, true);
  }
  // One at a time, a failure is ignored: the sweep removes what is left, but the prompt text should not wait for it.
  for (const pickId of bridgeIds) await chrome.runtime.sendMessage({ type: 'discard', pickId }).catch(() => {});
});

for (const id of ['q', 'kind', 'status', 'group']) $(id).addEventListener(id === 'q' ? 'input' : 'change', render);
$('open-options').addEventListener('click', () => chrome.runtime.openOptionsPage());
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && !e.metaKey && !e.ctrlKey && !/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) {
    e.preventDefault();
    $('q').focus();
  }
});

let reload;
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== 'history-changed') return;
  clearTimeout(reload);
  reload = setTimeout(() => load({ quiet: true }), 100);
});

async function init() {
  showLoading();
  chrome.commands
    .getAll()
    .then((all) => {
      shortcut = all.find((c) => c.name === 'start-pick')?.shortcut || shortcut;
      if (sends.length === 0 && db) render();
    })
    .catch(() => {});
  chrome.storage.local.get({ historyOn: true }).then(({ historyOn }) => {
    $('off').hidden = historyOn;
  });
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.historyOn) $('off').hidden = changes.historyOn.newValue !== false;
  });
  await load();
}
init();
