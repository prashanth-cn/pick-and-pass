import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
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
  h = await launchWithExtension({ env: { PAP_HOME: home, PAP_CLAUDE_BIN: claude, ...fake.env } });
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
  assert.equal(
    await p.locator('label:has(#history)').textContent(),
    ' Keep a history of what you send (the prompt, a screenshot and the page HTML, only in this browser)',
  );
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
  await hp.bringToFront();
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
  assert.equal(await hp.title(), 'Pick and Pass history');
  assert.equal(await hp.locator('h1').textContent(), 'Pick and Pass history');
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

// --- resend, and who may ask the service worker for it ---
// Records every native message the service worker sends (op and pickId only).
const recordNative = () =>
  h.sw.evaluate(() => {
    globalThis.__native = [];
    if (globalThis.__nativeWrapped) return;
    globalThis.__nativeWrapped = true;
    const orig = chrome.runtime.sendNativeMessage.bind(chrome.runtime);
    chrome.runtime.sendNativeMessage = (host, m, cb) => {
      globalThis.__native.push({ op: m.op, pickId: m.pickId });
      return orig(host, m, cb);
    };
  });
const nativeCalls = () => h.sw.evaluate(() => globalThis.__native);
const writes = () =>
  fake
    .calls()
    .filter((c) => c.argv.includes('write'))
    .map((c) => ({ block: c.argv[c.argv.indexOf('-b') + 1], data: JSON.parse(c.stdin).data }));

async function realSend(prompt) {
  await setSettings({ historyOn: true, historyDays: 30 });
  await h.sw.evaluate(async () => {
    const P = globalThis.P2C;
    const db = await P.openDb();
    await P.clearAll(db);
    db.close();
  });
  const frame = await pickCard();
  await frame.locator('#prompt').fill(prompt);
  await frame.locator('#prompt').press('Enter');
  await frame.waitForFunction(() => document.querySelector('#status').textContent === 'Sent to Plan tool');
  await gone();
  await waitFor(async () => (await dump()).sends.length === 1, { what: 'the send' });
}

test('resend-a: a real send to A, then Resend to C writes again with the same prompt and a different existing shot', async () => {
  await realSend('make this red');
  await openHistory();
  const before = writes().length;
  await hp.locator('.row').getByRole('button', { name: 'Resend' }).click();
  const sel = hp.locator('.resend .resend-target');
  await sel.waitFor();
  const first = await sel.locator('option').first().textContent();
  assert.match(first, /^Plan tool — /); // the row's own target is first
  await sel.selectOption(`rex:${ids().C}`);
  assert.equal(await hp.locator('.resend').getByText('Press Enter after pasting').isVisible(), true);
  await hp.locator('.resend').getByRole('button', { name: 'Send' }).click();
  await hp.waitForFunction(
    () => document.querySelector('.resend [role=status]')?.textContent.length > 'Sending…'.length,
  );
  const [a, c] = writes().slice(before - 1);
  assert.equal(c.block, ids().C);
  const shot = (w) => /^screenshot: (.+)$/m.exec(w.data)[1];
  assert.equal(c.data.startsWith('\x1b[200~make this red\n\n<picked-element'), true);
  assert.notEqual(shot(c), shot(a));
  assert.ok(existsSync(shot(c)), shot(c));
  await waitFor(async () => (await dump()).sends.length === 2, { what: 'the resent row' });
  const d = await dump();
  const [fresh, orig] = d.sends.sort((x, y) => y.t - x.t);
  assert.equal(fresh.resentFrom, orig.id);
  assert.equal(fresh.prompt, 'make this red');
  assert.equal(fresh.target.blockId, ids().C);
  assert.equal(fresh.pickId, orig.pickId);
  assert.notEqual(fresh.bridgePickId, orig.bridgePickId);
  assert.equal(d.picks.length, 1);
});

test('resend-b: resend with the pick record deleted gives the exact error', async () => {
  await realSend('gone soon');
  await h.sw.evaluate(async () => {
    const P = globalThis.P2C;
    const db = await P.openDb();
    const [s] = await P.listSends(db);
    await P.deletePick(db, s.pickId);
    db.close();
  });
  await openHistory();
  await hp.locator('.row').getByRole('button', { name: 'Resend' }).click();
  await hp.locator('.resend .resend-target').waitFor();
  await hp.locator('.resend').getByRole('button', { name: 'Send' }).click();
  await hp.waitForFunction(() => document.querySelector('.resend [role=status]')?.className === 'error');
  assert.equal(
    await hp.locator('.resend [role=status]').textContent(),
    "Failed: This entry's page data is no longer kept. History keeps it for 30 days.",
  );
});

