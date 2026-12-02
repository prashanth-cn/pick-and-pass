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
  optionText,
  expandHome,
  newSessionTargets,
  modAsPane,
  MOD_NOTE,
  modQueuedText,
  sessionOptions,
  pickTerminal,
} = globalThis.P2C;
const { toBase64 } = globalThis.P2C;
const OTHER = 'new-other';
// The same limits and texts as the bridge (bridge/store.mjs); the bridge checks them again.
const ATTACH_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf', 'txt', 'md', 'csv', 'json', 'log'];
const MAX_FILES = 5;
const MAX_FILE = 10 * 1024 * 1024;
const MAX_TOTAL = 20 * 1024 * 1024;

const promptBox = $('prompt');
const select = $('target');
const submitBox = $('submit');
const sendBtn = $('send');
const folderBox = $('folder');
const optsBox = $('session-opts');
const termSel = $('terminal');
const modelSel = $('model');
const effortSel = $('effort');
const status = $('status');
const chipsBox = $('chips');
const dropBox = $('drop');
const fileInput = $('files');

let pick = null;
let mods = [];
let panes = [];
let rexError = '';
let sessions = [];
let terminals = [];
let savedTerminal = '';
let desktop = false; // the bridge found Claude desktop
const DESKTOP = { kind: 'desktop' };
const DESKTOP_LINK = { kind: 'desktop', mode: 'link' };
let newTargets = [];
let home = '';
let recent = {};
let sending = false;
let sent = false; // the send went out: Esc and ✕ close the box and never discard the pick
let uploads = 0; // attach and detach requests queued or running
let queue = Promise.resolve();
let attached = []; // {file, name, bytes}: the chips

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

function option(group, value, text) {
  const opt = document.createElement('option');
  opt.value = value;
  opt.textContent = text;
  group.append(opt);
}

function renderTargets() {
  termSel.textContent = '';
  for (const t of terminals) option(termSel, t.id, t.name);
  termSel.value = pickTerminal(terminals, savedTerminal);
  select.textContent = '';
  if (mods.length) {
    const modGroup = document.createElement('optgroup');
    modGroup.label = 'Claude Code sessions (mod)';
    for (const t of orderTargets(mods, recent)) option(modGroup, targetKey(t), optionText(t, home));
    select.append(modGroup);
  }
  const running = document.createElement('optgroup');
  running.label = 'Claude in Rex panes';
  for (const t of orderTargets(panes, recent)) option(running, targetKey(t), optionText(t, home));
  if (terminals.length) {
    const fresh = document.createElement('optgroup');
    fresh.label = 'New session';
    newTargets = newSessionTargets({ panes: [...mods.map(modAsPane), ...panes], sessions, recent, home });
    for (const t of newTargets) option(fresh, targetKey(t), `New session in ${tildePath(t.cwd, home)}`);
    option(fresh, OTHER, 'New session in another folder…');
    select.append(running, fresh);
  } else {
    newTargets = [];
    select.append(running);
  }
  if (desktop) {
    const app = document.createElement('optgroup');
    app.label = 'Claude desktop';
    option(app, targetKey(DESKTOP), 'Claude desktop (copy, then paste with Cmd+V)');
    option(app, targetKey(DESKTOP_LINK), 'Claude desktop: new session (prompt filled in)');
    select.append(app);
  }
  if (select.options.length === 0) {
    select.disabled = true;
    onTargetChange();
    setStatus(
      'No running Claude sessions and no terminal found. Install a terminal or Rex, then run "just install" again.',
    );
    return;
  }
  // The newest used entry, else the first running pane, else the first new-session entry.
  // The desktop entries only count when they were used before.
  const used = desktop ? [DESKTOP, DESKTOP_LINK].filter((t) => recent[targetKey(t)] !== undefined) : [];
  const first = preselect([...mods, ...panes, ...used], newTargets, recent);
  select.value = first ? targetKey(first) : terminals.length ? OTHER : select.options[0].value;
  select.disabled = false;
  onTargetChange();
  if (rexError) setStatus(`Rex panes not listed: ${rexError}`);
  else if (mods.length === 0 && panes.length === 0)
    setStatus('No running Claude sessions found. You can start a new one.');
}

