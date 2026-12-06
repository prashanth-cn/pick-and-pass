// Options page: capture defaults, new-session agent/terminal selectors, storage retention, shortcut, bridge status.
const $ = (id) => document.getElementById(id);
const { agentsText, pingText, terminalsText, INSTALL_CMD } = globalThis.P2C;
const SVG_NS = 'http://www.w3.org/2000/svg';

const submitBox = $('submit');
const sceneBox = $('scene');
const componentBox = $('component');
const daysInput = $('days');
const daysNote = $('days-note');
const historyBox = $('history');
const historyDays = $('history-days');
const historyNote = $('history-note');
const shortcutEl = $('shortcut');
const agentSel = $('agent');
const agentsNote = $('agents');
const termSel = $('terminal');
const terminalsNote = $('terminals');
const bridge = $('bridge');
const bridgeDot = $('bridge-dot');
const recheckBtn = $('recheck-bridge');
const bridgeSetup = $('bridge-setup');
const bridgeSetupCmd = $('bridge-setup-cmd');
const copyBridgeBtn = $('copy-bridge-cmd');

function makeSvg(shapes, className = 'opt-icon') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', className);
  for (const [tag, attrs] of shapes) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    svg.append(el);
  }
  return svg;
}

const STROKE = { stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };

function autoIcon() {
  return makeSvg(
    [
      ['path', { d: 'M8 2.1l1.25 3.65L12.9 7 9.25 8.25 8 11.9 6.75 8.25 3.1 7l3.65-1.25L8 2.1Z', ...STROKE }],
      ['path', { d: 'M12.6 10.6v2.2M11.5 11.7h2.2', ...STROKE }],
    ],
    'opt-icon opt-icon-auto',
  );
}

function agentIcon(id) {
  if (!id) return autoIcon();
  if (id === 'claude') {
    return makeSvg(
      [
        ['path', { d: 'M8 2.2v11.6M2.2 8h11.6M3.9 3.9l8.2 8.2M12.1 3.9l-8.2 8.2', ...STROKE }],
        ['circle', { cx: 8, cy: 8, r: 1.5, fill: 'currentColor' }],
      ],
      'opt-icon opt-icon-claude',
    );
  }
  if (id === 'codex') {
    return makeSvg(
      [['path', { d: 'M5.4 4.8 2.3 8l3.1 3.2M10.6 4.8 13.7 8l-3.1 3.2M8.9 3.4l-1.8 9.2', ...STROKE }]],
      'opt-icon opt-icon-codex',
    );
  }
  if (id === 'agy') {
    return makeSvg(
      [
        ['path', { d: 'M8 2.4 13 12.6 8 10.2 3 12.6 8 2.4Z', ...STROKE }],
        ['path', { d: 'M8 2.4v7.8', ...STROKE }],
      ],
      'opt-icon opt-icon-agy',
    );
  }
  return makeSvg(
    [
      ['rect', { x: 2.6, y: 3.4, width: 10.8, height: 9.2, rx: 2.2, ...STROKE }],
      ['circle', { cx: 6.2, cy: 8, r: 0.9, fill: 'currentColor' }],
      ['circle', { cx: 9.8, cy: 8, r: 0.9, fill: 'currentColor' }],
    ],
    'opt-icon',
  );
}

function terminalIcon(id) {
  if (!id) return autoIcon();
  if (id === 'rex') {
    return makeSvg(
      [
        ['rect', { x: 2, y: 2.5, width: 12, height: 11, rx: 2, ...STROKE }],
        ['path', { d: 'M7.4 2.5v11M7.4 8h6.6', ...STROKE }],
      ],
      'opt-icon opt-icon-rex',
    );
  }
  if (id === 'herdr') {
    return makeSvg(
      [
        ['rect', { x: 2.2, y: 2.6, width: 8.6, height: 7.4, rx: 1.6, ...STROKE }],
        ['path', { d: 'M5.6 12.6h6.6a1.6 1.6 0 0 0 1.6-1.6V6', ...STROKE }],
      ],
      'opt-icon',
    );
  }
  if (id === 'tmux' || id === 'zellij' || id === 'cmux') {
    return makeSvg(
      [
        ['rect', { x: 2, y: 2.6, width: 12, height: 10.8, rx: 2, ...STROKE }],
        ['path', { d: 'M8 2.6v10.8M2 10.4h12', ...STROKE }],
      ],
      'opt-icon',
    );
  }
  return makeSvg(
    [
      ['rect', { x: 2, y: 2.6, width: 12, height: 10.8, rx: 2, ...STROKE }],
      ['path', { d: 'M4.8 6.4 7 8.1 4.8 9.8M8.4 9.8h2.8', ...STROKE }],
    ],
    'opt-icon',
  );
}

function ensureSelectButton(sel) {
  if (sel.querySelector('button > selectedcontent')) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.append(document.createElement('selectedcontent'));
  sel.prepend(btn);
}

function clearSelectOptions(sel) {
  for (const child of [...sel.children]) {
    if (child.tagName === 'OPTION' || child.tagName === 'OPTGROUP') child.remove();
  }
}

function makeOption(value, label, icon) {
  const opt = document.createElement('option');
  opt.value = value;
  const text = document.createElement('span');
  text.textContent = label;
  opt.append(icon, text);
  return opt;
}

