// Prompt UI, shown in an iframe next to the picked element. Talks only to the service worker.
const tabId = Number(new URLSearchParams(location.search).get('tab'));
const $ = (id) => document.getElementById(id);
const { targetKey, targetLabel, cutLabel, orderTargets } = globalThis.P2C;

const promptBox = $('prompt');
const select = $('target');
const submitBox = $('submit');
const sendBtn = $('send');
const status = $('status');

let pick = null;
let panes = [];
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
  const cwd = home && t.cwd.startsWith(home) ? `~${t.cwd.slice(home.length)}` : t.cwd;
  const state = t.state === 'working' ? ' · working' : t.state === 'blocked' ? ' · waiting for you' : '';
  return `${targetLabel(t)} — ${cwd} · ${t.session}${state}`;
}

function renderTargets() {
  select.textContent = '';
  const group = document.createElement('optgroup');
  group.label = 'Running Claude sessions';
  for (const t of orderTargets(panes, recent)) {
    const opt = document.createElement('option');
    opt.value = targetKey(t);
    opt.textContent = paneText(t);
    group.append(opt);
  }
  select.append(group);
  select.disabled = panes.length === 0;
  if (panes.length === 0) setStatus('No running Claude sessions found in Rex.', true);
}

function refresh() {
  sendBtn.disabled = sending || !pick || panes.length === 0;
}

async function send() {
  const text = promptBox.value;
  if (sendBtn.disabled || !text.trim()) return;
  const target = panes.find((t) => targetKey(t) === select.value);
  sending = true;
  refresh();
  setStatus('Sending…');
  try {
    const reply = await ask({
      type: 'send',
      pickId: pick.pickId,
      prompt: text,
      submit: submitBox.checked,
      target: {
        kind: target.kind,
        blockId: target.blockId,
        sessionId: target.sessionId,
        label: cutLabel(targetLabel(target)),
      },
    });
    if (!reply?.ok) throw new Error(reply?.error ?? 'No answer from the extension');
    setStatus(reply.detail);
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
    panes = r.panes;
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