// A new session ignores "Press Enter after pasting" (the prompt is Claude's first message), so the box is hidden.
function onTargetChange({ focus = false } = {}) {
  const isNew = select.value.startsWith('new:') || select.value === OTHER;
  const isDesktop = select.value === targetKey(DESKTOP) || select.value === targetKey(DESKTOP_LINK);
  submitBox.parentElement.hidden = isNew || isDesktop;
  optsBox.hidden = !isNew;
  sendBtn.textContent = isNew ? 'Start session' : 'Send';
  folderBox.hidden = select.value !== OTHER;
  select.title = select.value.startsWith('mod:') ? MOD_NOTE : '';
  if (focus && !folderBox.hidden) folderBox.focus();
}

// What the bridge gets for the chosen option; null when "another folder" has no path yet.
function chosenTarget() {
  if (select.value === OTHER) {
    const path = folderBox.value.trim();
    if (!path) return null;
    const cwd = expandHome(path, home);
    return { ...(newTargets[0]?.sessionId && { sessionId: newTargets[0].sessionId }), kind: 'new-session', cwd };
  }
  if (select.value === targetKey(DESKTOP)) return DESKTOP;
  if (select.value === targetKey(DESKTOP_LINK)) return DESKTOP_LINK;
  return (
    newTargets.find((t) => targetKey(t) === select.value) ??
    mods.find((t) => targetKey(t) === select.value) ??
    panes.find((t) => targetKey(t) === select.value)
  );
}

function refresh() {
  const busy = sending || sent;
  sendBtn.disabled = busy || uploads > 0 || !pick || select.disabled;
  $('attach').disabled = busy || !pick;
  $('history').disabled = !pick;
  submitBox.disabled = !pick;
  for (const b of chipsBox.querySelectorAll('button')) b.disabled = busy;
}

const kbText = (bytes) => `${Math.ceil(bytes / 1024)} KB`;

function renderChips() {
  chipsBox.textContent = '';
  chipsBox.hidden = attached.length === 0;
  for (const a of attached) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    const label = document.createElement('span');
    label.className = 'chip-name';
    label.textContent = `${a.name} (${kbText(a.bytes)})`;
    label.title = a.name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '✕';
    remove.setAttribute('aria-label', `Remove ${a.name}`);
    remove.addEventListener('click', () => removeFile(a));
    chip.append(label, remove);
    chipsBox.append(chip);
  }
}

// Every attach and detach runs strictly after the one before: the bridge checks the 5-file and 20 MB limits with a
// read-then-write of context.json, so parallel requests could exceed them.
function enqueue(job) {
  uploads++;
  refresh();
  const run = queue.then(job);
  queue = run
    .catch(() => {})
    .then(() => {
      uploads--;
      refresh();
    });
  return run;
}

function checkFile(name, size) {
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  if (!ATTACH_EXTS.includes(ext))
    throw new Error(`${name}: this file type is not supported (images, PDF and text files only).`);
  if (size > MAX_FILE) throw new Error(`${name} is larger than 10 MB.`);
  if (attached.length >= MAX_FILES) throw new Error(`Too many files: at most ${MAX_FILES}.`);
  if (attached.reduce((n, a) => n + a.bytes, 0) + size > MAX_TOTAL)
    throw new Error('Attachments are limited to 20 MB in total.');
}

const PASTED_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
};
// A pasted file often has no name; the extension comes from its type, and an unknown type gets .bin (refused by checkFile).
const pastedName = (type) => `pasted.${PASTED_EXT[type] ?? 'bin'}`;

async function attachOne(file) {
  const name = file.name || pastedName(file.type);
  checkFile(name, file.size);
  setStatus(`Attaching ${name}…`);
  const base64 = toBase64(await file.arrayBuffer());
  const reply = await ask({ type: 'attach', pickId: pick.pickId, name, base64 });
  if (!reply?.ok) throw new Error(reply?.error ?? 'No answer from the extension');
  attached.push({ file: reply.file, name, bytes: reply.bytes });
  renderChips();
}