test('resend-c: the resent message has one picked-element block and no ESC inside it', async () => {
  await realSend('x \x1b[201~ y');
  await openHistory();
  const before = writes().length;
  await hp.locator('.row').getByRole('button', { name: 'Resend' }).click();
  await hp.locator('.resend .resend-target').waitFor();
  await hp.locator('.resend').getByRole('button', { name: 'Send' }).click();
  await waitFor(() => writes().length === before + 1, { what: 'the resent write' });
  await waitFor(async () => (await dump()).sends.length === 2, { what: 'the resent row' });
  const { data } = writes().at(-1);
  assert.equal(data.split('<picked-element').length, 2);
  assert.equal(data.split('</picked-element>').length, 2);
  assert.equal(data.slice(6, -6).includes('\x1b'), false); // only the bracketed-paste markers carry ESC
});

test('resend-d: the target list has the prompt model and effort choices for a new session', async () => {
  await seed([
    {
      t: Date.now(),
      prompt: 'p',
      status: 'sent',
      target: { kind: 'new-session', cwd: '/tmp/p2c-a', model: 'opus', effort: 'high', label: 'p2c-a' },
      attachments: [{ name: 'a.png', bytes: 1 }],
    },
  ]);
  await openHistory();
  await hp.locator('.row').getByRole('button', { name: 'Resend' }).click();
  await hp.locator('.resend .resend-target').waitFor();
  assert.match(await hp.locator('.resend .resend-target option').first().textContent(), /^New session in /);
  assert.equal(await hp.locator('.resend select[aria-label=Model]').inputValue(), 'opus');
  assert.equal(await hp.locator('.resend select[aria-label=Effort]').inputValue(), 'high');
  assert.equal(await hp.locator('.resend select[aria-label=Model] option').count(), 9);
  assert.equal(await hp.locator('.resend').getByText('Attachments are not resent.').count(), 1);
  assert.equal(await hp.locator('.resend').getByRole('button', { name: 'Start session' }).count(), 1);
});

test('resend-e: prune keeps the pick of an open prompt (pending:*) however old, and drops it once closed', async () => {
  const r = await h.sw.evaluate(async () => {
    const P = globalThis.P2C;
    const db = await P.openDb();
    await P.clearAll(db);
    await P.savePick(db, { pickId: 'old-open', t: Date.now() - 5 * 3_600_000, bytes: 1, thumb: 't', pick: {} });
    await chrome.storage.session.set({ 'pending:77': { pickId: 'old-open' } });
    await recordSend({ pickId: 'x', prompt: 'p', target: { kind: 'desktop' } }, { ok: true });
    const kept = !!(await P.getPick(db, 'old-open'));
    await chrome.storage.session.remove('pending:77');
    await recordSend({ pickId: 'x', prompt: 'p', target: { kind: 'desktop' } }, { ok: true });
    const after = !!(await P.getPick(db, 'old-open'));
    await P.clearAll(db);
    db.close();
    return { kept, after };
  });
  assert.deepEqual(r, { kept: true, after: false });
});

test('guard-a: a message from the picker content script, or from the prompt page, cannot discard or resend', async () => {
  await recordNative();
  const send = (type) =>
    h.sw.evaluate(
      async ({ pattern, type }) => {
        const [tab] = await chrome.tabs.query({ url: pattern });
        const [r] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: 'ISOLATED',
          func: (type) => chrome.runtime.sendMessage({ type, pickId: '20260101-000000-abcdef', id: 1 }),
          args: [type],
        });
        return r.result;
      },
      { pattern: `${server.url}/*`, type },
    );
  for (const type of ['discard', 'resend', 'targets']) {
    const r = await send(type);
    assert.equal(r.ok, false, type);
    assert.equal(r.error, 'This message is not allowed from here', type);
  }
  const ops = (await nativeCalls()).map((c) => c.op);
  assert.equal(ops.includes('discard'), false);
  assert.equal(ops.includes('targets'), false);
  // a bare prompt page (no pick nonce) may ask for neither discard nor targets (SR6 Ext-B1); history.html may ask for targets
  const pp = await h.context.newPage();
  await pp.goto(`chrome-extension://${h.extensionId}/prompt.html`);
  const viaPrompt = (type) =>
    pp.evaluate((type) => chrome.runtime.sendMessage({ type, pickId: '20260101-000000-abcdef' }), type);
  assert.equal((await viaPrompt('discard')).ok, false);
  assert.equal((await viaPrompt('targets')).ok, false);
  await pp.close();
  await openHistory();
  assert.equal((await hp.evaluate(() => chrome.runtime.sendMessage({ type: 'targets' }))).ok, true);
});

