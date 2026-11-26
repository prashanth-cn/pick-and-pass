import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fakeSession } from '../fixtures/fake-mod.mjs';
import { makeFakeRex } from '../fixtures/fake-rex-setup.mjs';
import { launchWithExtension } from './harness.mjs';
import { startServer } from './server.mjs';

const M_ID = '00000000-0000-4000-8000-000000000001';
const Z_ID = '00000000-0000-4000-8000-000000000002';
const Q_ID = '00000000-0000-4000-8000-000000000003';
const RAN_NOTE = 'Arrives in Claude Code as a message from the pick-to-claude plugin.';
const NEW_SESSION = [
  'New session in /tmp/p2c-a',
  'New session in /tmp/p2c-c',
  'New session in /tmp/p2c-d',
  'New session in another folder…',
];

let h;
let server;
let fake;
let fakeHome;
let p2cHome;
let page;
let M;
let Z;
let Q;
let CLAUDE_BIN;

const ids = () => fake.state.ids;
const promptFrame = (p) => p.frames().find((f) => f.url().includes('/prompt.html'));
const beatFile = (id) => join(p2cHome, 'mod', 'sessions', `${id}.json`);
const inbox = (id) => {
  const dir = join(p2cHome, 'mod', 'inbox', id);
  return existsSync(dir) ? readdirSync(dir) : [];
};
const ago = (path, s) => {
  const t = new Date(Date.now() - s * 1000);
  utimesSync(path, t, t);
};
const writeCalls = () => fake.calls().filter((c) => c.argv.includes('write'));
const setRex = (text) => writeFileSync(join(fake.dir, 'state.json'), text);

async function waitFor(fn, { timeout = 5000, what = 'condition' } = {}) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function pickCard(p) {
  await h.sw.evaluate(async (pattern) => {
    const [tab] = await chrome.tabs.query({ url: pattern });
    await startPicker(tab.id);
  }, `${server.url}/*`);
  const box = await p.locator('#card').boundingBox();
  const at = { x: box.x + 10, y: box.y + 10 };
  await p.mouse.move(at.x, at.y);
  await waitFor(() => p.evaluate(() => document.querySelector('[data-p2c-rect]')?.dataset.p2cRect), {
    what: 'overlay rect',
  });
  await p.mouse.click(at.x, at.y);
  const frame = await waitFor(() => promptFrame(p), { what: 'prompt iframe' });
  await frame.waitForFunction(
    () => document.querySelectorAll('#target option').length > 0 && !document.querySelector('#send').disabled,
  );
  return frame;
}

const optionTexts = (frame) => frame.$$eval('#target option', (os) => os.map((o) => o.textContent));
const groupLabels = (frame) => frame.$$eval('#target optgroup', (gs) => gs.map((g) => g.label));
const statusIs = (frame, text) =>
  frame.waitForFunction((t) => document.querySelector('#status').textContent === t, text);
const statusText = (frame) => frame.locator('#status').textContent();

async function closePrompt(frame) {
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !promptFrame(page), { what: 'iframe to close' });
}

