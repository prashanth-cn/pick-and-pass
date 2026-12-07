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
  MODELS,
  EFFORTS,
  sessionOptions,
  pickAgent,
  pickTerminal,
} = globalThis.P2C;
const { toBase64, INSTALL_CMD, formatLocalClipboard } = globalThis.P2C;
const NEW_KEY = 'new-session';
const OTHER_FOLDER = '__other__';
// The same limits and texts as the bridge (bridge/store.mjs); the bridge checks them again.
const ATTACH_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf', 'txt', 'md', 'csv', 'json', 'log'];
const MAX_FILES = 5;
const MAX_FILE = 10 * 1024 * 1024;
const MAX_TOTAL = 20 * 1024 * 1024;

const promptBox = $('prompt');
const select = $('target');
const refreshBtn = $('refresh-targets');
const submitBox = $('submit');
const copyBtn = $('copy');
const copyLabel = copyBtn.querySelector('.copy-label');
const sendBtn = $('send');
const folderRow = $('folder-row');
const folderSel = $('folder-select');
const pickFolderBtn = $('pick-folder');
const folderBox = $('folder');
const optsBox = $('session-opts');
const agentSel = $('agent');
const termSel = $('terminal');
const modelSel = $('model');
const effortSel = $('effort');
const status = $('status');
const setupBanner = $('setup-banner');
const setupCmdEl = $('setup-cmd');
const copySetupBtn = $('copy-setup-cmd');
const chipsBox = $('chips');
const dropBox = $('drop');
const fileInput = $('files');

let pick = null;
let mods = [];
let panes = [];
let rexError = '';
let sessions = [];
let terminals = [];
let agents = [];
let savedTerminal = '';
let savedAgent = '';
let savedModel = '';
let savedEffort = '';
let desktop = false; // the bridge found Claude desktop
const CLIPBOARD = { kind: 'clipboard' };
const DESKTOP = { kind: 'desktop' };
const DESKTOP_LINK = { kind: 'desktop', mode: 'link' };
let newTargets = [];
let home = '';
let recent = {};
let sending = false;
let sent = false; // the send went out: Esc and ✕ close the box and never discard the pick
let refreshing = false;
let uploads = 0; // attach and detach requests queued or running
let queue = Promise.resolve();
let attached = []; // {file, name, bytes}: the chips

function setStatus(text, isError = false) {
  status.textContent = text;
  status.className = isError ? 'error' : '';
  status.title = text;
  syncHeight();
}

// A missing bridge already comes as a full sentence; every other failure is prefixed.
function failure(text) {
  setStatus(text.startsWith('Bridge not installed.') ? text : `Failed: ${text}`, true);
}

function ask(msg) {
  return chrome.runtime.sendMessage({ tabId, ...msg });
}