test("page-j: Delete discards the send's own resend copy; the shared pick goes only with its last send", async () => {
  await seed([{ t: Date.now(), prompt: 'solo', status: 'sent', target: pane('A') }]);
  await h.sw.evaluate(async () => {
    const P = globalThis.P2C;
    const db = await P.openDb();
    const base = (await P.listSends(db))[0];
    const { id, ...rest } = base;
    await P.addSend(db, { ...rest, t: base.t - 1, prompt: 'twin', bridgePickId: 'bridge-twin' });
    db.close();
  });
  await recordNative();
  await openHistory();
  await hp.locator('.row', { hasText: 'twin' }).getByRole('button', { name: 'Delete' }).click();
  await hp.waitForFunction(() => document.querySelectorAll('.row').length === 1);
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(await nativeCalls(), [{ op: 'discard', pickId: 'bridge-twin' }]); // seed-0 is still used by 'solo'
  await hp.locator('.row', { hasText: 'solo' }).getByRole('button', { name: 'Delete' }).click();
  await hp.waitForFunction(() => document.querySelectorAll('.row').length === 0);
  await waitFor(async () => (await nativeCalls()).length === 2, { what: 'two discards' });
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(await nativeCalls(), [
    { op: 'discard', pickId: 'bridge-twin' },
    { op: 'discard', pickId: 'seed-0' },
  ]);
});

test('page-k: Delete all sends a discard for each stored pick and each send copy, one at a time', async () => {
  await seed([
    { t: Date.now(), prompt: 'x', status: 'sent', target: pane('A') },
    { t: Date.now() - MIN, prompt: 'y', status: 'sent', target: pane('A') },
  ]);
  await h.sw.evaluate(async () => {
    const P = globalThis.P2C;
    const db = await P.openDb();
    const base = (await P.listSends(db))[0];
    const { id, ...rest } = base;
    await P.addSend(db, { ...rest, bridgePickId: 'bridge-resent' });
    db.close();
  });
  await recordNative();
  await openHistory();
  await hp.locator('#clear').click();
  await hp.locator('#confirm-ok').click();
  await waitFor(async () => (await nativeCalls()).length >= 3, { what: 'three discards' });
  await new Promise((r) => setTimeout(r, 300));
  const calls = await nativeCalls();
  assert.deepEqual(
    calls.map((c) => c.op),
    ['discard', 'discard', 'discard'],
  );
  assert.deepEqual(calls.map((c) => c.pickId).sort(), ['bridge-resent', 'seed-0', 'seed-1']);
});

// --- history page: re-renders, thumbnails, the database ---
const DAY = 86_400_000;
const reloadHistory = () =>
  h.sw.evaluate(() => chrome.runtime.sendMessage({ type: 'history-changed' }).catch(() => {}));

test('page-l: a history reload keeps an open Resend form, its focus and its result', async () => {
  await realSend('keep the form');
  await openHistory();
  await hp.locator('.row').getByRole('button', { name: 'Resend' }).click();
  const sel = hp.locator('.resend .resend-target');
  await sel.waitFor();
  await sel.focus();
  await reloadHistory();
  await hp.waitForTimeout(400);
  assert.equal(await hp.locator('.resend .resend-target').count(), 1);
  assert.equal(await hp.evaluate(() => document.activeElement?.classList.contains('resend-target')), true);
  await hp.locator('.resend .resend-target').selectOption(`rex:${ids().C}`);
  await hp.locator('.resend').getByRole('button', { name: 'Send' }).click();
  await hp.waitForFunction(
    () => document.querySelector('.resend [role=status]')?.textContent.length > 'Sending…'.length,
  );
  const text = await hp.locator('.resend [role=status]').textContent();
  await hp.waitForTimeout(600);
  assert.equal(await hp.locator('.resend [role=status]').count(), 1);
  assert.equal(await hp.locator('.resend [role=status]').textContent(), text);
});