before(async () => {
  fakeHome = mkdtempSync(join(tmpdir(), 'p2c-mod-home-'));
  p2cHome = join(fakeHome, 'Library', 'Caches', 'pick-to-claude');
  mkdirSync(p2cHome, { recursive: true });
  CLAUDE_BIN = join(fakeHome, 'claude');
  writeFileSync(CLAUDE_BIN, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fake = makeFakeRex();
  server = await startServer();
  h = await launchWithExtension({
    env: { P2C_HOME: p2cHome, P2C_CLAUDE_BIN: CLAUDE_BIN, P2C_ACK_TIMEOUT_MS: '2000', ...fake.env },
  });
  M = fakeSession({ home: fakeHome, sessionId: M_ID, cwd: '/tmp/p2c-a', rexBlock: ids().A, auto: true, scale: 0.2 });
  Z = fakeSession({ home: fakeHome, sessionId: Z_ID, cwd: '/tmp/zeta', auto: true, scale: 0.2 });
  await M.start();
  await Z.start();
  await waitFor(() => existsSync(beatFile(M_ID)) && existsSync(beatFile(Z_ID)), { what: 'heartbeats' });
  page = await h.context.newPage();
  await page.goto(`${server.url}/page.html`);
  await page.bringToFront();
});

after(async () => {
  M?.stop();
  Z?.stop();
  Q?.stop();
  await h?.close();
  await server?.close();
});

test('a: mod sessions are listed first; a pick is submitted as the plugin message, one entry per Claude', async () => {
  const frame = await pickCard(page);
  assert.deepEqual(await optionTexts(frame), [
    'Plan tool — /tmp/p2c-a · work',
    'zeta — /tmp/zeta',
    'Busy one — /tmp/p2c-c · work · working',
    'Needs answer — /tmp/p2c-d · other · waiting for you',
    'New session in /tmp/p2c-a',
    'New session in /tmp/zeta',
    'New session in /tmp/p2c-c',
    'New session in /tmp/p2c-d',
    'New session in another folder…',
  ]);
  assert.deepEqual(await groupLabels(frame), ['Claude Code sessions (mod)', 'Claude in Rex panes', 'New session']);
  assert.equal(await frame.locator('#target').inputValue(), `mod:${M_ID}`);
  assert.equal(await frame.locator('#target').getAttribute('title'), RAN_NOTE);
  await frame.locator('#prompt').fill('make this blue');
  await frame.locator('#prompt').press('Enter');
  await statusIs(frame, 'Sent to Plan tool');
  assert.equal(M.submitted[0].asUser, true);
  const { text } = M.submitted[0];
  assert.ok(text.startsWith('make this blue\n\n<picked-element'), text.slice(0, 60));
  assert.ok(text.endsWith('</picked-element>'));
  assert.ok(!text.includes('\x1b'));
  assert.ok(existsSync(/^screenshot: (.+)$/m.exec(text)[1]));
  assert.equal(writeCalls().length, 0);
  assert.deepEqual(inbox(M_ID), []);
  await waitFor(() => !promptFrame(page), { timeout: 3000, what: 'iframe to close' });
  const log = readFileSync(join(p2cHome, 'bridge.log'), 'utf8');
  assert.match(log, /"kind":"mod"/);
  assert.ok(!log.includes('make this blue'));
});

test('b: the last used mod is preselected; "Press Enter" off fills the box', async () => {
  const frame = await pickCard(page);
  assert.equal(await frame.locator('#target').inputValue(), `mod:${M_ID}`);
  await frame.locator('#target').selectOption(`mod:${Z_ID}`);
  await frame.locator('#submit').uncheck();
  await frame.locator('#prompt').fill('draft this');
  await frame.locator('#prompt').press('Enter');
  await statusIs(frame, 'Sent to zeta');
  assert.equal(Z.filled[0].mode, 'append');
  assert.ok(Z.filled[0].text.startsWith('draft this'));
  assert.equal(Z.submitted.length, 0);
  await waitFor(() => !promptFrame(page), { timeout: 3000, what: 'iframe to close' });
  const again = await pickCard(page);
  await again.locator('#submit').check();
  await closePrompt(again);
});

test('c: a session that does not answer gives a timeout that does not claim non-delivery', async () => {
  Z.pause();
  const frame = await pickCard(page);
  await frame.locator('#target').selectOption(`mod:${Z_ID}`);
  await frame.locator('#prompt').fill('hello zeta');
  await frame.locator('#prompt').press('Enter');
  const failed =
    'Failed: That Claude Code session did not confirm the message within 2 s. It may still arrive; check that session before sending again.';
  await statusIs(frame, failed);
  assert.match(await statusText(frame), /may still arrive/);
  assert.equal(await frame.locator('#prompt').inputValue(), 'hello zeta');
  assert.deepEqual(inbox(Z_ID), []);

  // d: a heartbeat older than 15 s means the session is gone
  ago(beatFile(Z_ID), 60);
  await frame.locator('#prompt').press('Enter');
  await statusIs(
    frame,
    'Failed: That Claude Code session is no longer running (no heartbeat from the pick-to-claude mod).',
  );
  await closePrompt(frame);
});

test('e: a Rex failure with a live mod still lists the mod and says why the panes are missing', async () => {
  setRex('not json');
  const frame = await pickCard(page);
  assert.deepEqual(await optionTexts(frame), [
    'p2c-a — /tmp/p2c-a',
    'New session in /tmp/p2c-a',
    'New session in another folder…',
  ]);
  assert.match(await statusText(frame), /^Rex panes not listed: rex ls failed/);
  await closePrompt(frame);
  setRex(JSON.stringify(fake.state));
});

test('f: with no mod session live the Rex panes behave as before', async () => {
  M.stop();
  Z.stop();
  await new Promise((r) => setTimeout(r, 500));
  ago(beatFile(M_ID), 60);
  ago(beatFile(Z_ID), 60);
  const frame = await pickCard(page);
  assert.deepEqual(await optionTexts(frame), [
    'Plan tool — /tmp/p2c-a · work',
    'Busy one — /tmp/p2c-c · work · working',
    'Needs answer — /tmp/p2c-d · other · waiting for you',
    ...NEW_SESSION,
  ]);
  assert.deepEqual(await groupLabels(frame), ['Claude in Rex panes', 'New session']);
  await frame.locator('#target').selectOption(`rex:${ids().A}`);
  await frame.locator('#prompt').fill('rex path');
  await frame.locator('#prompt').press('Enter');
  await statusIs(frame, 'Sent to Plan tool');
  assert.ok(writeCalls().some((c) => c.argv.includes(ids().A)));
  await waitFor(() => !promptFrame(page), { timeout: 3000, what: 'iframe to close' });
});

test('g: no Claude anywhere says so', async () => {
  setRex('{"sessions":[],"blocks":{},"replies":{}}');
  const frame = await pickCard(page);
  await statusIs(frame, 'No running Claude sessions found. You can start a new one.');
  await closePrompt(frame);
});

test('h: a send to a busy session says it runs when Claude finishes its current turn', async () => {
  Q = fakeSession({ home: fakeHome, sessionId: Q_ID, cwd: '/tmp/queue', submit: 'hang', auto: true, scale: 0.2 });
  await Q.start();
  await waitFor(() => existsSync(beatFile(Q_ID)), { what: 'heartbeat' });
  const frame = await pickCard(page);
  assert.equal(await frame.locator('#target').inputValue(), `mod:${Q_ID}`);
  await frame.locator('#prompt').fill('later please');
  await frame.locator('#prompt').press('Enter');
  await statusIs(frame, 'Queued in queue. It will run when Claude finishes its current turn.');
  assert.equal(Q.submitted.length, 1);
});
