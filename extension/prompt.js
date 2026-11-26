// Prompt UI, shown in an iframe next to the picked element. Talks only to the service worker.
const tabId = Number(new URLSearchParams(location.search).get('tab'));
const $ = (id) => document.getElementById(id);
const {
  basename,
  targetKey,
  targetLabel,
  cutLabel,
  orderTargets,
  preselect,
  tildePath,
  expandHome,
  newSessionTargets,
  modAsPane,
  MOD_NOTE,
  modQueuedText,
} = globalThis.P2C;
const OTHER = 'new-other';

const promptBox = $('prompt');
const select = $('target');
const submitBox = $('submit');
const sendBtn = $('send');
const folderBox = $('folder');
const status = $('status');

let pick = null;
let mods = [];
let panes = [];
let rexError = '';
let sessions = [];
let newTargets = [];
let home = '';
let recent = {};
let sending = false;

function setStatus(text, isError = false) {
  status.textContent = text;
  status.className = isError ? 'error' : '';
  status.title = text;
}

// A missing bridge already comes as a full sentence; every other failure is prefixed.
function failure(text) {
  setStatus(text.startsWith('Bridge not installed.') ? text : `Failed: ${text}`, true);
}

function ask(msg) {
  return chrome.runtime.sendMessage({ tabId, ...msg });
}

function paneText(t) {
  const cwd = tildePath(t.cwd, home);
  const state = t.state === 'working' ? ' · working' : t.state === 'blocked' ? ' · waiting for you' : '';
  return `${targetLabel(t)} — ${cwd} · ${t.session}${state}`;
}

function modText(t) {
  const state = t.state === 'working' ? ' · working' : t.state === 'blocked' ? ' · waiting for you' : '';
  return `${targetLabel(t)} — ${tildePath(t.cwd, home)}${t.session ? ` · ${t.session}` : ''}${state}`;
}

function option(group, value, text) {
  const opt = document.createElement('option');
  opt.value = value;
  opt.textContent = text;
  group.append(opt);
}

function renderTargets() {
  select.textContent = '';
  if (mods.length) {
    const modGroup = document.createElement('optgroup');
    modGroup.label = 'Claude Code sessions (mod)';
    for (const t of orderTargets(mods, recent)) option(modGroup, targetKey(t), modText(t));
    select.append(modGroup);
  }
  const running = document.createElement('optgroup');
  running.label = 'Claude in Rex panes';
  for (const t of orderTargets(panes, recent)) option(running, targetKey(t), paneText(t));
  const fresh = document.createElement('optgroup');
  fresh.label = 'New session';
  newTargets = newSessionTargets({ panes: [...mods.map(modAsPane), ...panes], sessions, recent, home });
  for (const t of newTargets) option(fresh, targetKey(t), `New session in ${tildePath(t.cwd, home)}`);
  option(fresh, OTHER, 'New session in another folder…');
  select.append(running, fresh);
  // The newest used entry, else the first running pane, else the first new-session entry.
  const first = preselect([...mods, ...panes], newTargets, recent);
  select.value = first ? targetKey(first) : OTHER;
  select.disabled = false;
  onTargetChange();
  if (mods.length === 0 && panes.length === 0) setStatus('No running Claude sessions found. You can start a new one.');
  else if (rexError) setStatus(`Rex panes not listed: ${rexError}`);
}

// A new session ignores "Press Enter after pasting" (the prompt is Claude's first message), so the box is hidden.
function onTargetChange() {
  const isNew = select.value.startsWith('new:') || select.value === OTHER;
  submitBox.parentElement.hidden = isNew;
  folderBox.hidden = select.value !== OTHER;
  select.title = select.value.startsWith('mod:') ? MOD_NOTE : '';
  if (!folderBox.hidden) folderBox.focus();
}

// What the bridge gets for the chosen option; null when "another folder" has no path yet.
function chosenTarget() {
  if (select.value === OTHER) {
    const path = folderBox.value.trim();
    if (!path) return null;
    const cwd = expandHome(path, home);
    return { ...(newTargets[0]?.sessionId && { sessionId: newTargets[0].sessionId }), kind: 'new-session', cwd };
  }
  return (
    newTargets.find((t) => targetKey(t) === select.value) ??
    mods.find((t) => targetKey(t) === select.value) ??
    panes.find((t) => targetKey(t) === select.value)
  );
}

function refresh() {
  sendBtn.disabled = sending || !pick || select.disabled;
}

async function send() {
  const text = promptBox.value;
  if (sendBtn.disabled || !text.trim()) return;
  const target = chosenTarget();
  if (!target) {
    setStatus('Enter the folder path first.', true);
    folderBox.focus();
    return;
  }
  const isNew = target.kind === 'new-session';
  sending = true;
  refresh();
  setStatus('Sending…');
  try {
    const reply = await ask({
      type: 'send',
      pickId: pick.pickId,
      prompt: text,
      submit: isNew || submitBox.checked,
      target: {
        kind: target.kind,
        blockId: target.blockId,
        modId: target.modId,
        sessionId: target.sessionId,
        cwd: target.cwd,
        label: cutLabel(isNew ? basename(target.cwd) : targetLabel(target)),
      },
    });
    if (!reply?.ok) throw new Error(reply?.error ?? 'No answer from the extension');
    setStatus(target.kind === 'mod' && reply.queued ? modQueuedText(cutLabel(targetLabel(target))) : reply.detail);
    recent[targetKey(target)] = Date.now();
    const keep = Object.entries(recent)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20);
    await chrome.storage.local.set({ recent: Object.fromEntries(keep), submit: submitBox.checked });
    setTimeout(() => ask({ type: 'close' }), 1200);
  } catch (err) {
    failure(err.message);
    sending = false;
    refresh();
  }
}

const cancel = () => ask({ type: 'cancel' });

promptBox.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    send();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') cancel();
});
const NUDGES = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] };
document.addEventListener('keydown', (e) => {
  const d = e.altKey && e.shiftKey && NUDGES[e.key];
  if (!d) return;
  e.preventDefault();
  ask({ type: 'nudge', dx: d[0], dy: d[1] }).catch(() => {});
});
folderBox.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    send();
  }
});
select.addEventListener('change', onTargetChange);
sendBtn.addEventListener('click', send);
$('close').addEventListener('click', cancel);
submitBox.addEventListener('change', () => chrome.storage.local.set({ submit: submitBox.checked }));

async function init() {
  promptBox.focus();
  const saved = await chrome.storage.local.get({ submit: true, recent: {} });
  submitBox.checked = saved.submit;
  recent = saved.recent;
  const gotPick = ask({ type: 'getPick' }).then((r) => {
    if (!r?.ok) throw new Error(r?.error ?? 'No answer from the extension');
    pick = r.pick;
    $('thumb').src = r.pick.thumb;
    $('size').textContent = `${r.pick.size.width}x${r.pick.size.height} css px`;
  });
  const gotTargets = ask({ type: 'targets' }).then((r) => {
    if (!r?.ok) throw new Error(r?.error ?? 'No answer from the extension');
    mods = r.mods ?? [];
    panes = r.panes;
    rexError = r.rexError ?? '';
    sessions = r.sessions ?? [];
    home = r.home ?? '';
    renderTargets();
  });
  await Promise.all(
    [gotPick, gotTargets].map((p) =>
      p.then(refresh, (err) => {
        failure(err.message);
        refresh();
      }),
    ),
  );
}

init();
