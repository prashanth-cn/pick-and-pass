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

test('hist-k: a pick whose image is dropped is weighed without it', async () => {
  const rec = await h.sw.evaluate(async () => {
    const P = globalThis.P2C;
    const db = await P.openDb();
    await P.clearAll(db);
    const pick = {
      url: 'http://x/',
      shotPng: 'abc',
      html: '',
      text: '',
      styles: {},
      image: { url: 'u', base64: 'a'.repeat(2_100_000) },
    };
    await keepPick({ pickId: 'big', thumb: 'thumb' }, pick);
    const stored = await P.getPick(db, 'big');
    await P.clearAll(db);
    db.close();
    return { bytes: stored.bytes, image: stored.pick.image };
  });
  assert.equal(rec.image.error, 'not kept in history (larger than 2 MB)');
  assert.ok(rec.bytes < 1000, `bytes ${rec.bytes}`);
});

// --- the history page ---
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const MIN = 60_000;

// Replaces the history with `entries`: {t, prompt, status, target, origin?, error?, detail?, attachments?, noPick?}.
const seed = (entries) =>
  h.sw.evaluate(
    async ({ entries, png }) => {
      const P = globalThis.P2C;
      const db = await P.openDb();
      await P.clearAll(db);
      let n = 0;
      for (const e of entries) {
        const pickId = `seed-${n++}`;
        if (!e.noPick) {
          await P.savePick(db, {
            pickId,
            t: e.t,
            bytes: 10,
            thumb: `data:image/jpeg;base64,${png}`,
            pick: { url: e.origin, shotPng: png },
          });
        }
        await P.addSend(db, {
          t: e.t,
          pickId,
          bridgePickId: pickId,
          origin: e.origin,
          prompt: e.prompt,
          target: e.target,
          submit: true,
          status: e.status,
          ...(e.error && { error: e.error }),
          ...(e.detail && { detail: e.detail }),
          attachments: e.attachments ?? [],
        });
      }
      db.close();
    },
    { entries, png: PNG },
  );

let hp;
const openHistory = async () => {
  hp ??= await h.context.newPage();
  await hp.goto(`chrome-extension://${h.extensionId}/history.html`);
  await hp.waitForFunction(() => document.querySelector('#content').getAttribute('aria-busy') === 'false');
  return hp;
};
const rowTexts = (sel) => hp.$$eval(sel, (els) => els.map((e) => e.textContent));
const pane = (label, extra = {}) => ({ kind: 'rex-pane', label, blockId: `b-${label}`, ...extra });

test('page-a: rows newest first with the exact status labels', async () => {
  const now = Date.now();
  await seed([
    { t: now - 5 * MIN, prompt: 'one', status: 'sent', target: pane('A'), origin: 'http://a.test' },
    {
      t: now - 4 * MIN,
      prompt: 'two',
      status: 'delivered',
      target: { kind: 'mod', label: 'B', modId: 'm1', cwd: '/Users/x/b' },
    },
    {
      t: now - 3 * MIN,
      prompt: 'three',
      status: 'queued',
      target: { kind: 'mod', label: 'B', modId: 'm1', cwd: '/Users/x/b' },
    },
    { t: now - 2 * MIN, prompt: 'four', status: 'unconfirmed', target: pane('C'), error: 'did not confirm' },
    {
      t: now - MIN,
      prompt: 'five',
      status: 'failed',
      target: pane('D'),
      error: 'Claude is waiting',
      attachments: [
        { name: 'a.png', bytes: 3 },
        { name: 'b.png', bytes: 3 },
      ],
    },
  ]);
  await openHistory();
  assert.equal(await hp.title(), 'Pick to Claude history');
  assert.equal(await hp.locator('h1').textContent(), 'Pick to Claude history');
  assert.deepEqual(await rowTexts('.row .prompt'), ['five', 'four', 'three', 'two', 'one']);
  assert.deepEqual(await rowTexts('.row .status-badge'), ['Failed', 'Unconfirmed', 'Queued', 'Delivered', 'Sent']);
  assert.equal(await hp.locator('.row .badge.failed').getAttribute('title'), 'Claude is waiting');
  assert.equal(
    await hp.locator('.row', { hasText: 'five' }).locator('.note:not(.error)').textContent(),
    '2 attachments (not kept)',
  );
  assert.equal(await hp.locator('#count').textContent(), '5 entries');
  await hp.waitForFunction(() => document.querySelectorAll('.thumb img').length === 5);
});