const composer = document.querySelector('.composer');
const BASE_TEXTAREA_H = 72;
let lastHeight = 0;
function syncHeight() {
  if (!composer) return;
  const cs = getComputedStyle(composer);
  const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  const gap = parseFloat(cs.rowGap) || 0;
  let h = pad;
  let visible = 0;
  for (const child of composer.children) {
    if (child.hidden || getComputedStyle(child).display === 'none') continue;
    visible++;
    if (child.classList.contains('editor')) {
      const chipsH = chipsBox.hidden ? 0 : Math.ceil(chipsBox.getBoundingClientRect().height) + 6;
      h += BASE_TEXTAREA_H + chipsH;
    } else {
      h += Math.ceil(child.getBoundingClientRect().height);
    }
  }
  if (visible > 1) h += gap * (visible - 1);
  const height = Math.ceil(h);
  if (height >= 160 && height !== lastHeight) {
    lastHeight = height;
    ask({ type: 'resize', height }).catch(() => {});
  }
}
if (composer && typeof ResizeObserver !== 'undefined') {
  const ro = new ResizeObserver(syncHeight);
  for (const child of composer.children) {
    if (!child.classList.contains('editor')) ro.observe(child);
  }
  ro.observe(chipsBox);
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

const ICONS = {
  mod: [
    [
      'path',
      {
        d: 'M8 2.2 9.4 6l3.8 1.4-3.8 1.4L8 12.6 6.6 8.8 2.8 7.4 6.6 6 8 2.2Z',
        stroke: 'currentColor',
        'stroke-width': 1.35,
        'stroke-linejoin': 'round',
      },
    ],
  ],
  rex: [
    ['rect', { x: 2, y: 2.5, width: 12, height: 11, rx: 1.8, stroke: 'currentColor', 'stroke-width': 1.35 }],
    [
      'path',
      {
        d: 'M8 2.5v11M4.4 6.2l1.6 1.5-1.6 1.5',
        stroke: 'currentColor',
        'stroke-width': 1.3,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      },
    ],
  ],
  herdr: [
    [
      'path',
      {
        d: 'M8 2.3 13.5 5.4 8 8.5 2.5 5.4 8 2.3Z',
        stroke: 'currentColor',
        'stroke-width': 1.35,
        'stroke-linejoin': 'round',
      },
    ],
    [
      'path',
      {
        d: 'M2.5 8.6 8 11.7l5.5-3.1M2.5 11.4 8 14.2l5.5-2.8',
        stroke: 'currentColor',
        'stroke-width': 1.35,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      },
    ],
  ],
  newSession: [
    ['rect', { x: 2, y: 2.5, width: 12, height: 11, rx: 1.8, stroke: 'currentColor', 'stroke-width': 1.35 }],
    ['path', { d: 'M8 5.6v4.8M5.6 8h4.8', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round' }],
  ],
  clipboard: [
    ['rect', { x: 5.5, y: 5, width: 7.5, height: 8.5, rx: 1.5, stroke: 'currentColor', 'stroke-width': 1.35 }],
    [
      'path',
      {
        d: 'M10.5 5V3.5A1.5 1.5 0 0 0 9 2H4A1.5 1.5 0 0 0 2.5 3.5V10A1.5 1.5 0 0 0 4 11.5h1.5',
        stroke: 'currentColor',
        'stroke-width': 1.35,
        'stroke-linecap': 'round',
      },
    ],
  ],
  desktop: [
    ['rect', { x: 2, y: 2.5, width: 12, height: 8.5, rx: 1.5, stroke: 'currentColor', 'stroke-width': 1.35 }],
    ['path', { d: 'M5.5 13.5h5M8 11v2.5', stroke: 'currentColor', 'stroke-width': 1.35, 'stroke-linecap': 'round' }],
  ],
  desktopLink: [
    ['rect', { x: 2, y: 2.5, width: 12, height: 8.5, rx: 1.5, stroke: 'currentColor', 'stroke-width': 1.35 }],
    [
      'path',
      {
        d: 'M5.5 13.5h5M8 11v2.5M8 4.8v3.8M6.1 6.7h3.8',
        stroke: 'currentColor',
        'stroke-width': 1.3,
        'stroke-linecap': 'round',
      },
    ],
  ],
  folder: [
    [
      'path',
      {
        d: 'M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.3 1.5h4.9A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z',
        stroke: 'currentColor',
        'stroke-width': 1.35,
        'stroke-linejoin': 'round',
      },
    ],
  ],
  folderPlus: [
    [
      'path',
      {
        d: 'M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.3 1.5h4.9A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z',
        stroke: 'currentColor',
        'stroke-width': 1.35,
        'stroke-linejoin': 'round',
      },
    ],
    ['path', { d: 'M8 6.8v3.6M6.2 8.6h3.6', stroke: 'currentColor', 'stroke-width': 1.35, 'stroke-linecap': 'round' }],
  ],
  agentClaude: [
    [
      'path',
      {
        d: 'M8 2.2v11.6M2.8 5.2l10.4 5.6M13.2 5.2 2.8 10.8',
        stroke: 'currentColor',
        'stroke-width': 1.45,
        'stroke-linecap': 'round',
      },
    ],
  ],
  agentCodex: [
    [
      'path',
      {
        d: 'M5.5 4.2 2.2 8l3.3 3.8M10.5 4.2 13.8 8l-3.3 3.8M9 3.4 7 12.6',
        stroke: 'currentColor',
        'stroke-width': 1.4,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      },
    ],
  ],
  agentAgy: [
    [
      'path',
      {
        d: 'M8 2.2 13.2 8 8 13.8 2.8 8 8 2.2Z',
        stroke: 'currentColor',
        'stroke-width': 1.35,
        'stroke-linejoin': 'round',
      },
    ],
    ['circle', { cx: 8, cy: 8, r: 1.6, fill: 'currentColor' }],
  ],
  agentGeneric: [
    ['rect', { x: 3, y: 3.5, width: 10, height: 9, rx: 2, stroke: 'currentColor', 'stroke-width': 1.35 }],
    ['circle', { cx: 6.2, cy: 8, r: 1, fill: 'currentColor' }],
    ['circle', { cx: 9.8, cy: 8, r: 1, fill: 'currentColor' }],
  ],
  terminal: [
    ['rect', { x: 2, y: 2.5, width: 12, height: 11, rx: 1.8, stroke: 'currentColor', 'stroke-width': 1.35 }],
    [
      'path',
      {
        d: 'M4.8 6.2 7 8.2 4.8 10.2M8.5 10.2h2.7',
        stroke: 'currentColor',
        'stroke-width': 1.35,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      },
    ],
  ],
  model: [
    ['rect', { x: 4.2, y: 4.2, width: 7.6, height: 7.6, rx: 1.5, stroke: 'currentColor', 'stroke-width': 1.35 }],
    [
      'path',
      {
        d: 'M6.5 2v2.2M9.5 2v2.2M6.5 11.8V14M9.5 11.8V14M2 6.5h2.2M2 9.5h2.2M11.8 6.5H14M11.8 9.5H14',
        stroke: 'currentColor',
        'stroke-width': 1.3,
        'stroke-linecap': 'round',
      },
    ],
  ],
  effort: [
    [
      'path',
      {
        d: 'M3.2 12.8V9.8M6.4 12.8V7.6M9.6 12.8V5.4M12.8 12.8V3.2',
        stroke: 'currentColor',
        'stroke-width': 1.5,
        'stroke-linecap': 'round',
      },
    ],
  ],
};

const AGENT_ICONS = { claude: 'agentClaude', codex: 'agentCodex', agy: 'agentAgy' };

function makeIcon(name) {
  const svg = svgEl('svg', {
    class: 'opt-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  for (const [tag, attrs] of ICONS[name] ?? ICONS.agentGeneric) svg.append(svgEl(tag, attrs));
  return svg;
}

function ensureSelectTrigger(sel) {
  let btn = sel.querySelector(':scope > button');
  if (!btn) {
    btn = document.createElement('button');
    btn.type = 'button';
    btn.append(document.createElement('selectedcontent'));
    sel.prepend(btn);
  } else if (!btn.querySelector('selectedcontent')) {
    btn.append(document.createElement('selectedcontent'));
  }
}

function clearSelect(sel) {
  ensureSelectTrigger(sel);
  for (const child of [...sel.children]) {
    if (child.tagName === 'OPTGROUP' || child.tagName === 'OPTION') child.remove();
  }
}

function buildOption(value, text, { icon, split, state } = {}) {
  const opt = document.createElement('option');
  opt.value = value;
  opt.title = text;
  if (icon) opt.append(makeIcon(icon));
  const textWrap = document.createElement('span');
  textWrap.className = 'opt-text';
  const idx = split ? text.indexOf(split) : -1;
  if (idx > 0) {
    const title = document.createElement('span');
    title.className = 'opt-title';
    title.textContent = text.slice(0, idx);
    const detail = document.createElement('span');
    detail.className = 'opt-detail';
    detail.textContent = text.slice(idx);
    textWrap.append(title, detail);
  } else {
    const title = document.createElement('span');
    title.className = 'opt-title';
    title.textContent = text;
    textWrap.append(title);
  }
  opt.append(textWrap);
  if (state === 'idle' || state === 'working' || state === 'blocked') {
    const dot = document.createElement('span');
    dot.className = 'state-dot';
    dot.dataset.state = state;
    dot.setAttribute('aria-hidden', 'true');
    opt.append(dot);
  }
  return opt;
}

function option(group, value, text, opts) {
  const opt = buildOption(value, text, opts);
  group.append(opt);
  return opt;
}

function folderOptionLabel(cwd) {
  const base = basename(cwd);
  const shown = tildePath(cwd, home);
  return base && base !== shown ? `${base} — ${shown}` : shown;
}

function folderOption(cwd) {
  return buildOption(cwd, folderOptionLabel(cwd), { icon: 'folder', split: ' — ' });
}

const FALLBACK_AGENT = { id: 'claude', name: 'Claude Code', models: MODELS, efforts: EFFORTS };

function activeAgent() {
  return agents.find((a) => a.id === agentSel.value) ?? agents[0] ?? FALLBACK_AGENT;
}

function syncAgentOptions(wantModel = modelSel.value, wantEffort = effortSel.value) {
  const a = activeAgent();
  const fill = (sel, label, icon, list, want) => {
    clearSelect(sel);
    option(sel, '', `${label}: default`, { icon, split: ': ' });
    for (const v of list) option(sel, v, v, { icon });
    sel.value = list.includes(want) ? want : '';
  };
  fill(modelSel, 'Model', 'model', a.models ?? MODELS, wantModel);
  fill(effortSel, 'Effort', 'effort', a.efforts ?? EFFORTS, wantEffort);
}

function renderTargets({ prev = null, manual = false } = {}) {
  const list = agents.length ? agents : [FALLBACK_AGENT];
  clearSelect(agentSel);
  for (const a of list) option(agentSel, a.id, a.name, { icon: AGENT_ICONS[a.id] ?? 'agentGeneric' });
  agentSel.value = prev?.agent && list.some((a) => a.id === prev.agent) ? prev.agent : pickAgent(list, savedAgent);
  syncAgentOptions(prev ? prev.model : savedModel, prev ? prev.effort : savedEffort);
  clearSelect(termSel);
  for (const t of terminals) option(termSel, t.id, t.name, { icon: t.id === 'rex' ? 'rex' : 'terminal' });
  termSel.value =
    prev?.terminal && terminals.some((t) => t.id === prev.terminal)
      ? prev.terminal
      : pickTerminal(terminals, savedTerminal);
  clearSelect(select);
  if (mods.length) {
    const modGroup = document.createElement('optgroup');
    modGroup.label = 'Claude Code sessions (mod)';
    for (const t of orderTargets(mods, recent))
      option(modGroup, targetKey(t), optionText(t, home), { icon: 'mod', split: ' — ', state: t.state });
    select.append(modGroup);
  }
  const rexPanes = panes.filter((t) => t.kind === 'rex-pane');
  const herdrPanes = panes.filter((t) => t.kind === 'herdr-pane');
  if (rexPanes.length) {
    const running = document.createElement('optgroup');
    running.label = 'Claude in Rex panes';
    for (const t of orderTargets(rexPanes, recent))
      option(running, targetKey(t), optionText(t, home), { icon: 'rex', split: ' — ', state: t.state });
    select.append(running);
  }
  if (herdrPanes.length) {
    const herdrGroup = document.createElement('optgroup');
    herdrGroup.label = 'Agents in Herdr';
    for (const t of orderTargets(herdrPanes, recent))
      option(herdrGroup, targetKey(t), optionText(t, home), { icon: 'herdr', split: ' — ', state: t.state });
    select.append(herdrGroup);
  }
  clearSelect(folderSel);
  if (terminals.length) {
    const fresh = document.createElement('optgroup');
    fresh.label = 'New session';
    newTargets = newSessionTargets({ panes: [...mods.map(modAsPane), ...panes], sessions, recent, home });
    option(fresh, NEW_KEY, 'New session…', { icon: 'newSession' });
    select.append(fresh);
    for (const t of newTargets) folderSel.append(folderOption(t.cwd));
    option(folderSel, OTHER_FOLDER, 'Other folder…', { icon: 'folderPlus' });
    if (prev?.folder) {
      if (prev.folder === OTHER_FOLDER) {
        folderSel.value = OTHER_FOLDER;
        folderBox.value = prev.folderText;
      } else if (newTargets.some((t) => t.cwd === prev.folder)) {
        folderSel.value = prev.folder;
      } else {
        folderSel.insertBefore(folderOption(prev.folder), folderSel.querySelector('option, optgroup'));
        folderSel.value = prev.folder;
      }
    } else {
      folderSel.value = newTargets[0]?.cwd ?? OTHER_FOLDER;
    }
  } else {
    newTargets = [];
  }
  const apps = document.createElement('optgroup');
  apps.label = 'Clipboard & apps';
  option(apps, targetKey(CLIPBOARD), 'Copy to clipboard', { icon: 'clipboard' });
  if (desktop) {
    option(apps, targetKey(DESKTOP), 'Claude desktop (copy, then paste with Cmd+V)', { icon: 'desktop', split: ' (' });
    option(apps, targetKey(DESKTOP_LINK), 'Claude desktop: new session (prompt filled in)', {
      icon: 'desktopLink',
      split: ' (',
    });
  }
  select.append(apps);
  const keepTarget = Boolean(prev?.target && [...select.options].some((o) => o.value === prev.target));
  if (keepTarget) {
    select.value = prev.target;
  } else {
    // The newest used entry, else the first running pane, else New session (when a terminal exists), else clipboard.
    // Clipboard/desktop entries only count for preselection when they were used before.
    const passive = [CLIPBOARD, ...(desktop ? [DESKTOP, DESKTOP_LINK] : [])];
    const used = passive.filter((t) => recent[targetKey(t)] !== undefined);
    const first = preselect([...mods, ...panes, ...used], newTargets, recent);
    if (first?.kind === 'new-session') {
      select.value = NEW_KEY;
      folderSel.value = first.cwd;
    } else if (first) {
      select.value = targetKey(first);
    } else {
      select.value = terminals.length ? NEW_KEY : targetKey(CLIPBOARD);
    }
  }
  select.disabled = false;
  onTargetChange();
  if (rexError) setStatus(`Rex panes not listed: ${rexError}`);
  else if (mods.length === 0 && panes.length === 0 && terminals.length === 0)
    setStatus('No running Claude sessions and no terminal found. You can still copy to clipboard.');
  else if (mods.length === 0 && panes.length === 0)
    setStatus('No running Claude sessions found. You can start a new one.');
  else if (manual) setStatus('Sessions refreshed.');
}

function showLocalOnlyMode() {
  setupCmdEl.textContent = INSTALL_CMD;
  setupBanner.hidden = false;
  clearSelect(select);
  const group = document.createElement('optgroup');
  group.label = 'Browser clipboard (no bridge)';
  option(group, targetKey(CLIPBOARD), 'Copy to clipboard (browser)', { icon: 'clipboard' });
  select.append(group);
  select.disabled = false;
  select.value = targetKey(CLIPBOARD);
  onTargetChange();
  syncHeight();
}

async function copyLocally({ button = false } = {}) {
  const text = promptBox.value;
  if (!text.trim()) {
    setStatus('Enter a prompt first.', true);
    promptBox.focus();
    return;
  }
  sending = true;
  refresh();
  setStatus('Copying…');
  try {
    const payload = formatLocalClipboard({ prompt: text, ctx: pick.localCtx });
    await navigator.clipboard.writeText(payload);
    sent = true;
    $('close').setAttribute('aria-label', 'Close');
    if (button) {
      copyBtn.dataset.copied = 'true';
      if (copyLabel) copyLabel.textContent = 'Copied';
    }
    setStatus('Copied to clipboard (install bridge for screenshots & direct sends).');
    refresh();
    setTimeout(() => ask({ type: 'close', pickId: pick.pickId }), 1400);
  } catch (err) {
    failure(err?.message ?? 'Could not copy to clipboard');
    sending = false;
    refresh();
  }
}

async function loadTargets({ preserve = false } = {}) {
  if (refreshing || sending || sent) return;
  refreshing = true;
  refreshBtn.classList.add('is-spinning');
  refresh();
  try {
    const r = await ask({ type: 'targets' });
    if (!r?.ok) {
      const msg = r?.error ?? 'No answer from the extension';
      if (msg.startsWith('Bridge not installed.')) {
        showLocalOnlyMode();
        return;
      }
      throw new Error(msg);
    }
    setupBanner.hidden = true;
    if (pick?.localOnly) {
      setStatus('Bridge connected! Pick again to send directly to sessions.');
      return;
    }
    const prev = preserve
      ? {
          target: select.value,
          folder: folderSel.value,
          folderText: folderBox.value,
          agent: agentSel.value,
          terminal: termSel.value,
          model: modelSel.value,
          effort: effortSel.value,
        }
      : null;
    mods = r.mods ?? [];
    panes = r.panes;
    rexError = r.rexError ?? '';
    sessions = r.sessions ?? [];
    terminals = r.terminals ?? [];
    agents = r.agents ?? [];
    desktop = r.desktop === true;
    home = r.home ?? '';
    renderTargets({ prev, manual: preserve });
  } finally {
    refreshing = false;
    refreshBtn.classList.remove('is-spinning');
    refresh();
  }
}

// A new session, Herdr pane, or clipboard/desktop send ignores "Press Enter after pasting", so the box is hidden.
function onTargetChange({ focus = false } = {}) {
  const isNew = select.value === NEW_KEY;
  const isHerdr = select.value.startsWith('herdr:');
  const isCopy =
    select.value === targetKey(CLIPBOARD) ||
    select.value === targetKey(DESKTOP) ||
    select.value === targetKey(DESKTOP_LINK);
  submitBox.parentElement.hidden = isNew || isHerdr || isCopy;
  folderRow.hidden = !isNew;
  folderBox.hidden = !isNew || folderSel.value !== OTHER_FOLDER;
  optsBox.hidden = !isNew;
  sendBtn.textContent = isNew ? 'Start session' : 'Send';
  select.title = select.value.startsWith('mod:') ? MOD_NOTE : '';
  syncHeight();
  if (focus && !folderBox.hidden) folderBox.focus();
}

// What the bridge gets for the chosen option; null when "Other folder…" has no path yet.
function chosenTarget() {
  if (select.value === NEW_KEY) {
    if (folderSel.value === OTHER_FOLDER) {
      const path = folderBox.value.trim();
      if (!path) return null;
      const cwd = expandHome(path, home);
      return { ...(newTargets[0]?.sessionId && { sessionId: newTargets[0].sessionId }), kind: 'new-session', cwd };
    }
    const found = newTargets.find((t) => t.cwd === folderSel.value);
    if (found) return found;
    return {
      ...(newTargets[0]?.sessionId && { sessionId: newTargets[0].sessionId }),
      kind: 'new-session',
      cwd: folderSel.value,
    };
  }
  if (select.value === targetKey(CLIPBOARD)) return CLIPBOARD;
  if (select.value === targetKey(DESKTOP)) return DESKTOP;
  if (select.value === targetKey(DESKTOP_LINK)) return DESKTOP_LINK;
  return mods.find((t) => targetKey(t) === select.value) ?? panes.find((t) => targetKey(t) === select.value);
}

function refresh() {
  const busy = sending || sent;
  const local = pick?.localOnly === true;
  sendBtn.disabled = busy || uploads > 0 || !pick || select.disabled;
  copyBtn.disabled = busy || uploads > 0 || !pick;
  refreshBtn.disabled = busy || refreshing || !pick;
  $('attach').disabled = busy || !pick || local;
  $('history').disabled = !pick;
  submitBox.disabled = !pick || local;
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
  syncHeight();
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

async function deliver({ target, submit, updateRecent = true, isNew = false, pendingText = 'Sending…', onSuccess }) {
  sending = true;
  refresh();
  setStatus(pendingText);
  try {
    const reply = await ask({
      type: 'send',
      pickId: pick.pickId,
      prompt: promptBox.value,
      submit,
      attachments: attached.map(({ name, bytes }) => ({ name, bytes })),
      target,
    });
    if (!reply?.ok) throw new Error(reply?.error ?? 'No answer from the extension');
    sent = true;
    $('close').setAttribute('aria-label', 'Close');
    if (onSuccess) onSuccess(reply);
    else setStatus(reply.detail);
    refresh();
    const storageUpdate = { submit: submitBox.checked };
    if (updateRecent) {
      recent[targetKey(target)] = Date.now();
      const keep = Object.entries(recent)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 20);
      storageUpdate.recent = Object.fromEntries(keep);
      if (isNew) {
        storageUpdate.sessionAgent = activeAgent().id;
        storageUpdate.sessionModel = modelSel.value;
        storageUpdate.sessionEffort = effortSel.value;
        storageUpdate.sessionTerminal = termSel.value;
      }
    }
    await chrome.storage.local.set(storageUpdate);
    setTimeout(() => ask({ type: 'close', pickId: pick.pickId }), 1200);
  } catch (err) {
    failure(err.message);
    sending = false;
    refresh();
  }
}

async function send() {
  const text = promptBox.value;
  if (sendBtn.disabled || !text.trim()) return;
  if (pick?.localOnly) return copyLocally();
  const target = chosenTarget();
  if (!target) {
    setStatus('Enter the folder path first.', true);
    folderBox.focus();
    return;
  }
  const isNew = target.kind === 'new-session';
  await deliver({
    target: {
      kind: target.kind,
      blockId: target.blockId,
      herdrId: target.herdrId,
      modId: target.modId,
      sessionId: target.sessionId,
      cwd: target.cwd,
      label: cutLabel(isNew ? basename(target.cwd) : targetLabel(target)),
      ...(target.mode && { mode: target.mode }),
      ...(isNew && {
        agent: activeAgent().id,
        terminal: termSel.value,
        ...sessionOptions(modelSel.value, effortSel.value, activeAgent().models, activeAgent().efforts),
      }),
    },
    submit: isNew || target.kind === 'herdr-pane' || submitBox.checked,
    isNew,
    onSuccess: (reply) =>
      setStatus(target.kind === 'mod' && reply.queued ? modQueuedText(cutLabel(targetLabel(target))) : reply.detail),
  });
}

async function copyToClipboard() {
  if (copyBtn.disabled) return;
  if (pick?.localOnly) return copyLocally({ button: true });
  if (!promptBox.value.trim()) {
    setStatus('Enter a prompt first.', true);
    promptBox.focus();
    return;
  }
  await deliver({
    target: { kind: 'clipboard', label: 'Copy to clipboard' },
    submit: false,
    updateRecent: false,
    pendingText: 'Copying…',
    onSuccess: (reply) => {
      copyBtn.dataset.copied = 'true';
      if (copyLabel) copyLabel.textContent = 'Copied';
      setStatus(reply.detail || 'Copied to clipboard.');
    },
  });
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
agentSel.addEventListener('change', () => syncAgentOptions());
folderSel.addEventListener('change', () => onTargetChange({ focus: true }));
pickFolderBtn.addEventListener('click', async () => {
  pickFolderBtn.disabled = true;
  try {
    const r = await ask({ type: 'pickFolder' });
    if (!r?.ok) throw new Error(r?.error ?? 'No answer from the extension');
    if (r.path) {
      if (![...folderSel.options].some((o) => o.value === r.path)) {
        folderSel.insertBefore(folderOption(r.path), folderSel.querySelector('option, optgroup'));
      }
      folderSel.value = r.path;
      onTargetChange();
      refresh();
      promptBox.focus();
    }
  } catch (err) {
    failure(err.message);
  } finally {
    pickFolderBtn.disabled = false;
  }
});
refreshBtn.addEventListener('click', () => {
  if (refreshBtn.disabled) return;
  loadTargets({ preserve: true }).catch((err) => {
    failure(err.message);
    refresh();
  });
});
copyBtn.addEventListener('click', copyToClipboard);
copySetupBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(INSTALL_CMD);
    copySetupBtn.textContent = 'Copied';
    setTimeout(() => {
      copySetupBtn.textContent = 'Copy command';
    }, 1500);
  } catch {
    setStatus(`Run: ${INSTALL_CMD}`);
  }
});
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
    sessionAgent: '',
    sessionModel: '',
    sessionEffort: '',
    sessionTerminal: '',
  });
  submitBox.checked = saved.submit;
  savedAgent = saved.sessionAgent;
  savedModel = saved.sessionModel;
  savedEffort = saved.sessionEffort;
  // A stored value outside the lists (an edited store) falls back to default.
  modelSel.value = sessionOptions(saved.sessionModel, '').model ?? '';
  effortSel.value = sessionOptions('', saved.sessionEffort).effort ?? '';
  savedTerminal = saved.sessionTerminal;
  recent = saved.recent;
  const FW_LABEL = { react: 'React', vue: 'Vue', svelte: 'Svelte', angular: 'Angular', astro: 'Astro' };
  const gotPick = ask({ type: 'getPick' }).then((r) => {
    if (!r?.ok) throw new Error(r?.error ?? 'No answer from the extension');
    pick = r.pick;
    $('thumb').src = r.pick.thumb;
    $('size').textContent = `${r.pick.size.width}x${r.pick.size.height} css px`;
    const badge = $('component-badge');
    const c = r.pick.component;
    if (c?.name && FW_LABEL[c.framework]) {
      const shortFile = c.file ? `${basename(c.file)}${c.line ? `:${c.line}` : ''}` : '';
      badge.textContent = shortFile
        ? `${FW_LABEL[c.framework]} · ${c.name} · ${shortFile}`
        : `${FW_LABEL[c.framework]} · ${c.name}`;
      badge.title = c.file
        ? `${FW_LABEL[c.framework]} ${c.name} (${c.file}${c.line ? `:${c.line}` : ''})`
        : `${FW_LABEL[c.framework]} ${c.name}`;
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
  });
  const gotTargets = loadTargets({ preserve: false });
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