// One file after the other; a refused file does not stop the rest, and the first refusal is what the status shows.
async function addFiles(fileList) {
  const files = [...fileList];
  if (!files.length || !pick || sending || sent) return;
  await enqueue(async () => {
    const errors = [];
    for (const file of files) {
      try {
        await attachOne(file);
      } catch (err) {
        errors.push(err.message);
      }
    }
    if (errors.length) failure(errors[0]);
    else setStatus('');
  });
}

async function removeFile(a) {
  if (!pick || sending || sent) return;
  await enqueue(async () => {
    try {
      const reply = await ask({ type: 'detach', pickId: pick.pickId, file: a.file });
      if (!reply?.ok) throw new Error(reply?.error ?? 'No answer from the extension');
      attached = attached.filter((x) => x !== a);
      renderChips();
      setStatus('');
    } catch (err) {
      failure(err.message);
    }
  });
  promptBox.focus();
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
      attachments: attached.map(({ name, bytes }) => ({ name, bytes })),
      target: {
        kind: target.kind,
        blockId: target.blockId,
        modId: target.modId,
        sessionId: target.sessionId,
        cwd: target.cwd,
        label: cutLabel(isNew ? basename(target.cwd) : targetLabel(target)),
        ...(target.mode && { mode: target.mode }),
        ...(isNew && { terminal: termSel.value, ...sessionOptions(modelSel.value, effortSel.value) }),
      },
    });
    if (!reply?.ok) throw new Error(reply?.error ?? 'No answer from the extension');
    sent = true;
    $('close').setAttribute('aria-label', 'Close');
    setStatus(target.kind === 'mod' && reply.queued ? modQueuedText(cutLabel(targetLabel(target))) : reply.detail);
    recent[targetKey(target)] = Date.now();
    const keep = Object.entries(recent)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20);
    await chrome.storage.local.set({
      recent: Object.fromEntries(keep),
      submit: submitBox.checked,
      ...(isNew && { sessionModel: modelSel.value, sessionEffort: effortSel.value, sessionTerminal: termSel.value }),
    });
    setTimeout(() => ask({ type: 'close', pickId: pick.pickId }), 1200);
  } catch (err) {
    failure(err.message);
    sending = false;
    refresh();
  }
}

// Once a send has started (or finished), Esc and ✕ close the box while the send runs and keep the pick for Claude (D1).
const cancel = () => {
  if (sent || sending) return ask({ type: 'close', pickId: pick.pickId });
  return ask({ type: 'cancel', pickId: pick?.pickId ?? null });
};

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
$('attach').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const picked = [...fileInput.files];
  fileInput.value = '';
  addFiles(picked);
});
const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
document.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dropBox.hidden = false;
});
document.addEventListener('dragleave', (e) => {
  if (e.relatedTarget === null) dropBox.hidden = true;
});
document.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dropBox.hidden = true;
  addFiles(e.dataTransfer.files);
});
promptBox.addEventListener('paste', (e) => {
  if (!e.clipboardData?.files.length) return;
  e.preventDefault();
  addFiles(e.clipboardData.files);
});
select.addEventListener('change', () => onTargetChange({ focus: true }));
sendBtn.addEventListener('click', send);
$('close').addEventListener('click', cancel);
$('history').addEventListener('click', () => {
  if (!pick) return;
  chrome.tabs.create({ url: chrome.runtime.getURL('history.html') });
});
submitBox.addEventListener('change', () => {
  if (!pick) return;
  chrome.storage.local.set({ submit: submitBox.checked });
});

async function init() {
  refresh();
  promptBox.focus();
  const saved = await chrome.storage.local.get({
    submit: true,
    recent: {},
    sessionModel: '',
    sessionEffort: '',
    sessionTerminal: '',
  });
  submitBox.checked = saved.submit;
  // A stored value outside the lists (an edited store) falls back to default.
  modelSel.value = sessionOptions(saved.sessionModel, '').model ?? '';
  effortSel.value = sessionOptions('', saved.sessionEffort).effort ?? '';
  savedTerminal = saved.sessionTerminal;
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
    terminals = r.terminals ?? [];
    desktop = r.desktop === true;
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