test('page-b: search "blue" and the kind and status filters narrow the rows', async () => {
  const now = Date.now();
  await seed([
    { t: now - 3 * MIN, prompt: 'make this blue', status: 'sent', target: pane('A'), origin: 'http://a.test' },
    {
      t: now - 2 * MIN,
      prompt: 'fix the nav',
      status: 'failed',
      target: { kind: 'mod', label: 'M', modId: 'm', cwd: '/x' },
      error: 'e',
    },
    {
      t: now - MIN,
      prompt: 'other',
      status: 'sent',
      target: { kind: 'new-session', label: 'proj', cwd: '/x/proj' },
      origin: 'http://blue.test',
    },
  ]);
  await openHistory();
  await hp.locator('#q').fill('blue');
  assert.deepEqual(await rowTexts('.row .prompt'), ['other', 'make this blue']);
  await hp.locator('#kind').selectOption('rex-pane');
  assert.deepEqual(await rowTexts('.row .prompt'), ['make this blue']);
  assert.equal(await hp.locator('#count').textContent(), 'Showing 1 of 3');
  await hp.locator('#q').fill('');
  await hp.locator('#kind').selectOption('');
  await hp.locator('#status').selectOption('failed');
  assert.deepEqual(await rowTexts('.row .prompt'), ['fix the nav']);
  await hp.locator('#q').fill('zzz');
  assert.equal(await hp.locator('.empty strong').textContent(), 'No matches');
  await hp.getByRole('button', { name: 'Clear filters' }).click();
  assert.equal(await hp.locator('.row').count(), 3);
});

test('page-c: two mod sessions group under two headers', async () => {
  const now = Date.now();
  const mod = (label, modId, cwd) => ({ kind: 'mod', label, modId, cwd });
  await seed([
    { t: now - 3 * MIN, prompt: 'a1', status: 'delivered', target: mod('Alpha', 'm-a', '/Users/x/proj/a') },
    { t: now - 2 * MIN, prompt: 'b1', status: 'delivered', target: mod('Beta', 'm-b', '/Users/x/proj/b') },
    { t: now - MIN, prompt: 'a2', status: 'delivered', target: mod('Alpha', 'm-a', '/Users/x/proj/a') },
  ]);
  await openHistory();
  await hp.locator('#group').check();
  assert.deepEqual(await rowTexts('h2'), ['Alpha — ~/proj/a', 'Beta — ~/proj/b']);
  assert.deepEqual(await rowTexts('section:first-of-type .prompt'), ['a2', 'a1']);
});

test('page-d: Open screenshot shows the image', async () => {
  await seed([
    { t: Date.now(), prompt: 'with shot', status: 'sent', target: pane('A') },
    { t: Date.now() - MIN, prompt: 'no pick', status: 'sent', target: pane('A'), noPick: true },
  ]);
  await openHistory();
  await hp.locator('.row', { hasText: 'with shot' }).getByRole('button', { name: 'Open screenshot' }).click();
  await hp.waitForFunction(
    () => document.querySelector('#shot').open && document.querySelector('#shot-img').naturalWidth > 0,
  );
  assert.match(await hp.locator('#shot-img').getAttribute('src'), /^blob:/);
  await hp.keyboard.press('Escape');
  assert.equal(await hp.locator('#shot').evaluate((d) => d.open), false);
  await hp.waitForFunction(() => !document.querySelector('#shot-img').hasAttribute('src'));
  await hp.locator('.row', { hasText: 'no pick' }).getByRole('button', { name: 'Open screenshot' }).click();
  await hp.waitForFunction(() => document.querySelector('#status-line').textContent === 'Screenshot no longer kept.');
});