function populateSelect(sel, items, saved, iconFor) {
  ensureSelectButton(sel);
  clearSelectOptions(sel);
  sel.append(makeOption('', 'Automatic', iconFor('')));
  for (const item of items) {
    sel.append(makeOption(item.id, item.name, iconFor(item.id)));
  }
  sel.value = items.some((item) => item.id === saved) ? saved : '';
}

let bridgeSeq = 0;

async function checkBridge() {
  const seq = ++bridgeSeq;
  recheckBtn.disabled = true;
  recheckBtn.dataset.checking = 'true';
  bridgeDot.dataset.state = 'checking';
  bridge.className = '';
  bridge.textContent = 'Checking the bridge...';
  bridgeSetup.hidden = true;
  try {
    const r = await chrome.runtime.sendMessage({ type: 'ping' });
    if (seq !== bridgeSeq) return;
    if (r?.ok) {
      bridgeDot.dataset.state = 'ok';
      bridge.textContent = pingText(r);
      bridgeSetup.hidden = true;
      const list = r.terminals ?? [];
      const agentList = r.agents ?? [];
      const { sessionTerminal, sessionAgent } = await chrome.storage.local.get({
        sessionTerminal: '',
        sessionAgent: '',
      });
      if (seq !== bridgeSeq) return;
      populateSelect(agentSel, agentList, sessionAgent, agentIcon);
      agentsNote.textContent = agentsText(agentList);
      populateSelect(termSel, list, sessionTerminal, terminalIcon);
      terminalsNote.textContent = terminalsText(list);
    } else {
      bridgeDot.dataset.state = 'error';
      bridge.className = 'error';
      const errText = r?.error ?? 'No answer from the extension';
      bridge.textContent = errText;
      if (errText.startsWith('Bridge not installed.')) {
        bridgeSetupCmd.textContent = INSTALL_CMD;
        bridgeSetup.hidden = false;
      }
    }
  } catch (err) {
    if (seq !== bridgeSeq) return;
    bridgeDot.dataset.state = 'error';
    bridge.className = 'error';
    bridge.textContent = err?.message ?? 'No answer from the extension';
  } finally {
    if (seq === bridgeSeq) {
      recheckBtn.disabled = false;
      delete recheckBtn.dataset.checking;
    }
  }
}

async function showShortcut() {
  const commands = await chrome.commands.getAll();
  const shortcut = commands.find((c) => c.name === 'start-pick')?.shortcut || '';
  shortcutEl.textContent = shortcut || 'not set';
  if (shortcut) delete shortcutEl.dataset.empty;
  else shortcutEl.dataset.empty = 'true';
}

submitBox.addEventListener('change', () => chrome.storage.local.set({ submit: submitBox.checked }));

sceneBox.addEventListener('change', () => chrome.storage.local.set({ sceneAdapters: sceneBox.checked }));

componentBox.addEventListener('change', () => chrome.storage.local.set({ componentInspector: componentBox.checked }));

daysInput.addEventListener('change', async () => {
  const n = Number(daysInput.value);
  if (!Number.isInteger(n) || n < 1 || n > 30) {
    daysInput.setAttribute('aria-invalid', 'true');
    daysNote.className = 'error';
    daysNote.textContent = 'Enter a whole number from 1 to 30.';
    return;
  }
  daysInput.removeAttribute('aria-invalid');
  daysNote.className = '';
  daysNote.textContent = '';
  await chrome.storage.local.set({ retentionDays: n });
  checkBridge(); // the next native request carries the new value
});

historyBox.addEventListener('change', () => chrome.storage.local.set({ historyOn: historyBox.checked }));

historyDays.addEventListener('change', async () => {
  const n = Number(historyDays.value);
  if (!Number.isInteger(n) || n < 1 || n > 365) {
    historyDays.setAttribute('aria-invalid', 'true');
    historyNote.className = 'error';
    historyNote.textContent = 'Enter a whole number from 1 to 365.';
    return;
  }
  historyDays.removeAttribute('aria-invalid');
  historyNote.className = '';
  historyNote.textContent = '';
  await chrome.storage.local.set({ historyDays: n });
});

$('open-history').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('history.html') }));

$('change-shortcut').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

recheckBtn.addEventListener('click', () => checkBridge());

copyBridgeBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(INSTALL_CMD);
    copyBridgeBtn.textContent = 'Copied';
    setTimeout(() => {
      copyBridgeBtn.textContent = 'Copy command';
    }, 1500);
  } catch {}
});

agentSel.addEventListener('change', () =>
  agentSel.value
    ? chrome.storage.local.set({ sessionAgent: agentSel.value })
    : chrome.storage.local.remove('sessionAgent'),
);

termSel.addEventListener('change', () =>
  termSel.value
    ? chrome.storage.local.set({ sessionTerminal: termSel.value })
    : chrome.storage.local.remove('sessionTerminal'),
);

async function init() {
  populateSelect(agentSel, [], '', agentIcon);
  populateSelect(termSel, [], '', terminalIcon);
  const saved = await chrome.storage.local.get({
    submit: true,
    retentionDays: 7,
    sceneAdapters: true,
    componentInspector: true,
    historyOn: true,
    historyDays: 30,
  });
  submitBox.checked = saved.submit;
  sceneBox.checked = saved.sceneAdapters;
  componentBox.checked = saved.componentInspector;
  daysInput.value = saved.retentionDays;
  historyBox.checked = saved.historyOn;
  historyDays.value = saved.historyDays;
  showShortcut();
  checkBridge();
}
init();
