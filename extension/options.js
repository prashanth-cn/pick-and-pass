// Options page: Press Enter default, name chart objects, keep-picks days, shortcut, bridge status.
const $ = (id) => document.getElementById(id);
const { agentsText, pingText, terminalsText } = globalThis.P2C;

const submitBox = $('submit');
const sceneBox = $('scene');
const daysInput = $('days');
const daysNote = $('days-note');
const historyBox = $('history');
const historyDays = $('history-days');
const historyNote = $('history-note');
const agentSel = $('agent');
const agentsNote = $('agents');
const termSel = $('terminal');
const terminalsNote = $('terminals');
const bridge = $('bridge');

async function checkBridge() {
  bridge.className = '';
  bridge.textContent = 'Checking the bridge...';
  const r = await chrome.runtime.sendMessage({ type: 'ping' });
  if (r?.ok) {
    bridge.textContent = pingText(r);
    const list = r.terminals ?? [];
    const agentList = r.agents ?? [];
    const { sessionTerminal, sessionAgent } = await chrome.storage.local.get({ sessionTerminal: '', sessionAgent: '' });
    const populate = (sel, items, saved) => {
      sel.textContent = '';
      const auto = document.createElement('option');
      auto.value = '';
      auto.textContent = 'Automatic';
      sel.append(auto);
      for (const item of items) {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = item.name;
        sel.append(opt);
      }
      sel.value = items.some((item) => item.id === saved) ? saved : '';
    };
    populate(agentSel, agentList, sessionAgent);
    agentsNote.textContent = agentsText(agentList);
    populate(termSel, list, sessionTerminal);
    terminalsNote.textContent = terminalsText(list);
  } else {
    bridge.className = 'error';
    bridge.textContent = r?.error ?? 'No answer from the extension';
  }
}

async function showShortcut() {
  const commands = await chrome.commands.getAll();
  $('shortcut').textContent = commands.find((c) => c.name === 'start-pick')?.shortcut || 'not set';
}

submitBox.addEventListener('change', () => chrome.storage.local.set({ submit: submitBox.checked }));

sceneBox.addEventListener('change', () => chrome.storage.local.set({ sceneAdapters: sceneBox.checked }));

daysInput.addEventListener('change', async () => {
  const n = Number(daysInput.value);
  if (!Number.isInteger(n) || n < 1 || n > 30) {
    daysNote.className = 'error';
    daysNote.textContent = 'Enter a whole number from 1 to 30.';
    return;
  }
  daysNote.className = '';
  daysNote.textContent = '';
  await chrome.storage.local.set({ retentionDays: n });
  checkBridge(); // the next native request carries the new value
});

historyBox.addEventListener('change', () => chrome.storage.local.set({ historyOn: historyBox.checked }));

historyDays.addEventListener('change', async () => {
  const n = Number(historyDays.value);
  if (!Number.isInteger(n) || n < 1 || n > 365) {
    historyNote.className = 'error';
    historyNote.textContent = 'Enter a whole number from 1 to 365.';
    return;
  }
  historyNote.className = '';
  historyNote.textContent = '';
  await chrome.storage.local.set({ historyDays: n });
});

$('open-history').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('history.html') }));

$('change-shortcut').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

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
  const saved = await chrome.storage.local.get({
    submit: true,
    retentionDays: 7,
    sceneAdapters: true,
    historyOn: true,
    historyDays: 30,
  });
  submitBox.checked = saved.submit;
  sceneBox.checked = saved.sceneAdapters;
  daysInput.value = saved.retentionDays;
  historyBox.checked = saved.historyOn;
  historyDays.value = saved.historyDays;
  showShortcut();
  checkBridge();
}
init();