test('page-e: Copy prompt calls writeText with the prompt (stubbed)', async () => {
  await seed([{ t: Date.now(), prompt: 'copy me\nsecond line', status: 'sent', target: pane('A') }]);
  await openHistory();
  await hp.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (t) => (window.__copied = t) },
    }),
  );
  await hp.getByRole('button', { name: 'Copy prompt' }).click();
  await hp.waitForFunction(() => window.__copied !== undefined);
  assert.equal(await hp.evaluate(() => window.__copied), 'copy me\nsecond line');
  assert.equal(await hp.locator('#status-line').textContent(), 'Copied.');
});

test('page-f: Delete removes the row and the record', async () => {
  const now = Date.now();
  await seed([
    { t: now - MIN, prompt: 'keep', status: 'sent', target: pane('A') },
    { t: now, prompt: 'drop', status: 'sent', target: pane('A') },
  ]);
  await openHistory();
  await hp.locator('.row', { hasText: 'drop' }).getByRole('button', { name: 'Delete' }).click();
  await hp.waitForFunction(() => document.querySelectorAll('.row').length === 1);
  assert.deepEqual(await rowTexts('.row .prompt'), ['keep']);
  const d = await dump();
  assert.deepEqual(
    d.sends.map((s) => s.prompt),
    ['keep'],
  );
  assert.deepEqual(
    d.picks.map((p) => p.pickId),
    ['seed-0'],
  );
  assert.equal(await hp.locator('#status-line').textContent(), 'Deleted.');
});

test('page-g: Delete all, confirm, then the empty state text', async () => {
  await seed([
    { t: Date.now(), prompt: 'x', status: 'sent', target: pane('A') },
    { t: Date.now() - MIN, prompt: 'y', status: 'sent', target: pane('A') },
  ]);
  await openHistory();
  await hp.locator('#clear').click();
  assert.equal(await hp.locator('#confirm-text').textContent(), 'Delete all 2 entries? This cannot be undone.');
  await hp.locator('#confirm-cancel').click();
  assert.equal(await hp.locator('.row').count(), 2);
  await hp.locator('#clear').click();
  await hp.locator('#confirm-ok').click();
  const shortcut = await h.sw.evaluate(
    async () => (await chrome.commands.getAll()).find((c) => c.name === 'start-pick')?.shortcut,
  );
  await hp.waitForFunction(() => document.querySelector('.empty'));
  assert.equal(
    await hp.locator('.empty div').textContent(),
    `No sends yet. Pick an element with ${shortcut || 'the toolbar button'} and send it to Claude.`,
  );
  assert.deepEqual(await dump(), { sends: [], picks: [] });
});

test('page-h: a prompt holding <img src=x onerror=alert(1)> renders as text', async () => {
  const evil = '<img src=x onerror="window.__x=1">';
  await seed([
    { t: Date.now(), prompt: evil, status: 'failed', error: evil, target: pane(evil), origin: 'http://a.test' },
  ]);
  await openHistory();
  await hp.waitForTimeout(300);
  assert.equal(await hp.locator('.row .prompt').textContent(), evil);
  assert.equal(await hp.locator('.row .target').textContent(), evil);
  assert.equal(await hp.locator('.row img[src="x"]').count(), 0);
  assert.equal(await hp.evaluate(() => window.__x), undefined);
});

test('page-i: a new send shows up without a reload', async () => {
  await seed([]);
  await openHistory();
  assert.equal(await hp.locator('.row').count(), 0);
  await hp.bringToFront();
  await page.bringToFront();
  const frame = await pickCard();
  await frame.locator('#prompt').fill('live row');
  await frame.locator('#prompt').press('Enter');
  await hp.waitForFunction(() => document.querySelector('.row .prompt')?.textContent === 'live row');
  await gone();
});