test('page-m: a reload keeps the focus on an expanded prompt; its title says what a click does', async () => {
  await seed([{ t: Date.now(), prompt: 'long prompt', status: 'sent', target: pane('A') }]);
  await openHistory();
  const prompt = hp.locator('.row .prompt');
  await prompt.click();
  assert.equal(await prompt.getAttribute('aria-expanded'), 'true');
  assert.equal(await prompt.getAttribute('title'), 'Show less of the prompt');
  await reloadHistory();
  await hp.waitForTimeout(400);
  assert.equal(await hp.evaluate(() => document.activeElement?.classList.contains('prompt')), true);
  assert.equal(await prompt.getAttribute('aria-expanded'), 'true');
  await prompt.click();
  assert.equal(await prompt.getAttribute('title'), 'Show the whole prompt');
});

test('page-n: Delete all keeps the bridge copy of a pick whose prompt is open', async () => {
  await seed([{ t: Date.now(), prompt: 'older', status: 'sent', target: pane('A') }]); // enables Delete all
  const frame = await pickCard();
  const openId = await h.sw.evaluate(async () => {
    const all = await chrome.storage.session.get(null);
    return Object.entries(all).find(([k]) => k.startsWith('pending:'))?.[1].pickId;
  });
  assert.ok(openId);
  await recordNative();
  await openHistory();
  await hp.locator('#clear').click();
  await hp.locator('#confirm-ok').click();
  await hp.waitForTimeout(500);
  const discards = async () => (await nativeCalls()).filter((c) => c.op === 'discard' && c.pickId === openId);
  assert.deepEqual(await discards(), []);
  await frame.locator('#prompt').press('Escape');
  await gone();
  await waitFor(async () => (await discards()).length > 0, { what: 'the discard after Escape' });
});

test('page-o: re-renders read each thumbnail once', async () => {
  await seed([
    { t: Date.now(), prompt: 'one', status: 'sent', target: pane('A') },
    { t: Date.now() - MIN, prompt: 'two', status: 'sent', target: pane('A') },
  ]);
  await openHistory();
  await hp.waitForFunction(() => document.querySelectorAll('.thumb img').length === 2);
  await hp.evaluate(() => {
    window.__gets = 0;
    const orig = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (...a) {
      if (this.name === 'picks') window.__gets++;
      return orig.apply(this, a);
    };
  });
  await reloadHistory();
  await hp.waitForFunction(() => document.querySelectorAll('.thumb img').length === 2);
  await reloadHistory();
  await hp.waitForFunction(() => document.querySelectorAll('.thumb img').length === 2);
  assert.equal(await hp.evaluate(() => window.__gets), 0);
  assert.equal(await hp.locator('.thumb img').count(), 2);
});

test('hist-l: lowering historyDays prunes even with history off', async () => {
  await setSettings({ historyOn: false, historyDays: 30 });
  await seed([{ t: Date.now() - 10 * DAY, prompt: 'old', status: 'sent', target: pane('A') }]);
  await setSettings({ historyDays: 5 });
  await waitFor(async () => (await dump()).sends.length === 0, { what: 'the old send pruned' });
  await setSettings({ historyOn: true, historyDays: 30 });
});

test(
  'db-a: deleting the history database while the worker holds it is not blocked',
  async () => {
    await hp?.close();
    hp = undefined;
    await setSettings({ historyOn: true });
    const r = await h.sw.evaluate(async () => {
      await recordSend({ pickId: 'x', prompt: 'p', target: { kind: 'desktop' } }, { ok: true });
      const deleted = await new Promise((resolve) => {
        const req = indexedDB.deleteDatabase('p2c-history');
        req.onsuccess = () => resolve('deleted');
        req.onerror = () => resolve('error');
        req.onblocked = () => setTimeout(() => resolve('blocked'), 1000);
      });
      await recordSend({ pickId: 'y', prompt: 'p', target: { kind: 'desktop' } }, { ok: true });
      const db = await globalThis.P2C.openDb();
      const n = (await globalThis.P2C.listSends(db)).length;
      db.close();
      return { deleted, n };
    });
    assert.deepEqual(r, { deleted: 'deleted', n: 1 });
  },
  { timeout: 30000 },
);
