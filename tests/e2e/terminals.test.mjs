import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { makeFakeRex } from '../fixtures/fake-rex-setup.mjs';
import { makeFakeClaude, makeFakeTmux } from '../fixtures/fake-term-setup.mjs';
import { launchWithExtension } from './harness.mjs';
import { startServer } from './server.mjs';

let h;
let server;
let fakeRex;
let fakeTmux;
let fakeClaude;
let p2cHome;
let workParent;
let evilFolder;
let evilName;
let page;

const promptFrame = (p) => p.frames().find((f) => f.url().includes('/prompt.html'));

async function waitFor(fn, { timeout = 5000, what = 'condition' } = {}) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

function hasFileNamed(root, pred) {
  if (!existsSync(root)) return false;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (pred(entry.name)) return true;
    if (entry.isDirectory() && hasFileNamed(join(root, entry.name), pred)) return true;
  }
  return false;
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
  const frame = await waitFor(() => promptFrame(page), { what: 'prompt iframe' });
  await frame.waitForFunction(
    () => document.querySelectorAll('#target option').length > 0 && !document.querySelector('#send').disabled,
  );
  return frame;
}

const gone = () => waitFor(() => !promptFrame(page), { timeout: 3000, what: 'iframe to close' });

before(async () => {
  p2cHome = mkdtempSync(join(tmpdir(), 'p2c-term-home-'));
  workParent = mkdtempSync(join(tmpdir(), 'p2c-term-work-'));
  evilName = "it's $(touch PWNED) ` here";
  evilFolder = join(workParent, evilName);
  mkdirSync(evilFolder, { recursive: true });
  fakeRex = makeFakeRex();
  fakeTmux = makeFakeTmux('run');
  fakeClaude = makeFakeClaude();
  server = await startServer();
  h = await launchWithExtension({
    env: {
      PAP_HOME: p2cHome,
      PAP_LAUNCH_WAIT_MS: '3000',
      ...fakeRex.env,
      ...fakeTmux.env,
      ...fakeClaude.env,
    },
  });
  page = await h.context.newPage();
  await page.goto(`${server.url}/page.html`);
  await page.bringToFront();
});

