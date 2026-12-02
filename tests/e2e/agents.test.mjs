import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { makeFakeRex } from '../fixtures/fake-rex-setup.mjs';
import { makeFakeClaude } from '../fixtures/fake-term-setup.mjs';
import { launchWithExtension } from './harness.mjs';
import { startServer } from './server.mjs';

let h;
let server;
let page;
let fakeClaude;
let fakeCodex;
let fakeAgy;
let workDir;

const promptFrame = (p = page) => p.frames().find((f) => f.url().includes('/prompt.html'));

async function waitFor(fn, { timeout = 8000, what = 'condition' } = {}) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

function makeFakeAgent(name) {
  const dir = mkdtempSync(join(tmpdir(), `p2c-fake-${name}-`));
  const log = join(dir, 'calls.jsonl');
  const bin = join(dir, name);
  writeFileSync(
    bin,
    `#!${process.execPath}\nconst fs=require('fs');fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({argv:process.argv.slice(2),cwd:process.cwd()})+'\\n');\n`,
  );
  chmodSync(bin, 0o755);
  const calls = () => {
    try {
      return readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  return { bin, calls };
}

async function pickCard() {
  await h.sw.evaluate(async (pattern) => {
    const [tab] = await chrome.tabs.query({ url: pattern });
    await startPicker(tab.id);
  }, `${server.url}/*`);
  const box = await page.locator('#card').boundingBox();
  await page.mouse.move(box.x + 10, box.y + 10);
  await waitFor(() => page.evaluate(() => document.querySelector('[data-p2c-rect]')?.dataset.p2cRect), {
    what: 'overlay rect',
  });
  await page.mouse.click(box.x + 10, box.y + 10);
  const frame = await waitFor(() => promptFrame(), { what: 'prompt iframe' });
  await frame.waitForFunction(
    () => document.querySelectorAll('#target option').length > 0 && !document.querySelector('#send').disabled,
  );
  return frame;
}

const gone = () => waitFor(() => !promptFrame(), { timeout: 5000, what: 'iframe to close' });

before(async () => {
  const p2cHome = mkdtempSync(join(tmpdir(), 'p2c-ag-e2e-'));
  workDir = realpathSync(mkdtempSync(join(tmpdir(), 'p2c-ag-work-')));
  const fakeRex = makeFakeRex();
  fakeClaude = makeFakeClaude();
  fakeCodex = makeFakeAgent('codex');
  fakeAgy = makeFakeAgent('agy');
  const fastTmux = join(p2cHome, 'fast-tmux');
  writeFileSync(
    fastTmux,
    '#!/bin/sh\nif [ "$1" = "list-sessions" ]; then echo "$1"; exit 0; fi\nif [ "$1" = "new-window" ]; then /bin/sh -c "$2" >/dev/null 2>&1 & exit 0; fi\nexit 0\n',
  );
  chmodSync(fastTmux, 0o755);
  server = await startServer();
  h = await launchWithExtension({
    env: {
      PAP_HOME: p2cHome,
      PAP_LAUNCH_WAIT_MS: '5000',
      PAP_TMUX_BIN: fastTmux,
      PAP_CODEX_BIN: fakeCodex.bin,
      PAP_AGY_BIN: fakeAgy.bin,
      ...fakeRex.env,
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
});

test('ag-e2e-a: prompt lists Claude Code, Codex and Antigravity; switching agent swaps models and launches codex and agy in tmux', async () => {
  const frame = await pickCard();
  await frame.locator('#target').selectOption('new-session');
  assert.deepEqual(
    await frame.$$eval('#agent option', (os) => os.map((o) => ({ value: o.value, text: o.textContent }))),
    [
      { value: 'claude', text: 'Claude Code' },
      { value: 'codex', text: 'Codex' },
      { value: 'agy', text: 'Antigravity' },
    ],
  );
  await frame.locator('#agent').selectOption('codex');
  const codexModels = await frame.$$eval('#model option', (os) => os.map((o) => o.value));
  assert.ok(codexModels.includes('gpt-5.3-codex'));
  assert.ok(!codexModels.includes('sonnet'));
  await frame.locator('#model').selectOption('gpt-5.3-codex');
  await frame.locator('#effort').selectOption('high');
  await frame.locator('#terminal').selectOption('tmux');
  await frame.locator('#folder-select').selectOption('__other__');
  await frame.locator('#folder').fill(workDir);
  await frame.locator('#prompt').fill('inspect card');
  await frame.locator('#prompt').press('Enter');
  await frame.waitForFunction(
    (want) => document.querySelector('#status').textContent === want,
    `Started Codex in ${workDir.split('/').pop()} (tmux)`,
  );
  await gone();

  const codexCalls = await waitFor(() => {
    const c = fakeCodex.calls();
    return c.length >= 1 && c;
  });
  assert.equal(codexCalls[0].cwd, workDir);
  assert.deepEqual(codexCalls[0].argv.slice(0, 4), ['-m', 'gpt-5.3-codex', '-c', 'model_reasoning_effort="high"']);
  assert.equal(codexCalls[0].argv[4], '--add-dir');
  assert.equal(codexCalls[0].argv[6], '-i');
  assert.ok(codexCalls[0].argv[7].endsWith('/shot.png'));
  assert.equal(codexCalls[0].argv[8], '--');
  assert.ok(codexCalls[0].argv[9].startsWith('inspect card\n\n<picked-element'));

  // Next pick remembers codex, then switch to Antigravity (agy).
  const frame2 = await pickCard();
  assert.equal(await frame2.locator('#agent').inputValue(), 'codex');
  await frame2.locator('#agent').selectOption('agy');
  const agyModels = await frame2.$$eval('#model option', (os) => os.map((o) => o.value));
  assert.ok(agyModels.includes('gemini-4-neon-high'));
  await frame2.locator('#model').selectOption('gemini-4-neon-high');
  await frame2.locator('#effort').selectOption('medium');
  await frame2.locator('#prompt').fill('check agy');
  await frame2.locator('#prompt').press('Enter');
  await frame2.waitForFunction(
    (want) => document.querySelector('#status').textContent === want,
    `Started Antigravity in ${workDir.split('/').pop()} (tmux)`,
  );
  await gone();

  const agyCalls = await waitFor(() => {
    const c = fakeAgy.calls();
    return c.length >= 1 && c;
  });
  assert.equal(agyCalls[0].cwd, workDir);
  assert.deepEqual(agyCalls[0].argv.slice(0, 4), ['--model', 'gemini-4-neon-high', '--effort', 'medium']);
  assert.equal(agyCalls[0].argv[4], '--add-dir');
  assert.equal(agyCalls[0].argv[6], '-i');
  assert.ok(agyCalls[0].argv[7].startsWith('check agy\n\n<picked-element'));
});

test('ag-e2e-b: options page lists Automatic, Claude Code, Codex, Antigravity and persists sessionAgent', async () => {
  const p = await h.context.newPage();
  await p.goto(`chrome-extension://${h.extensionId}/options.html`);
  await p.waitForFunction(() => document.querySelector('#bridge').textContent.startsWith('Bridge OK'));
  assert.deepEqual(await p.$$eval('#agent option', (os) => os.map((o) => ({ value: o.value, text: o.textContent }))), [
    { value: '', text: 'Automatic' },
    { value: 'claude', text: 'Claude Code' },
    { value: 'codex', text: 'Codex' },
    { value: 'agy', text: 'Antigravity' },
  ]);
  assert.equal(await p.locator('#agents').textContent(), 'Found: Claude Code, Codex, Antigravity.');
  await p.locator('#agent').selectOption('agy');
  await p.reload();
  await p.waitForFunction(() => document.querySelector('#bridge').textContent.startsWith('Bridge OK'));
  assert.equal(await p.locator('#agent').inputValue(), 'agy');
  await p.locator('#agent').selectOption('');
  assert.equal(await p.evaluate(async () => (await chrome.storage.local.get('sessionAgent')).sessionAgent), undefined);
  await p.close();
});
