import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { isPickId } from '../../bridge/validate.mjs';
import { makeFakeRex, scenarioState } from '../fixtures/fake-rex-setup.mjs';
import { launchWithExtension } from './harness.mjs';
import { startServer } from './server.mjs';

let h;
let server;
let page;
let dir;
let p2cHome;
let pickedDir;
let fakeRex;

const promptFrame = (p = page) => p.frames().find((f) => f.url().includes('/prompt.html'));
const pickDirs = () => {
  const picks = join(p2cHome, 'picks');
  return existsSync(picks) ? readdirSync(picks).filter(isPickId) : [];
};

async function waitFor(fn, { timeout = 8000, what = 'condition' } = {}) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function pickCard() {
  await page.bringToFront();
  await h.sw.evaluate(async (pattern) => {
    const [tab] = await chrome.tabs.query({ url: pattern });
    await startPicker(tab.id);
  }, `${server.url}/*`);
  const box = await page.locator('#card').boundingBox();
  const at = { x: box.x + 10, y: box.y + 10 };
  await page.mouse.move(at.x, at.y);
  await waitFor(() => page.evaluate(() => document.querySelector('[data-p2c-rect]')?.dataset.p2cRect), {
    what: 'overlay rect',
  });
  await page.mouse.click(at.x, at.y);
  const frame = await waitFor(() => promptFrame(), { what: 'prompt iframe' });
  await frame.waitForFunction(
    () => document.querySelectorAll('#target option').length > 0 && !document.querySelector('#send').disabled,
  );
  return frame;
}

const gone = () => waitFor(() => !promptFrame(), { timeout: 5000, what: 'iframe to close' });

function writeRexState(state) {
  writeFileSync(fakeRex.env.FAKE_REX_STATE, JSON.stringify(state));
}

function makeExtraBlock(blockId, { title, cwd, state }) {
  return {
    process: {
      last_exit: null,
      child: { name: 'login' },
      foreground: {
        pid: 200,
        name: '2.1.332',
        path: '/Users/x/.local/share/claude/versions/2.1.332',
        invoked_path: '/Users/x/.local/bin/claude',
        argv0: 'claude',
        cwd,
      },
      ancestors: [],
      home: '/Users/x',
    },
    title: { title, owner: {} },
    program_status: {
      records: [{ state, app: 'claude-code', effective_app: 'claude-code', updated_at: '2026-12-06T10:00:00Z' }],
    },
    modes: {
      screen: 'alternate',
      modes: [
        { name: 'bracketed_paste', number: 2004, set: true },
        { name: 'cursor_keys', number: 1, set: false },
      ],
    },
    blockId,
  };
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'p2c-controls-e2e-'));
  p2cHome = join(dir, 'home');
  pickedDir = join(dir, 'picked-dir');
  mkdirSync(p2cHome, { recursive: true });
  mkdirSync(pickedDir, { recursive: true });

  const makeExe = (name, body = '#!/bin/sh\nexit 0\n', targetDir = dir) => {
    const f = join(targetDir, name);
    writeFileSync(f, body);
    chmodSync(f, 0o755);
    return f;
  };
  const claude = makeExe('claude');
  const codex = makeExe('codex');
  const agy = makeExe('agy');
  const tmux = makeExe('tmux', '#!/bin/sh\nif [ "$1" = "list-sessions" ]; then echo "main"; fi\nexit 0\n');
  const snapScript = `"${process.execPath}" -e 'const fs=require("fs");const f=process.argv[1];if(!f){console.log("${pickedDir}");process.exit(0);}fs.copyFileSync(f,process.argv[2]);' "$5" "${join(dir, 'seen-message.txt')}"\n`;
  const osascript = makeExe('osascript', `#!/bin/sh\n${snapScript}exit 0\n`);
  const openBin = makeExe('open');

  const linuxEnv = {};
  if (process.platform === 'linux') {
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    makeExe('zenity', `#!/bin/sh\nprintf '%s\\n' "${pickedDir}"\nexit 0\n`, binDir);
    makeExe('wl-copy', `#!/bin/sh\ncat > "${join(dir, 'seen-message.txt')}"\nexit 0\n`, binDir);
    linuxEnv.PATH = `${binDir}:${process.env.PATH ?? ''}`;
  }

  fakeRex = makeFakeRex();
  server = await startServer();
  h = await launchWithExtension({
    env: {
      PAP_HOME: p2cHome,
      PAP_CLAUDE_BIN: claude,
      PAP_CODEX_BIN: codex,
      PAP_AGY_BIN: agy,
      PAP_TMUX_BIN: tmux,
      PAP_OSASCRIPT_BIN: osascript,
      PAP_OPEN_BIN: openBin,
      ...linuxEnv,
      ...fakeRex.env,
    },
  });
  page = await h.context.newPage();
  await page.goto(`${server.url}/page.html`);
  await page.bringToFront();
});