after(async () => {
  await h?.close();
  await server?.close();
  for (const d of [p2cHome, workParent, fakeRex?.dir, fakeTmux?.dir, fakeClaude?.dir]) {
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

test("term-a: Start in lists Rex then tmux; a new session in tmux starts claude in a folder named with ' $(touch PWNED) ` and a space", async () => {
  const frame = await pickCard();
  assert.deepEqual(
    await frame.$$eval('#terminal option', (os) => os.map((o) => ({ value: o.value, text: o.textContent }))),
    [
      { value: 'rex', text: 'Rex' },
      { value: 'tmux', text: 'tmux' },
    ],
  );
  assert.equal(await frame.locator('#terminal').inputValue(), 'rex');
  await frame.locator('#target').selectOption('new-session');
  await frame.locator('#folder-select').selectOption('__other__');
  await frame.locator('#folder').fill(evilFolder);
  await frame.locator('#terminal').selectOption('tmux');
  await frame.locator('#prompt').fill('check the layout');
  await frame.locator('#prompt').press('Enter');
  await frame.waitForFunction(
    (want) => document.querySelector('#status').textContent === want,
    `Started Claude in ${evilName} (tmux)`,
  );
  await gone();

  const claudeCalls = await waitFor(() => {
    const c = fakeClaude.calls();
    return c.length >= 1 && c;
  });
  assert.equal(claudeCalls[0].cwd, realpathSync(evilFolder));
  const promptArg = claudeCalls[0].argv.at(-1);
  assert.ok(promptArg.startsWith('check the layout\n\n<picked-element'), promptArg.slice(0, 60));
  assert.ok(promptArg.endsWith('</picked-element>'));

  const newWin = fakeTmux.calls().filter((c) => c.argv[0] === 'new-window');
  assert.equal(newWin.length, 1);
  assert.match(newWin[0].argv[1], /^'[^']+' '[^']+launch\.mjs' \d{8}-\d{6}-[0-9a-f]{6} [0-9a-f]{16}$/);

  assert.equal(
    hasFileNamed(workParent, (n) => n === 'PWNED'),
    false,
  );
  const pickId = / (\d{8}-\d{6}-[0-9a-f]{6}) /.exec(newWin[0].argv[1])[1];
  const pickDir = join(p2cHome, 'picks', pickId);
  assert.equal(
    readdirSync(pickDir).some((n) => n.startsWith('launch-')),
    false,
  );

  const next = await pickCard();
  assert.equal(await next.locator('#terminal').inputValue(), 'tmux');
  await next.locator('#prompt').press('Escape');
  await gone();
});

test('term-b: a tmux that never runs the command gives "Failed: tmux did not start Claude within 3 s, so the launch was cancelled. Check tmux, then send again." and leaves no launch file', async () => {
  fakeTmux.setMode('ignore');
  const frame = await pickCard();
  await frame.locator('#target').selectOption('new-session');
  await frame.locator('#folder-select').selectOption('__other__');
  await frame.locator('#folder').fill(evilFolder);
  await frame.locator('#terminal').selectOption('tmux');
  await frame.locator('#prompt').fill('hang please');
  await frame.locator('#send').click();
  await frame.waitForFunction(
    (want) => document.querySelector('#status').textContent === want,
    'Failed: tmux did not start Claude within 3 s, so the launch was cancelled. Check tmux, then send again.',
    { timeout: 10000 },
  );
  assert.equal(
    hasFileNamed(join(p2cHome, 'picks'), (n) => n.startsWith('launch-')),
    false,
  );
  await frame.locator('#prompt').press('Escape');
  await gone();
  fakeTmux.setMode('run');
});

test('term-c: the options page lists Automatic, Rex, tmux and "Found: Rex, tmux."; choosing tmux saves it, and Automatic removes it', async () => {
  const p = await h.context.newPage();
  await p.goto(`chrome-extension://${h.extensionId}/options.html`);
  await p.waitForFunction(() => document.querySelector('#bridge').textContent.startsWith('Bridge OK'));
  assert.deepEqual(
    await p.$$eval('#terminal option', (os) => os.map((o) => ({ value: o.value, text: o.textContent }))),
    [
      { value: '', text: 'Automatic' },
      { value: 'rex', text: 'Rex' },
      { value: 'tmux', text: 'tmux' },
    ],
  );
  assert.equal(await p.locator('#terminals').textContent(), 'Found: Rex, tmux.');
  await p.locator('#terminal').selectOption('tmux');
  await waitFor(
    async () => (await h.sw.evaluate(() => chrome.storage.local.get('sessionTerminal'))).sessionTerminal === 'tmux',
  );
  await p.locator('#terminal').selectOption('');
  await waitFor(
    async () => !('sessionTerminal' in (await h.sw.evaluate(() => chrome.storage.local.get('sessionTerminal')))),
  );
  await p.close();
});

test('term-d: with mode none, Start in lists only Rex', async () => {
  fakeTmux.setMode('none');
  const frame = await pickCard();
  assert.deepEqual(
    await frame.$$eval('#terminal option', (os) => os.map((o) => ({ value: o.value, text: o.textContent }))),
    [{ value: 'rex', text: 'Rex' }],
  );
  assert.equal(await frame.locator('#terminal').inputValue(), 'rex');
  await frame.locator('#prompt').press('Escape');
  await gone();
  fakeTmux.setMode('run');
});

test('term-e: a history resend of a new-session entry shows Start in and sends terminal tmux', async () => {
  const hp = await h.context.newPage();
  await hp.goto(`chrome-extension://${h.extensionId}/history.html`);
  await hp.waitForFunction(() => document.querySelector('#content').getAttribute('aria-busy') === 'false');
  const row = hp.locator('.row', { hasText: 'check the layout' });
  await row.getByRole('button', { name: 'Resend' }).click();
  await row.locator('.resend .resend-target').waitFor();
  const startIn = row.locator('.resend select[aria-label="Start in"]');
  assert.deepEqual(
    await startIn.evaluate((s) => [...s.options].map((o) => ({ value: o.value, text: o.textContent }))),
    [
      { value: 'rex', text: 'Rex' },
      { value: 'tmux', text: 'tmux' },
    ],
  );
  assert.equal(await startIn.inputValue(), 'tmux');
  const beforeCalls = fakeClaude.calls().length;
  await row.locator('.resend').getByRole('button', { name: 'Start session' }).click();
  await row
    .locator('.resend [role=status]')
    .filter({ hasText: `Started Claude in ${evilName} (tmux)` })
    .waitFor({ timeout: 10000 });
  const afterCalls = await waitFor(() => {
    const c = fakeClaude.calls();
    return c.length === beforeCalls + 1 && c;
  });
  assert.equal(afterCalls.at(-1).cwd, realpathSync(evilFolder));
  await hp.close();
});
