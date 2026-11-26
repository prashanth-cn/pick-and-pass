import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { makeFakeRex } from '../fixtures/fake-rex-setup.mjs';
import { launchWithExtension } from './harness.mjs';
import { startServer } from './server.mjs';

const FAILED_D =
  'Failed: Claude in that pane is waiting for your answer (permission or question). Answer it, then send again.';

let h;
let server;
let fake;
let page;

const ids = () => fake.state.ids;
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

async function pickCard() {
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

// Everything the history holds, read inside the extension's own origin.
const dump = () =>
  h.sw.evaluate(async () => {
    const P = globalThis.P2C;
    const db = await P.openDb();
    const sends = await P.listSends(db);
    const picks = await new Promise((resolve, reject) => {
      const req = db.transaction('picks').objectStore('picks').getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return { sends, picks };
  });

const setSettings = (v) => h.sw.evaluate((x) => chrome.storage.local.set(x), v);
const gone = () => waitFor(() => !promptFrame(page), { timeout: 3000, what: 'iframe to close' });

before(async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-hist-home-'));
  const claude = join(home, 'claude');
  writeFileSync(claude, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fake = makeFakeRex();
  server = await startServer();
  h = await launchWithExtension({ env: { P2C_HOME: home, P2C_CLAUDE_BIN: claude, ...fake.env } });
  page = await h.context.newPage();
  await page.goto(`${server.url}/page.html`);
  await page.bringToFront();
});

after(async () => {
  await h?.close();
  await server?.close();
});

test('hist-d: a send to pane A stores one send {status:sent, prompt, target.label:Plan tool} and its pick', async () => {
  const frame = await pickCard();
  await frame.locator('#prompt').fill('make this blue');
  await frame.locator('#prompt').press('Enter');
  await frame.waitForFunction(() => document.querySelector('#status').textContent === 'Sent to Plan tool');
  await gone();
  const { sends, picks } = await waitFor(async () => {
    const d = await dump();
    return d.sends.length === 1 && d;
  });
  assert.equal(picks.length, 1);
  const [s] = sends;
  assert.equal(s.status, 'sent');
  assert.equal(s.prompt, 'make this blue');
  assert.equal(s.target.label, 'Plan tool');
  assert.equal(s.target.kind, 'rex-pane');
  assert.equal(s.target.blockId, ids().A);
  assert.equal(s.origin, server.url);
  assert.equal(s.pickId, picks[0].pickId);
  assert.equal(s.bridgePickId, picks[0].pickId);
  assert.deepEqual(s.attachments, []);
  assert.ok(Number.isInteger(s.id) && s.t > 0);
  assert.match(picks[0].thumb, /^data:image\/jpeg;base64,/);
  assert.ok(picks[0].bytes > 0);
  assert.equal(picks[0].pick.selector.length > 0, true);
  assert.ok(picks[0].pick.shotPng.length > 0);
});

test('hist-e: a send to blocked D stores status failed with the error', async () => {
  const frame = await pickCard();
  await frame.locator('#target').selectOption(`rex:${ids().D}`);
  await frame.locator('#prompt').fill('please read this');
  await frame.locator('#send').click();
  await frame.waitForFunction((t) => document.querySelector('#status').textContent === t, FAILED_D);
  const { sends } = await waitFor(async () => {
    const d = await dump();
    return d.sends.length === 2 && d;
  });
  const failed = sends[0]; // newest first
  assert.equal(failed.status, 'failed');
  assert.equal(`Failed: ${failed.error}`, FAILED_D);
  assert.equal(failed.prompt, 'please read this');
  assert.equal(failed.target.blockId, ids().D);
  await frame.locator('#prompt').press('Escape');
  await gone();
});

test('hist-f: Esc in the prompt leaves no pick record', async () => {
  const before = await dump();
  const frame = await pickCard();
  await waitFor(async () => (await dump()).picks.length === before.picks.length + 1, { what: 'pick saved' });
  await frame.locator('#prompt').press('Escape');
  await gone();
  await waitFor(async () => (await dump()).picks.length === before.picks.length, { what: 'pick removed' });
  assert.equal((await dump()).sends.length, before.sends.length);
});

test('hist-g: historyOn false stores nothing', async () => {
  const before = await dump();
  await setSettings({ historyOn: false });
  const frame = await pickCard();
  await frame.locator('#prompt').fill('nothing kept');
  await frame.locator('#prompt').press('Enter');
  await frame.waitForFunction(() => document.querySelector('#status').textContent === 'Sent to Plan tool');
  await gone();
  await setSettings({ historyOn: true });
  assert.deepEqual(await dump(), before);
});

test('hist-i: prune on the real database applies the count, byte and age limits oldest first', async () => {
  const left = await h.sw.evaluate(async () => {
    const P = globalThis.P2C;
    const db = await P.openDb();
    await P.clearAll(db);
    const now = Date.now();
    const H = 3_600_000;
    const seed = async (id, ageH, bytes) => {
      await P.savePick(db, { pickId: id, t: now - ageH * H, bytes, thumb: 't', pick: {} });
      await P.addSend(db, { t: now - ageH * H, pickId: id, prompt: id, status: 'sent' });
    };
    await seed('p1', 5, 60);
    await seed('p2', 4, 60);
    await seed('p3', 3, 60);
    await seed('old', 24 * 40, 1);
    await P.savePick(db, { pickId: 'orphan', t: now - 2 * H, bytes: 1, thumb: 't', pick: {} });
    const out = {};
    out.byAge = (await P.prune(db, { days: 30, maxBytes: 1e9 })).sendIds.length;
    out.byBytes = (await P.prune(db, { days: 30, maxBytes: 100 })).sendIds.length;
    out.byCount = (await P.prune(db, { days: 30, max: 0 })).sendIds.length;
    out.sends = (await P.listSends(db)).map((s) => s.prompt);
    out.picks = await new Promise((resolve) => {
      const r = db.transaction('picks').objectStore('picks').getAllKeys();
      r.onsuccess = () => resolve(r.result);
    });
    await P.clearAll(db);
    db.close();
    return out;
  });
  assert.deepEqual(left, { byAge: 1, byBytes: 2, byCount: 1, sends: [], picks: [] });
});

test('hist-j: the options page shows the history controls and checks the days', async () => {
  const p = await h.context.newPage();
  await p.goto(`chrome-extension://${h.extensionId}/options.html`);
  assert.equal(await p.locator('label:has(#history)').textContent(), ' Keep a history of what you send');
  assert.equal(await p.locator('#history').isChecked(), true);
  assert.equal(await p.locator('#history-days').inputValue(), '30');
  const saved = () => h.sw.evaluate(() => chrome.storage.local.get({ historyOn: 'unset', historyDays: 'unset' }));
  await p.locator('#history-days').fill('400');
  await p.locator('#history-days').dispatchEvent('change');
  assert.equal(await p.locator('#history-note').textContent(), 'Enter a whole number from 1 to 365.');
  await p.locator('#history-days').fill('90');
  await p.locator('#history-days').dispatchEvent('change');
  await waitFor(async () => (await saved()).historyDays === 90);
  assert.equal(await p.locator('#history-note').textContent(), '');
  await p.locator('#history').uncheck();
  await waitFor(async () => (await saved()).historyOn === false);
  await setSettings({ historyOn: true, historyDays: 30 });
  await p.close();
});