after(async () => {
  await h?.close();
  await server?.close();
  for (const d of [dir, fakeRex?.dir]) {
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

test('controls-a: custom selects render triggers, inline SVG icons, state dots, and exact option text', async () => {
  const frame = await pickCard();

  const selectIds = ['target', 'folder-select', 'agent', 'terminal', 'model', 'effort'];
  const triggers = await frame.evaluate(
    (ids) =>
      ids.map((id) => {
        const sel = document.getElementById(id);
        const btn = sel?.querySelector(':scope > button');
        const sc = btn?.querySelector('selectedcontent');
        const icons = [...sel.querySelectorAll('option svg.opt-icon')].length;
        const opts = sel.options.length;
        return { id, hasTrigger: Boolean(btn && sc), icons, opts };
      }),
    selectIds,
  );
  for (const t of triggers) {
    assert.equal(t.hasTrigger, true, `${t.id} missing <button><selectedcontent>`);
    assert.ok(t.opts > 0, `${t.id} has no options`);
    assert.equal(t.icons, t.opts, `${t.id} expected icon on every option`);
  }

  assert.deepEqual(await frame.$$eval('#target option', (os) => os.map((o) => o.textContent)), [
    'Plan tool — /tmp/p2c-a · work',
    'Busy one — /tmp/p2c-c · work · working',
    'Needs answer — /tmp/p2c-d · other · waiting for you',
    'New session…',
    'Copy to clipboard',
  ]);
  assert.deepEqual(await frame.$$eval('#target option .state-dot', (ds) => ds.map((d) => d.dataset.state)), [
    'idle',
    'working',
    'blocked',
  ]);

  await frame.locator('#target').selectOption('new-session');
  assert.deepEqual(
    await frame.$$eval('#agent option', (os) => os.map((o) => ({ value: o.value, text: o.textContent }))),
    [
      { value: 'claude', text: 'Claude Code' },
      { value: 'codex', text: 'Codex' },
      { value: 'agy', text: 'Antigravity' },
    ],
  );
  assert.deepEqual(
    await frame.$$eval('#terminal option', (os) => os.map((o) => ({ value: o.value, text: o.textContent }))),
    [
      { value: 'rex', text: 'Rex' },
      { value: 'tmux', text: 'tmux' },
    ],
  );

  await frame.locator('#agent').selectOption('codex');
  await frame.locator('#model').selectOption('gpt-5.3-codex');
  await frame.locator('#effort').selectOption('high');
  await frame.locator('#terminal').selectOption('tmux');
  assert.equal(await frame.locator('#agent').inputValue(), 'codex');
  assert.equal(await frame.locator('#model').inputValue(), 'gpt-5.3-codex');
  assert.equal(await frame.locator('#effort').inputValue(), 'high');
  assert.equal(await frame.locator('#terminal').inputValue(), 'tmux');

  await frame.locator('#prompt').press('Escape');
  await gone();
});

test('controls-b: refresh button updates live sessions and preserves valid selection and custom folder', async () => {
  const frame = await pickCard();
  const base = scenarioState();
  const extraId = 'block:00000000-0000-0000-0000-000000000005';

  // Select Busy one, then add a new session and refresh: Busy one stays selected and the new session appears.
  await frame.locator('#target').selectOption(`rex:${base.ids.C}`);
  const withExtra = scenarioState();
  withExtra.blocks[withExtra.ids.S1].push({
    block_id: extraId,
    label: 'e',
    flavor: 'com.superlogical.terminal.shell',
  });
  withExtra.replies[extraId] = makeExtraBlock(extraId, { title: 'Fresh pane', cwd: '/tmp/p2c-e', state: 'idle' });
  writeRexState(withExtra);

  await frame.locator('#refresh-targets').click();
  await frame.waitForFunction(() => document.querySelector('#status').textContent === 'Sessions refreshed.');
  assert.equal(await frame.locator('#target').inputValue(), `rex:${base.ids.C}`);
  const afterAdd = await frame.$$eval('#target option', (os) => os.map((o) => o.textContent));
  assert.ok(afterAdd.includes('Fresh pane — /tmp/p2c-e · work'), `missing new pane: ${afterAdd}`);

  // Switch to New session with a custom browsed folder and options, then refresh: all preserved!
  await frame.locator('#target').selectOption('new-session');
  await frame.locator('#pick-folder').click();
  await frame.waitForFunction((want) => document.querySelector('#folder-select').value === want, pickedDir);
  await frame.locator('#agent').selectOption('codex');
  await frame.locator('#model').selectOption('gpt-5.3-codex');
  await frame.locator('#effort').selectOption('high');
  await frame.locator('#terminal').selectOption('tmux');

  await frame.locator('#refresh-targets').click();
  await frame.waitForFunction(
    () =>
      !document.querySelector('#refresh-targets').classList.contains('is-spinning') &&
      !document.querySelector('#refresh-targets').disabled,
  );
  assert.equal(await frame.locator('#target').inputValue(), 'new-session');
  assert.equal(await frame.locator('#folder-select').inputValue(), pickedDir);
  assert.equal(await frame.locator('#agent').inputValue(), 'codex');
  assert.equal(await frame.locator('#model').inputValue(), 'gpt-5.3-codex');
  assert.equal(await frame.locator('#effort').inputValue(), 'high');
  assert.equal(await frame.locator('#terminal').inputValue(), 'tmux');

  // Select the extra pane, remove it from fake Rex, and refresh: it disappears and falls back cleanly.
  await frame.locator('#target').selectOption(`rex:${extraId}`);
  writeRexState(scenarioState());
  await frame.locator('#refresh-targets').click();
  await frame.waitForFunction(
    (goneKey) => ![...document.querySelectorAll('#target option')].some((o) => o.value === goneKey),
    `rex:${extraId}`,
  );
  assert.equal(await frame.locator('#target').inputValue(), `rex:${base.ids.A}`);

  await frame.locator('#prompt').press('Escape');
  await gone();
});

test('controls-c: quick copy rejects empty prompt, copies context, keeps pick folder, and preserves recent target', async () => {
  const beforePicks = pickDirs();
  const frame = await pickCard();
  const freshPicks = pickDirs().filter((p) => !beforePicks.includes(p));
  assert.equal(freshPicks.length, 1);

  // Empty prompt shows error and focuses #prompt.
  await frame.locator('#copy').click();
  await frame.waitForFunction(() => document.querySelector('#status').textContent === 'Enter a prompt first.');
  assert.equal(await frame.evaluate(() => document.activeElement?.id), 'prompt');

  // Quick copy with text copies to clipboard, sets data-copied="true", keeps pick on disk, and does NOT set recent.clipboard.
  await frame.locator('#prompt').fill('quick copy check');
  await frame.locator('#copy').click();
  await frame.waitForFunction(() => document.querySelector('#status').textContent === 'Copied to clipboard.');
  assert.equal(await frame.locator('#copy').getAttribute('data-copied'), 'true');
  assert.equal(await frame.locator('#copy .copy-label').textContent(), 'Copied');

  await gone();
  const copied = readFileSync(join(dir, 'seen-message.txt'), 'utf8');
  assert.ok(copied.startsWith('quick copy check\n\n<picked-element'), copied.slice(0, 80));
  assert.ok(pickDirs().includes(freshPicks[0]), 'pick folder must remain on disk after quick copy');

  const stored = await h.sw.evaluate(() => chrome.storage.local.get('recent'));
  assert.equal(stored.recent?.clipboard, undefined, 'quick copy must not overwrite recent.clipboard');
});
