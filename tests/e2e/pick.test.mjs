import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { isPickId } from '../../bridge/validate.mjs';
import { makeFakeRex } from '../fixtures/fake-rex-setup.mjs';
import { launchWithExtension } from './harness.mjs';
import { startServer } from './server.mjs';

let CLAUDE_BIN; // an executable stand-in; the bridge refuses a claude that is missing or not absolute
const FAILED_D =
  'Failed: Claude in that pane is waiting for your answer (permission or question). Answer it, then send again.';

let h;
let server;
let cspServer;
let otherServer;
let slowServer;
let fake;
let home;
let picks;
let page;
const timings = {};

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

async function startPicker(base) {
  const t0 = Date.now();
  await h.sw.evaluate(async (pattern) => {
    const [tab] = (await chrome.tabs.query({ url: pattern, active: true })).length
      ? await chrome.tabs.query({ url: pattern, active: true })
      : await chrome.tabs.query({ url: pattern });
    await startPicker(tab.id);
  }, `${base}/*`);
  return Date.now() - t0;
}

async function hoverCard(p) {
  const box = await p.locator('#card').boundingBox();
  const at = { x: box.x + 10, y: box.y + 10 };
  await p.mouse.move(at.x, at.y);
  await waitFor(() => p.evaluate(() => document.querySelector('[data-p2c-rect]')?.dataset.p2cRect), {
    what: 'overlay rect',
  });
  return at;
}

async function pickCard(p, base) {
  const overlay = await startPicker(base);
  const at = await hoverCard(p);
  const t0 = Date.now();
  await p.mouse.click(at.x, at.y);
  const frame = await waitFor(() => promptFrame(p), { what: 'prompt iframe' });
  await frame.waitForFunction(() => document.activeElement?.id === 'prompt');
  const prompt = Date.now() - t0;
  const t1 = Date.now();
  await frame.waitForFunction(
    () => document.querySelectorAll('#target option').length > 0 && !document.querySelector('#send').disabled,
  );
  return { frame, overlay, prompt, targets: Date.now() - t1 };
}

// Lock folders (.lock-rex-*) live in picks/ during a Rex send and are not picks.
const pickDirs = () => (existsSync(picks) ? readdirSync(picks).filter(isPickId) : []);
const lockDirs = () => (existsSync(picks) ? readdirSync(picks).filter((n) => n.startsWith('.lock-')) : []);
const writeCalls = () => fake.calls().filter((c) => c.argv.includes('write'));

before(async () => {
  home = mkdtempSync(join(tmpdir(), 'p2c-home-'));
  picks = join(home, 'picks');
  CLAUDE_BIN = join(home, 'claude');
  writeFileSync(CLAUDE_BIN, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fake = makeFakeRex();
  server = await startServer();
  cspServer = await startServer({ headers: { 'Content-Security-Policy': "frame-src 'none'; default-src 'self'" } });
  otherServer = await startServer();
  slowServer = await startServer({
    slow: { '/slow.png': { file: 'hero.png', delayMs: 2500 }, '/slow2.png': { file: 'hero.png', delayMs: 2500 } },
  });
  h = await launchWithExtension({ env: { PAP_HOME: home, PAP_CLAUDE_BIN: CLAUDE_BIN, ...fake.env } });
  page = await h.context.newPage();
  await page.goto(`${server.url}/page.html`);
  await page.bringToFront();
});

after(async () => {
  await h?.close();
  await server?.close();
  await cspServer?.close();
  await otherServer?.close();
  await slowServer?.close();
});

test('a: pick, prompt, send to the idle pane as one bracketed paste', async () => {
  const { frame, overlay, prompt, targets } = await pickCard(page, server.url);
  Object.assign(timings, { overlay, prompt, targets });

  const rect = await page.evaluate(() => {
    const r = document.querySelector('#card').getBoundingClientRect();
    return [r.left, r.top, r.width, r.height].map(Math.round).join(',');
  });
  assert.equal(rect, '100,120,300,150');
  assert.equal(await page.evaluate(() => window.clicked), undefined, 'the page must not see the click');

  const options = await frame.$$eval('#target option', (os) => os.map((o) => o.textContent));
  assert.deepEqual(options, [
    'Plan tool — /tmp/p2c-a · work',
    'Busy one — /tmp/p2c-c · work · working',
    'Needs answer — /tmp/p2c-d · other · waiting for you',
    'New session…',
    'Copy to clipboard',
  ]);
  assert.equal(await frame.locator('#folder').isHidden(), true);
  assert.equal(await frame.locator('#submit').isVisible(), true);

  await frame.locator('#prompt').fill('make this blue');
  const t0 = Date.now();
  await frame.locator('#prompt').press('Enter');
  await frame.waitForFunction(() => document.querySelector('#status').textContent === 'Sent to Plan tool');
  timings.send = Date.now() - t0;
  assert.deepEqual(lockDirs(), [], 'the Rex pane lock is gone after the send');

  const calls = fake.calls();
  const i = calls.findIndex((c) => c.argv.includes('write'));
  assert.ok(i >= 0, 'no write call');
  const write = calls[i];
  assert.deepEqual(write.argv, ['block', 'call', '-s', ids().S1, '-b', ids().A, 'write', '-']);
  const { data } = JSON.parse(write.stdin);
  assert.ok(data.startsWith('\x1b[200~make this blue\n\n<picked-element'), data.slice(0, 60));
  assert.ok(data.endsWith('</picked-element>\x1b[201~'));
  assert.deepEqual(calls[i + 1].argv, ['send-key', '-s', ids().S1, '-b', ids().A, 'enter']);

  const shot = /^screenshot: (.+)$/m.exec(data)[1];
  assert.ok(existsSync(shot), shot);
  const png = readFileSync(shot);
  const [w, hgt] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  assert.ok(Math.abs(w - 600) <= 2 && Math.abs(hgt - 300) <= 2, `${w}x${hgt}`);

  await waitFor(() => !promptFrame(page), { timeout: 3000, what: 'iframe to close' });
});

test('b: the last used pane is preselected', async () => {
  const { frame } = await pickCard(page, server.url);
  assert.equal(await frame.locator('#target').inputValue(), `rex:${ids().A}`);
});

test('c: a blocked pane is refused and the text stays', async () => {
  const frame = promptFrame(page);
  await frame.locator('#target').selectOption(`rex:${ids().D}`);
  await frame.locator('#prompt').fill('please read this');
  await frame.locator('#send').click();
  await frame.waitForFunction((t) => document.querySelector('#status').textContent === t, FAILED_D);
  assert.equal(await frame.locator('#prompt').inputValue(), 'please read this');
  assert.equal(
    writeCalls().filter((c) => c.argv.includes(ids().D)).length,
    0,
    'nothing may be typed into the blocked pane',
  );
});

test('d: Esc while hovering leaves no pick; Esc in the prompt deletes the pick', async () => {
  await page.reload();
  const before = pickDirs();
  await startPicker(server.url);
  await hoverCard(page);
  await page.keyboard.press('Escape');
  await waitFor(() => page.evaluate(() => !document.querySelector('[data-p2c-rect]')), { what: 'overlay removal' });
  assert.deepEqual(
    pickDirs().filter((n) => !before.includes(n)),
    [],
  );

  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !pickDirs().includes(fresh[0]), { what: 'pick folder deletion' });
  await waitFor(() => !promptFrame(page), { what: 'iframe to close' });
});

// The picker's Esc sends a cancel for a tab with no pick. If it is still running when the next pick starts, it must
// not forget that pick: its folder would be untracked and Esc in the prompt could not discard it.
test('d2: a slow cancel from the hover Esc does not orphan the next pick', async () => {
  await page.reload();
  await h.sw.evaluate(() => {
    const store = chrome.storage.session;
    const orig = store.get.bind(store);
    store.get = async (...args) => {
      if (typeof args[0] !== 'string' || !args[0].startsWith('pending:')) return orig(...args);
      store.get = orig; // slows only the cancel's lookup of the saved pick; it finds none, then answers late
      const found = await orig(...args);
      await new Promise((r) => setTimeout(r, 2500));
      return found;
    };
  });
  await startPicker(server.url);
  await hoverCard(page);
  await page.keyboard.press('Escape');
  await waitFor(() => page.evaluate(() => !document.querySelector('[data-p2c-rect]')), { what: 'overlay removal' });
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  await new Promise((r) => setTimeout(r, 3000)); // the slow cancel has finished by now
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !pickDirs().includes(fresh[0]), { what: 'pick folder deletion' });
  await waitFor(() => !promptFrame(page), { what: 'iframe to close' });
});

// The same stale cancel, but its lookup is slow enough to find the next pick's saved record: it must not discard it.
test('d3: a slow cancel from the hover Esc does not discard the next pick', async () => {
  await page.reload();
  await h.sw.evaluate(() => {
    const store = chrome.storage.session;
    const orig = store.get.bind(store);
    store.get = async (...args) => {
      if (typeof args[0] !== 'string' || !args[0].startsWith('pending:')) return orig(...args);
      store.get = orig; // slows only the cancel's lookup of the saved pick; it answers after the next pick is saved
      await new Promise((r) => setTimeout(r, 2500));
      return orig(...args);
    };
  });
  await startPicker(server.url);
  await hoverCard(page);
  await page.keyboard.press('Escape');
  await waitFor(() => page.evaluate(() => !document.querySelector('[data-p2c-rect]')), { what: 'overlay removal' });
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  await new Promise((r) => setTimeout(r, 3500)); // the slow cancel has finished by now
  assert.ok(pickDirs().includes(fresh[0]), 'the stale cancel discarded the new pick');
  assert.ok(promptFrame(page), 'the stale cancel closed the prompt');
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !pickDirs().includes(fresh[0]), { what: 'pick folder deletion' });
  await waitFor(() => !promptFrame(page), { what: 'iframe to close' });
});

// Stops the extension's service worker (as Chrome does when it is idle) and wakes it with `wake`. The worker handle
// stays the same, so a marker set before the stop proves the next worker started from nothing.
async function restartSw(wake) {
  await h.sw.evaluate(() => {
    globalThis.__before = true;
  });
  const cdp = await h.context.newCDPSession(page);
  const versions = [];
  cdp.on('ServiceWorker.workerVersionUpdated', (e) => versions.push(...e.versions));
  await cdp.send('ServiceWorker.enable');
  await waitFor(() => versions.some((v) => v.scriptURL.includes(h.extensionId)), { what: 'service worker version' });
  for (const v of versions.filter((v) => v.scriptURL.includes(h.extensionId))) {
    await cdp.send('ServiceWorker.stopWorker', { versionId: v.versionId });
  }
  await waitFor(() => versions.some((v) => v.runningStatus === 'stopped'), { what: 'service worker stop' });
  await cdp.detach();
  await wake();
  assert.equal(await h.sw.evaluate(() => globalThis.__before), undefined, 'the service worker did not restart');
}

// Chrome stops an idle service worker, which empties the in-memory pick state: a cancel must still find the pick in
// chrome.storage.session.
test('d4: Esc in the prompt after a service worker restart deletes the pick', async () => {
  await page.reload();
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  await restartSw(() => frame.evaluate(() => chrome.runtime.sendMessage({ tabId, type: 'getPick' })));
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !pickDirs().includes(fresh[0]), { what: 'pick folder deletion' });
});

test('d5: the picker cancel after a service worker restart deletes the pick', async () => {
  await page.reload();
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  await restartSw(() => frame.evaluate(() => chrome.runtime.sendMessage({ tabId, type: 'getPick' })));
  await startPicker(server.url); // the picker that made the pick cancels itself, naming its pick
  await waitFor(() => !pickDirs().includes(fresh[0]), { what: 'pick folder deletion' });
  await page.keyboard.press('Escape');
  await waitFor(() => page.evaluate(() => !document.querySelector('[data-p2c-rect]')), { what: 'overlay removal' });
});

test('d6: a stale prompt cancel leaves the newer pick and its image wait alone', async () => {
  await page.reload();
  await h.sw.evaluate(() => {
    globalThis.__drops = 0;
    const drop = imageWaits.drop.bind(imageWaits);
    imageWaits.drop = (...args) => {
      globalThis.__drops++;
      return drop(...args);
    };
  });
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  await frame.evaluate(() => chrome.runtime.sendMessage({ tabId, type: 'cancel', pickId: 'an-older-pick' }));
  assert.equal(await h.sw.evaluate(() => globalThis.__drops), 0, 'a stale cancel dropped the image wait');
  assert.ok(pickDirs().includes(fresh[0]), 'a stale cancel discarded the pick');
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !pickDirs().includes(fresh[0]), { what: 'pick folder deletion' });
});

// A cancel that is slow after it matched its pick (here: the bridge's discard) must not forget the pick that landed
// meanwhile: the picker's own cancel (token) and the prompt's (pickId) both run.
test('d7: a slow cancel that matched does not forget the next pick', async () => {
  await page.reload();
  await h.sw.evaluate(() => {
    const send = chrome.runtime.sendNativeMessage.bind(chrome.runtime);
    let slowed = false;
    chrome.runtime.sendNativeMessage = (host, msg, cb) => {
      if (msg.op !== 'discard' || slowed) return send(host, msg, cb);
      slowed = true; // only the first discard, the prompt's cancel, is slow
      chrome.runtime.sendNativeMessage = send;
      setTimeout(() => send(host, msg, cb), 2500);
    };
  });
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const first = pickDirs().filter((n) => !known.includes(n));
  assert.equal(first.length, 1);
  await frame.locator('#prompt').press('Escape');
  const second = await pickCard(page, server.url); // the old picker cancels itself, then the next pick lands
  const fresh = pickDirs().filter((n) => !known.includes(n) && !first.includes(n));
  assert.equal(fresh.length, 1);
  await new Promise((r) => setTimeout(r, 3500)); // the slow cancel has finished by now
  assert.ok(pickDirs().includes(fresh[0]), 'the slow cancel discarded the new pick');
  assert.ok(promptFrame(page), 'the slow cancel closed the new prompt');
  await second.frame.locator('#prompt').press('Escape');
  await waitFor(() => !pickDirs().includes(fresh[0]), { what: 'pick folder deletion' });
});

// After a service worker restart, staging is empty while the saved pick is still in chrome.storage.session.
// Starting a new picker cancels the old one (naming its token); pressing Esc while hovering must not wipe
// pending:<tab> before the old cancel reads and discards the pick.
test('d8: hover Esc after a service worker restart does not forget an earlier pick before it is discarded', async () => {
  await page.reload();
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  await restartSw(() => frame.evaluate(() => chrome.runtime.sendMessage({ tabId, type: 'getPick' })));
  await h.sw.evaluate(() => {
    const store = chrome.storage.session;
    const orig = store.get.bind(store);
    store.get = async (...args) => {
      if (typeof args[0] !== 'string' || !args[0].startsWith('pending:')) return orig(...args);
      store.get = orig; // slows only the old picker's cancel lookup; hover-Esc arrives meanwhile
      await new Promise((r) => setTimeout(r, 1000));
      return orig(...args);
    };
  });
  await startPicker(server.url);
  await hoverCard(page);
  await page.keyboard.press('Escape');
  await waitFor(() => page.evaluate(() => !document.querySelector('[data-p2c-rect]')), { what: 'overlay removal' });
  await waitFor(() => !pickDirs().includes(fresh[0]), { timeout: 5000, what: 'earlier pick folder deletion' });
});

// Stale-pick tests (security-fix-1). "slowNative" delays the first native message with the given op.
const slowNative = (op, ms) =>
  h.sw.evaluate(
    ([op, ms]) => {
      const send = chrome.runtime.sendNativeMessage.bind(chrome.runtime);
      let slowed = false;
      chrome.runtime.sendNativeMessage = (host, msg, cb) => {
        if (msg.op !== op || slowed) return send(host, msg, cb);
        slowed = true;
        chrome.runtime.sendNativeMessage = send;
        setTimeout(() => send(host, msg, cb), ms);
      };
    },
    [op, ms],
  );
const tabIdOf = (base) =>
  h.sw.evaluate(async (pattern) => (await chrome.tabs.query({ url: pattern }))[0].id, `${base}/*`);
const pendingOf = (tabId) =>
  h.sw.evaluate(async (key) => (await chrome.storage.session.get(key))[key], `pending:${tabId}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const paneA = (frame) => frame.locator('#target').selectOption(`rex:${ids().A}`);

test('stale-a: a slow earlier pick does not overwrite the newer pick’s record', async () => {
  await page.reload();
  await slowNative('stage', 2500);
  const known = pickDirs();
  await startPicker(server.url);
  const at = await hoverCard(page);
  await page.mouse.click(at.x, at.y); // pick A: its stage takes 2.5 s
  const { frame } = await pickCard(page, server.url); // pick B; the re-injection cancels A
  await sleep(3500);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1, `expected only B's folder, got ${fresh}`);
  const rec = await pendingOf(await tabIdOf(server.url));
  assert.equal(rec?.pickId, fresh[0]);
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !pickDirs().includes(fresh[0]), { what: 'pick folder deletion' });
});

test('stale-b: a picker removed during its frame wait sends no pick', async () => {
  const p = await freshPage(otherServer.url);
  const known = pickDirs();
  await startPicker(otherServer.url);
  await hoverCard(p);
  const tabId = await tabIdOf(otherServer.url);
  await h.sw.evaluate(
    (tabId) =>
      chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          const raf = window.requestAnimationFrame.bind(window);
          window.requestAnimationFrame = (cb) => raf(() => setTimeout(cb, 1500));
        },
      }),
    tabId,
  );
  const caps = await h.sw.evaluate(() => globalThis.__p2cCaptures);
  const box = await p.locator('#card').boundingBox();
  await p.mouse.click(box.x + 10, box.y + 10);
  await h.sw.evaluate((tabId) => chrome.tabs.sendMessage(tabId, { type: 'close' }), tabId);
  await sleep(4000); // the picker's two frame waits take 1.5 s each
  assert.deepEqual(
    pickDirs().filter((n) => !known.includes(n)),
    [],
  );
  assert.equal(await h.sw.evaluate(() => globalThis.__p2cCaptures), caps);
  assert.equal(await pendingOf(tabId), undefined);
  await p.close();
});

test('stale-c: a picker removed during a slow capture leaves no pick behind', async () => {
  const p = await freshPage(otherServer.url);
  const known = pickDirs();
  await h.sw.evaluate(() => {
    const orig = chrome.tabs.captureVisibleTab.bind(chrome.tabs);
    globalThis.__origCapture = chrome.tabs.captureVisibleTab;
    chrome.tabs.captureVisibleTab = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return orig(...args);
    };
  });
  try {
    await startPicker(otherServer.url);
    const at = await hoverCard(p);
    await p.mouse.click(at.x, at.y);
    const tabId = await tabIdOf(otherServer.url);
    await h.sw.evaluate((tabId) => chrome.tabs.sendMessage(tabId, { type: 'close' }), tabId);
    await sleep(3000);
    assert.deepEqual(
      pickDirs().filter((n) => !known.includes(n)),
      [],
    );
    assert.equal(await pendingOf(tabId), undefined);
  } finally {
    await h.sw.evaluate(() => {
      chrome.tabs.captureVisibleTab = globalThis.__origCapture;
    });
  }
  await p.close();
});

test('esc-a: Esc while a send is out closes the prompt at once while the send finishes and keeps the pick', async () => {
  await page.reload();
  await slowNative('send', 1500);
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  await paneA(frame);
  const writes = writeCalls().length;
  await frame.locator('#prompt').fill('esc during send');
  await frame.locator('#prompt').press('Enter');
  await frame.waitForFunction(() => document.querySelector('#status').textContent === 'Sending…');
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !promptFrame(page), { timeout: 1000, what: 'iframe to close immediately' });
  await waitFor(() => writeCalls().length === writes + 1, { timeout: 5000, what: 'in-flight send to finish' });
  await sleep(300);
  assert.ok(pickDirs().includes(fresh[0]), 'the pick folder was discarded');
});

test('esc-b: Esc after a send closes the box at once and keeps the pick', async () => {
  await page.reload();
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  await paneA(frame);
  await frame.locator('#prompt').fill('esc after send');
  await frame.locator('#prompt').press('Enter');
  await waitFor(() => frame.evaluate(() => document.querySelector('#status').textContent === 'Sent to Plan tool'), {
    what: 'sent status',
  });
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !promptFrame(page), { timeout: 600, what: 'iframe to close' });
  await sleep(1500);
  assert.ok(pickDirs().includes(fresh[0]), 'the pick folder was discarded');
});

test('esc-c: the old picker’s cancel after a send keeps the sent pick', async () => {
  await page.reload();
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  await paneA(frame);
  await frame.locator('#prompt').fill('cancel after send');
  await frame.locator('#prompt').press('Enter');
  await waitFor(() => frame.evaluate(() => document.querySelector('#status').textContent === 'Sent to Plan tool'), {
    what: 'sent status',
  });
  await startPicker(server.url); // the old picker cancels itself, naming its (sent) pick
  await sleep(2000);
  assert.ok(pickDirs().includes(fresh[0]), 'the sent pick was discarded');
  await page.keyboard.press('Escape');
  await waitFor(() => page.evaluate(() => !document.querySelector('[data-p2c-rect]')), { what: 'overlay removal' });
});

test('close-a: a close that names another pick leaves the prompt open', async () => {
  await page.reload();
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  await frame.evaluate(() => chrome.runtime.sendMessage({ tabId, type: 'close', pickId: '20260101-000000-abcdef' }));
  await sleep(500);
  assert.ok(promptFrame(page), 'the prompt closed');
  assert.ok(await pendingOf(await tabIdOf(server.url)), 'the record is gone');
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !pickDirs().includes(fresh[0]), { what: 'pick folder deletion' });
});

// D1: a send that fails still started, so Esc closes the box and keeps the pick folder (a timeout may have delivered).
test('d1-keep: Esc after a failed send closes the prompt and keeps the pick folder', async () => {
  await page.reload();
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  await frame.locator('#target').selectOption(`rex:${ids().D}`);
  await frame.locator('#prompt').fill('please read this');
  await frame.locator('#send').click();
  await frame.waitForFunction((t) => document.querySelector('#status').textContent === t, FAILED_D);
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !promptFrame(page), { what: 'iframe to close' });
  await sleep(1500);
  assert.ok(pickDirs().includes(fresh[0]), 'the pick folder was discarded');
});

// Tab-lifecycle tests (security-fix-2).
async function pickOn(p) {
  const known = pickDirs();
  const { frame } = await pickCard(p, otherServer.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  return { frame, folder: fresh[0], tabId: await tabIdOf(otherServer.url) };
}
const goneFrom = (folder, tabId) =>
  waitFor(async () => !pickDirs().includes(folder) && (await pendingOf(tabId)) === undefined, {
    what: `${folder} and pending:${tabId} to go`,
  });

test('tab-a: closing the tab of an open prompt deletes its unsent pick', async () => {
  const p = await freshPage(otherServer.url);
  const { folder, tabId } = await pickOn(p);
  await p.close();
  await goneFrom(folder, tabId);
});

test('tab-b: navigating away deletes the unsent pick', async () => {
  const p = await freshPage(otherServer.url);
  const { folder, tabId } = await pickOn(p);
  await p.goto(`${otherServer.url}/page.html?next`);
  await goneFrom(folder, tabId);
  await p.close();
});

test('tab-c: navigating right after a send keeps the sent pick', async () => {
  const p = await freshPage(otherServer.url);
  const { frame, folder, tabId } = await pickOn(p);
  await paneA(frame);
  await frame.locator('#prompt').fill('send then leave');
  await frame.locator('#prompt').press('Enter');
  await waitFor(() => frame.evaluate(() => document.querySelector('#status').textContent === 'Sent to Plan tool'), {
    what: 'sent status',
  });
  await p.goto(`${otherServer.url}/page.html?next`);
  await sleep(1500);
  assert.ok(pickDirs().includes(folder), 'the sent pick was discarded');
  assert.equal(await pendingOf(tabId), undefined);
  await p.close();
});

test('tab-d: a pushState navigation keeps the pick and its prompt', async () => {
  const p = await freshPage(otherServer.url);
  const { frame, folder, tabId } = await pickOn(p);
  await p.evaluate(() => history.pushState({}, '', '/spa-step'));
  await sleep(1000);
  assert.ok(promptFrame(p), 'the prompt closed');
  assert.ok(await pendingOf(tabId), 'the record is gone');
  assert.ok(pickDirs().includes(folder));
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !pickDirs().includes(folder), { what: 'pick folder deletion' });
  await p.close();
});

test('tab-e: a worker start drops the saved pick of a tab that is gone', async () => {
  await page.reload();
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  const tabId = await tabIdOf(server.url);
  await h.sw.evaluate(async (tabId) => {
    const key = `pending:${tabId}`;
    const rec = (await chrome.storage.session.get(key))[key];
    await chrome.storage.session.set({ 'pending:987654321': rec });
    await chrome.storage.session.remove(key);
  }, tabId);
  await restartSw(() => frame.evaluate(() => chrome.runtime.sendMessage({ tabId, type: 'getPick' })));
  await waitFor(async () => !pickDirs().includes(fresh[0]) && (await pendingOf(987654321)) === undefined, {
    what: 'pick folder deletion',
  });
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !promptFrame(page), { what: 'iframe to close' });
});

test('tab-f: after a worker restart an open prompt keeps its pick and can send', async () => {
  await page.reload();
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  const tabId = await tabIdOf(server.url);
  await restartSw(() => frame.evaluate(() => chrome.runtime.sendMessage({ tabId, type: 'getPick' })));
  await sleep(500);
  assert.ok(await pendingOf(tabId), 'the record is gone');
  await paneA(frame);
  const writes = writeCalls().length;
  await frame.locator('#prompt').fill('after restart');
  await frame.locator('#prompt').press('Enter');
  await waitFor(() => frame.evaluate(() => document.querySelector('#status').textContent === 'Sent to Plan tool'), {
    what: 'sent status',
  });
  assert.equal(writeCalls().length, writes + 1);
});

test('tab-g: a new pick that lands while the alive check is out is not dropped', async () => {
  await page.reload();
  const { frame } = await pickCard(page, server.url);
  const tabId = await tabIdOf(server.url);
  const before = await pendingOf(tabId);
  assert.ok(before?.token);
  await h.sw.evaluate(() => {
    const orig = chrome.tabs.sendMessage.bind(chrome.tabs);
    chrome.tabs.sendMessage = async (id, msg, opts) => {
      if (msg?.type !== 'alive') return orig(id, msg, opts);
      await new Promise((r) => setTimeout(r, 800));
      chrome.tabs.sendMessage = orig;
      return { token: 'a-dead-picker' };
    };
  });
  const check = h.sw.evaluate((tabId) => checkTab(tabId), tabId);
  await sleep(200);
  await h.sw.evaluate(async (tabId) => {
    const key = `pending:${tabId}`;
    const rec = (await chrome.storage.session.get(key))[key];
    const next = { ...rec, token: 'newer-token' };
    await chrome.storage.session.set({ [key]: next });
    staging.set(tabId, Promise.resolve(next)); // what a real new pick sets
    stagingTokens.set(tabId, 'newer-token');
  }, tabId);
  await check;
  assert.equal((await pendingOf(tabId))?.token, 'newer-token');
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !promptFrame(page), { what: 'iframe to close' });
});

test('sw-prune: a worker start prunes history older than historyDays', async () => {
  const DAY = 86_400_000;
  await h.sw.evaluate(() => chrome.storage.local.set({ historyOn: true, historyDays: 5 }));
  await sleep(300);
  await h.sw.evaluate(
    async (t) => {
      const db = await P2C.openDb();
      await P2C.addSend(db, { t, pickId: 'sw-prune', prompt: 'old', target: {}, status: 'sent' });
      db.close();
    },
    Date.now() - 10 * DAY,
  );
  const count = () =>
    h.sw.evaluate(async () => {
      const db = await P2C.openDb();
      const n = (await P2C.listSends(db)).filter((s) => s.pickId === 'sw-prune').length;
      db.close();
      return n;
    });
  assert.equal(await count(), 1);
  let opts;
  await restartSw(async () => {
    opts = await h.context.newPage();
    await opts.goto(`chrome-extension://${h.extensionId}/options.html`);
  });
  await waitFor(async () => (await count()) === 0, { what: 'the old send pruned' });
  await opts.close();
  await h.sw.evaluate(() => chrome.storage.local.set({ historyDays: 30 }));
});

const NOT_ALLOWED = 'This message is not allowed from here';

test("guard-b: a prompt.html framed by another tab cannot read or cancel this tab's pick", async () => {
  await page.reload();
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  const tabId = await tabIdOf(server.url);
  const pb = await h.context.newPage();
  await pb.goto(`${otherServer.url}/page.html`);
  await pb.evaluate(
    (src) =>
      new Promise((resolve) => {
        const f = document.createElement('iframe');
        f.id = 'evil';
        f.src = src;
        f.addEventListener('load', resolve);
        document.body.append(f);
      }),
    `chrome-extension://${h.extensionId}/prompt.html?tab=${tabId}`,
  );
  const evil = await waitFor(() => pb.frames().find((f) => f.url().includes('/prompt.html')), {
    what: 'the framed prompt',
  });
  const viaEvil = (msg) => evil.evaluate((m) => chrome.runtime.sendMessage(m), msg);
  assert.deepEqual(await viaEvil({ type: 'getPick', tabId }), { ok: false, error: NOT_ALLOWED });
  assert.deepEqual(await viaEvil({ type: 'cancel', tabId, pickId: fresh[0] }), { ok: false, error: NOT_ALLOWED });
  await waitFor(
    () => evil.evaluate((want) => document.querySelector('#status')?.textContent === want, `Failed: ${NOT_ALLOWED}`),
    { what: 'the framed prompt status' },
  );
  await sleep(300);
  assert.ok(pickDirs().includes(fresh[0]), 'the pick folder was removed');
  await pb.close();
  await page.bringToFront();
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !pickDirs().includes(fresh[0]), { what: 'pick folder deletion' });
});

// The prompt frame holds a per-pick secret in its URL fragment. A page can add a second prompt.html?tab=<id> to the
// same tab, but without the secret that copy cannot read, send or cancel the pick.
const addPromptFrame = async (p, tabId, tag, hash) => {
  await p.evaluate(
    (src) =>
      new Promise((resolve) => {
        const f = document.createElement('iframe');
        f.src = src;
        f.addEventListener('load', resolve);
        document.body.append(f);
      }),
    `chrome-extension://${h.extensionId}/prompt.html?tab=${tabId}&v=${tag}${hash}`,
  );
  return waitFor(() => p.frames().find((f) => f.url().includes(`&v=${tag}`)), {
    what: `the page's prompt copy ${tag}`,
  });
};

test('nonce-a: a prompt.html the page adds to the same tab is refused without the pick secret', async () => {
  await page.reload();
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  const tabId = await tabIdOf(server.url);
  const target = { kind: 'rex', blockId: ids().A };
  const written = writeCalls().length;
  for (const [tag, hash] of [
    ['none', ''],
    ['wrong', `#n=${'0'.repeat(32)}`],
    ['short', '#n=0'],
  ]) {
    const copy = await addPromptFrame(page, tabId, tag, hash);
    const via = (msg) => copy.evaluate((m) => chrome.runtime.sendMessage(m), msg);
    assert.deepEqual(await via({ type: 'getPick', tabId }), { ok: false, error: NOT_ALLOWED }, tag);
    assert.deepEqual(
      await via({ type: 'send', tabId, pickId: fresh[0], prompt: 'stolen', target }),
      { ok: false, error: NOT_ALLOWED },
      tag,
    );
    assert.deepEqual(await via({ type: 'cancel', tabId, pickId: fresh[0] }), { ok: false, error: NOT_ALLOWED }, tag);
    assert.deepEqual(await via({ type: 'close', tabId }), { ok: false, error: NOT_ALLOWED }, tag);
  }
  await sleep(300);
  assert.ok(pickDirs().includes(fresh[0]), 'the pick folder was removed');
  assert.equal(writeCalls().length, written, 'a copy sent');
  await frame.locator('#prompt').fill('from the real prompt');
  await frame.locator('#prompt').press('Enter');
  await frame.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Sent to'));
  assert.ok(writeCalls().some((c) => c.stdin.includes('from the real prompt')));
});

// During the capture the pick is not in staging yet: a page-framed copy must still be held to the pick secret.
test('nonce-d: a page-framed prompt cannot close or cancel a pick while its screenshot is taken', async () => {
  await page.reload();
  await h.sw.evaluate(() => {
    const orig = chrome.tabs.captureVisibleTab.bind(chrome.tabs);
    globalThis.__p2cHeld = false;
    chrome.tabs.captureVisibleTab = async (...args) => {
      chrome.tabs.captureVisibleTab = orig;
      globalThis.__p2cHeld = true;
      await new Promise((r) => {
        globalThis.__p2cRelease = r;
      });
      return orig(...args);
    };
  });
  const known = pickDirs();
  await startPicker(server.url);
  const at = await hoverCard(page);
  await page.mouse.click(at.x, at.y);
  await waitFor(() => h.sw.evaluate(() => globalThis.__p2cHeld), { what: 'the held capture' });
  const tabId = await tabIdOf(server.url);
  const copy = await addPromptFrame(page, tabId, 'during', '');
  const via = (msg) => copy.evaluate((m) => chrome.runtime.sendMessage(m), msg);
  assert.deepEqual(await via({ type: 'close', tabId }), { ok: false, error: NOT_ALLOWED });
  assert.deepEqual(await via({ type: 'cancel', tabId }), { ok: false, error: NOT_ALLOWED });
  await h.sw.evaluate(() => globalThis.__p2cRelease());
  const frame = await waitFor(
    () => page.frames().find((f) => f.url().includes('/prompt.html') && !f.url().includes('&v=')),
    {
      what: 'the real prompt iframe',
    },
  );
  await frame.waitForFunction(() => !document.querySelector('#send').disabled);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  assert.equal((await frame.evaluate(() => chrome.runtime.sendMessage({ tabId, type: 'getPick' }))).ok, true);
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !pickDirs().includes(fresh[0]), { what: 'pick folder deletion' });
});

// SR6 (Ext-B1): a webpage embedding chrome-extension://<id>/prompt.html with no pick (or wrong nonce) must not
// be able to invoke the native bridge via `targets`, and its interactive buttons stay disabled.
test('sr6-targets: a page-framed prompt.html without a pick nonce cannot call targets or run the bridge', async () => {
  await page.reload();
  const tabId = await tabIdOf(server.url);
  await h.sw.evaluate(() => {
    const orig = chrome.runtime.sendNativeMessage.bind(chrome.runtime);
    globalThis.__sr6OrigNative = chrome.runtime.sendNativeMessage;
    globalThis.__sr6NativeCalls = [];
    chrome.runtime.sendNativeMessage = (host, msg, cb) => {
      globalThis.__sr6NativeCalls.push(msg?.op);
      return orig(host, msg, cb);
    };
  });
  try {
    const rogue = await addPromptFrame(page, tabId, 'rogue', '');
    await rogue.waitForFunction(() => document.querySelector('#status').textContent.includes('Failed:'));
    const reply = await rogue.evaluate((id) => chrome.runtime.sendMessage({ type: 'targets', tabId: id }), tabId);
    assert.deepEqual(reply, { ok: false, error: NOT_ALLOWED });
    const nativeCalls = await h.sw.evaluate(() => globalThis.__sr6NativeCalls);
    assert.deepEqual(nativeCalls, []);
    const disabled = await rogue.evaluate(() => ({
      history: document.querySelector('#history').disabled,
      submit: document.querySelector('#submit').disabled,
      attach: document.querySelector('#attach').disabled,
      send: document.querySelector('#send').disabled,
    }));
    assert.deepEqual(disabled, { history: true, submit: true, attach: true, send: true });
  } finally {
    await h.sw.evaluate(() => {
      if (globalThis.__sr6OrigNative) chrome.runtime.sendNativeMessage = globalThis.__sr6OrigNative;
      delete globalThis.__sr6OrigNative;
      delete globalThis.__sr6NativeCalls;
    });
  }
});

test('nonce-b: after a worker restart the real prompt still sends', async () => {
  await page.reload();
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  const tabId = await tabIdOf(server.url);
  assert.match((await pendingOf(tabId)).nonce, /^[0-9a-f]{32}$/);
  await restartSw(() => frame.evaluate(() => chrome.runtime.sendMessage({ tabId, type: 'getPick' })));
  const reply = await frame.evaluate(() => chrome.runtime.sendMessage({ tabId, type: 'getPick' }));
  assert.equal(reply.ok, true);
  assert.equal('nonce' in reply.pick, false, 'the pick secret is in the prompt reply');
  assert.ok(!JSON.stringify(reply).includes((await pendingOf(tabId)).nonce), 'the pick secret is in the prompt reply');
  const before = writeCalls().length;
  await frame.locator('#prompt').fill('after the restart');
  await frame.locator('#prompt').press('Enter');
  await frame.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Sent to'));
  assert.ok(writeCalls().length > before);
  assert.ok(writeCalls().some((c) => c.stdin.includes('after the restart')));
});

test('nonce-c: the page cannot see the pick secret', async () => {
  await page.reload();
  const known = pickDirs();
  const { frame } = await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  const tabId = await tabIdOf(server.url);
  const nonce = (await pendingOf(tabId)).nonce;
  assert.match(nonce, /^[0-9a-f]{32}$/);
  const seen = await page.evaluate(() => {
    const names = performance.getEntries().map((e) => e.name);
    let reach = 'blocked';
    try {
      reach = String(window.frames[0].location.href);
    } catch {}
    return { names, iframes: document.querySelectorAll('iframe').length, reach, frames: window.frames.length };
  });
  for (const n of seen.names) assert.ok(!n.includes('#n=') && !n.includes(nonce), n);
  assert.equal(seen.iframes, 0, 'the iframe is reachable from the page');
  assert.ok(promptFrame(page), 'the prompt frame does not exist');
  assert.equal(seen.frames, 0, 'the prompt frame is among the frames the page can index');
  assert.equal(seen.reach, 'blocked', 'the frame location is readable');
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !pickDirs().includes(fresh[0]), { what: 'pick folder deletion' });
});

test("guard-c: the picker's content-script world cannot send prompt messages", async () => {
  await page.reload();
  const known = pickDirs();
  await pickCard(page, server.url);
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  const tabId = await tabIdOf(server.url);
  const viaScript = (msg) =>
    h.sw.evaluate(
      async ({ tabId, msg }) => {
        const [r] = await chrome.scripting.executeScript({
          target: { tabId },
          world: 'ISOLATED',
          func: (m) => chrome.runtime.sendMessage(m),
          args: [msg],
        });
        return r.result;
      },
      { tabId, msg },
    );
  const base = {
    tabId,
    pickId: fresh[0],
    prompt: 'x',
    target: { kind: 'desktop' },
    submit: false,
    name: 'a.txt',
    base64: '',
    file: '1-a.txt',
    dx: 1,
    dy: 1,
  };
  for (const type of ['getPick', 'send', 'attach', 'detach', 'nudge', 'close', 'ping']) {
    assert.deepEqual(await viaScript({ ...base, type }), { ok: false, error: NOT_ALLOWED }, type);
  }
  await viaScript({ type: 'cancel', tabId, pickId: fresh[0], token: 'not-the-token' });
  await sleep(500);
  assert.ok(pickDirs().includes(fresh[0]), 'the pick folder was removed');
  assert.ok(promptFrame(page), 'the prompt was closed');
  await promptFrame(page).locator('#prompt').press('Escape');
  await waitFor(() => !pickDirs().includes(fresh[0]), { what: 'pick folder deletion' });
});

test('trust-a: a click or Enter dispatched by the page does not pick', async () => {
  const p = await freshPage(otherServer.url);
  await startPicker(otherServer.url);
  const at = await hoverCard(p);
  const caps = () => h.sw.evaluate(() => globalThis.__p2cCaptures);
  const c0 = await caps();
  const known = pickDirs();
  await p.evaluate(({ x, y }) => {
    document
      .querySelector('#card')
      .dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, clientX: x, clientY: y }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  }, at);
  await sleep(1000);
  assert.equal(promptFrame(p), undefined);
  assert.deepEqual(
    pickDirs().filter((n) => !known.includes(n)),
    [],
  );
  assert.equal(await caps(), c0);
  await p.keyboard.press('Escape');
  await waitFor(() => p.evaluate(() => !document.querySelector('[data-p2c-rect]')), { what: 'overlay removal' });
});

test('trust-b: a pick or probe from a tab that is not in front is refused', async () => {
  const pb = await h.context.newPage();
  await pb.goto(`${otherServer.url}/page.html`);
  await page.bringToFront();
  const caps = () => h.sw.evaluate(() => globalThis.__p2cCaptures);
  const c0 = await caps();
  const viaScript = (msg) =>
    h.sw.evaluate(
      async ({ pattern, msg }) => {
        const [tab] = await chrome.tabs.query({ url: pattern });
        const [r] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: 'ISOLATED',
          func: (m) => chrome.runtime.sendMessage(m),
          args: [msg],
        });
        return r.result;
      },
      { pattern: `${otherServer.url}/*`, msg },
    );
  const fields = { token: 't', rect: { x: 0, y: 0, width: 10, height: 10 }, viewport: { width: 100, height: 100 } };
  const NOT_ACTIVE = 'Bring this tab to the front, then pick again.';
  assert.deepEqual(await viaScript({ type: 'probe', ...fields, point: { x: 1, y: 1 } }), {
    ok: false,
    error: NOT_ACTIVE,
  });
  assert.deepEqual(
    await viaScript({ type: 'picked', ...fields, url: `${otherServer.url}/page.html`, selector: 'body', tag: 'body' }),
    { type: 'error', error: NOT_ACTIVE },
  );
  assert.equal(await caps(), c0);
  await pb.close();
});

test('e: the prompt iframe loads on a page with CSP frame-src none', async () => {
  const csp = await h.context.newPage();
  await csp.goto(`${cspServer.url}/page.html`);
  await csp.bringToFront();
  const { frame } = await pickCard(csp, cspServer.url);
  assert.ok(await frame.evaluate(() => document.activeElement?.id === 'prompt'));
  await csp.close();
});

// Picks `selector` on p, sends the prompt to the preselected pane and returns the text typed and the pick folder.
async function pickAndSend(p, base, selector) {
  const known = pickDirs();
  await startPicker(base);
  const box = await p.locator(selector).boundingBox();
  const at = { x: box.x + 5, y: box.y + 5 };
  await p.mouse.move(at.x, at.y);
  await waitFor(() => p.evaluate(() => document.querySelector('[data-p2c-rect]')?.dataset.p2cRect), {
    what: 'overlay rect',
  });
  const t0 = Date.now();
  await p.mouse.click(at.x, at.y);
  const frame = await waitFor(() => promptFrame(p), { what: 'prompt iframe' });
  const prompt = Date.now() - t0;
  await frame.waitForFunction(
    () => document.querySelectorAll('#target option').length > 0 && !document.querySelector('#send').disabled,
  );
  const before = writeCalls().length;
  await frame.locator('#prompt').fill('look at this');
  await frame.locator('#prompt').press('Enter');
  await waitFor(() => writeCalls().length > before, { what: 'write call' });
  const data = JSON.parse(writeCalls().at(-1).stdin).data;
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  await waitFor(() => !promptFrame(p), { timeout: 3000, what: 'iframe to close' });
  return { data, dir: join(picks, fresh[0]), prompt };
}

test('g: an image pick saves original.png, trimmed html and styles', async () => {
  await page.close(); // startPicker picks the first tab that matches the server URL
  const p = await h.context.newPage();
  await p.goto(`${server.url}/page.html`);
  await p.bringToFront();
  const { data, dir } = await pickAndSend(p, server.url, '#hero-img');
  const fixture = readFileSync(new URL('../fixtures/hero.png', import.meta.url));
  assert.deepEqual(readFileSync(join(dir, 'original.png')), fixture);
  assert.match(data, new RegExp(`^original image: ${dir}/original.png$`, 'm'));
  assert.match(data, new RegExp(`^styles and text: ${dir}/context.json$`, 'm'));
  assert.ok(
    readFileSync(join(dir, 'element.html'), 'utf8').startsWith('<!-- pick-and-pass: untrusted content captured from '),
  );
  const ctx = JSON.parse(readFileSync(join(dir, 'context.json'), 'utf8'));
  assert.ok(ctx.styles.color);
  assert.equal(ctx.files.original, 'original.png');
  assert.equal(ctx.image.mime, 'image/png');
  assert.equal(ctx.image.bytes, fixture.length);
  await p.close();
});

test('h: a cross-origin image is reported, not saved, and has no message line', async () => {
  const p = await h.context.newPage();
  await p.goto(`${server.url}/page.html`);
  await p.evaluate((src) => {
    const img = document.createElement('img');
    img.id = 'xo-img';
    img.src = src;
    img.width = 64;
    img.height = 48;
    img.style.cssText = 'position:absolute;left:300px;top:320px';
    document.body.append(img);
    return img.decode();
  }, `${otherServer.url}/hero.png`);
  await p.bringToFront();
  const { data, dir } = await pickAndSend(p, server.url, '#xo-img');
  assert.ok(!data.includes('original image:'));
  assert.ok(!existsSync(join(dir, 'original.png')));
  const ctx = JSON.parse(readFileSync(join(dir, 'context.json'), 'utf8'));
  assert.ok(ctx.image.error, JSON.stringify(ctx.image));
  assert.equal(ctx.files.original, undefined);
  await p.close();
});

test('i: a slow image does not delay the prompt, and is still saved', async () => {
  const p = await h.context.newPage();
  await p.goto(`${slowServer.url}/page.html`);
  await p.evaluate(() => {
    const img = document.createElement('img');
    img.id = 'slow-img';
    img.src = 'slow.png'; // the server answers after 2.5 s
    img.width = 64;
    img.height = 48;
    img.style.cssText = 'position:absolute;left:300px;top:320px';
    document.body.append(img);
  });
  await p.bringToFront();
  const { dir, prompt } = await pickAndSend(p, slowServer.url, '#slow-img');
  timings.slowPrompt = prompt;
  assert.ok(prompt < 1000, `the prompt took ${prompt} ms`);
  const fixture = readFileSync(new URL('../fixtures/hero.png', import.meta.url));
  assert.deepEqual(readFileSync(join(dir, 'original.png')), fixture);
  await p.close();
});

const overlayRect = (p) => p.evaluate(() => document.querySelector('[data-p2c-rect]')?.dataset.p2cRect);
const roundedRect = (p, selector) =>
  p.evaluate((sel) => {
    const r = document.querySelector(sel).getBoundingClientRect();
    return [r.left, r.top, r.width, r.height].map(Math.round).join(',');
  }, selector);
const waitRect = (p, want) =>
  waitFor(async () => (await overlayRect(p)) === want, { what: `overlay rect ${want}` }).catch(async (e) => {
    throw new Error(`${e.message} (got ${await overlayRect(p)})`);
  });

let lastFresh;
// startPicker takes the first tab on the server's URL, so a failed test must not leave its page behind.
async function freshPage(base = server.url) {
  await lastFresh?.close().catch(() => {});
  const p = await h.context.newPage();
  lastFresh = p;
  await p.goto(`${base}/page.html`);
  await p.bringToFront();
  return p;
}

// Holds Shift, drags from `from` to `to` (css px) and releases both; the click that follows is the browser's own.
async function shiftDrag(p, from, to) {
  await p.keyboard.down('Shift');
  await p.mouse.move(from.x, from.y);
  await p.mouse.down();
  await p.mouse.move(to.x, to.y, { steps: 5 });
  await p.mouse.up();
  await p.keyboard.up('Shift');
}

test('j: ArrowUp moves the outline to the parent, ArrowDown back; the page sees no key', async () => {
  const p = await freshPage();
  await startPicker(server.url);
  const card = await hoverCard(p);
  await waitRect(p, await roundedRect(p, '#card'));
  const cardRect = await overlayRect(p);
  const bodyRect = await p.evaluate(() => {
    const r = document.body.getBoundingClientRect();
    return [r.left, r.top, r.width, r.height].map(Math.round).join(',');
  });
  assert.notEqual(cardRect, bodyRect);
  await p.keyboard.press('ArrowUp');
  await waitRect(p, bodyRect);
  await p.keyboard.press('ArrowDown');
  await waitRect(p, cardRect);
  await p.keyboard.press('ArrowDown'); // no children, empty stack: stays
  await p.keyboard.press('ArrowUp');
  await p.keyboard.press('ArrowUp');
  await p.keyboard.press('ArrowDown');
  await p.keyboard.press('ArrowDown');
  await waitRect(p, cardRect);
  assert.deepEqual(await p.evaluate(() => window.keys), [], 'the page must not see the arrow keys');
  // The same walk with the pointer: jitter inside the card keeps the walk, another element ends it.
  await p.keyboard.press('ArrowUp');
  await waitRect(p, bodyRect);
  await p.mouse.move(card.x + 2, card.y + 2);
  await p.mouse.move(card.x + 4, card.y + 3);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(await overlayRect(p), bodyRect, 'moving inside the same element must not end the walk');
  await p.mouse.move(110, 340); // #hero-img
  await waitRect(p, await roundedRect(p, '#hero-img'));
  await p.keyboard.press('Escape');
  await waitFor(() => p.evaluate(() => !document.querySelector('[data-p2c-rect]')), { what: 'overlay removal' });
  await p.close();
});

test('k: ArrowUp from inside an open shadow root reaches the host; a click there sends the >>> selector', async () => {
  const p = await freshPage();
  await startPicker(server.url);
  const box = await p.locator('button.inner').boundingBox();
  await p.mouse.move(box.x + 5, box.y + 5);
  const inner = await p.evaluate(() => {
    const r = document.querySelector('#widget').shadowRoot.querySelector('button').getBoundingClientRect();
    return [r.left, r.top, r.width, r.height].map(Math.round).join(',');
  });
  await waitRect(p, inner);
  await p.keyboard.press('ArrowUp');
  await waitRect(p, await roundedRect(p, '#widget'));
  await p.keyboard.press('ArrowDown');
  await waitRect(p, inner);
  await p.keyboard.press('Escape');
  await waitFor(() => p.evaluate(() => !document.querySelector('[data-p2c-rect]')), { what: 'overlay removal' });

  await p.addScriptTag({ path: new URL('../../extension/lib/selector.js', import.meta.url).pathname });
  const { data } = await pickAndSend(p, server.url, 'button.inner');
  const sent = /^selector: (.+)$/m.exec(data)[1];
  const round = await p.evaluate((sel) => {
    const button = document.querySelector('#widget').shadowRoot.querySelector('button');
    return { expected: P2C.cssSelector(button), back: P2C.resolveSelector(sel) === button };
  }, sent);
  assert.equal(sent, round.expected);
  assert.ok(round.back);
  assert.match(sent, /^#widget >>> button\.inner$/);
  await p.close();
});

test('l: Shift+drag 300x150 over a canvas picks the region', async () => {
  const p = await freshPage();
  const known = pickDirs();
  await startPicker(server.url);
  const box = await p.locator('#chart').boundingBox();
  await p.keyboard.down('Shift');
  await p.mouse.move(box.x, box.y);
  await p.mouse.down();
  await p.mouse.move(box.x + 300, box.y + 150, { steps: 5 });
  await waitRect(p, `${Math.round(box.x)},${Math.round(box.y)},300,150`);
  await p.mouse.up();
  await p.keyboard.up('Shift');
  const frame = await waitFor(() => promptFrame(p), { what: 'prompt iframe' });
  await frame.waitForFunction(
    () => document.querySelectorAll('#target option').length > 0 && !document.querySelector('#send').disabled,
  );
  const before = writeCalls().length;
  await frame.locator('#prompt').fill('region please');
  await frame.locator('#prompt').press('Enter');
  await waitFor(() => writeCalls().length > before, { what: 'write call' });
  const data = JSON.parse(writeCalls().at(-1).stdin).data;
  assert.match(data, new RegExp(`^region: 300x150 css px at ${Math.round(box.x)},${Math.round(box.y)}$`, 'm'));
  assert.match(data, /^selector: .*#chart \(element under the region's centre\)$/m);
  assert.ok(!data.includes('size:'));
  const shot = /^screenshot: (.+)$/m.exec(data)[1];
  const png = readFileSync(shot);
  const [w, hgt] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  assert.ok(Math.abs(w - 600) <= 2 && Math.abs(hgt - 300) <= 2, `${w}x${hgt}`);
  const dir = join(picks, pickDirs().find((n) => !known.includes(n)) ?? 'none');
  const ctx = JSON.parse(readFileSync(join(dir, 'context.json'), 'utf8'));
  assert.equal(ctx.region, true);
  assert.equal(ctx.tag, 'canvas');
  assert.equal(await p.evaluate(() => window.clicked), undefined);
  await waitFor(() => !promptFrame(p), { timeout: 3000, what: 'iframe to close' });
  await p.close();
});

test('u: a plain drag 300x150 over a canvas picks the region', async () => {
  const p = await freshPage();
  const known = pickDirs();
  await startPicker(server.url);
  const box = await p.locator('#chart').boundingBox();
  await p.mouse.move(box.x, box.y);
  await p.mouse.down();
  await p.mouse.move(box.x + 300, box.y + 150, { steps: 5 });
  await waitRect(p, `${Math.round(box.x)},${Math.round(box.y)},300,150`);
  await p.mouse.up();
  const frame = await waitFor(() => promptFrame(p), { what: 'prompt iframe' });
  await frame.waitForFunction(
    () => document.querySelectorAll('#target option').length > 0 && !document.querySelector('#send').disabled,
  );
  const before = writeCalls().length;
  await frame.locator('#prompt').fill('plain drag');
  await frame.locator('#prompt').press('Enter');
  await waitFor(() => writeCalls().length > before, { what: 'write call' });
  const data = JSON.parse(writeCalls().at(-1).stdin).data;
  assert.match(data, new RegExp(`^region: 300x150 css px at ${Math.round(box.x)},${Math.round(box.y)}$`, 'm'));
  const dir = join(picks, pickDirs().find((n) => !known.includes(n)) ?? 'none');
  const ctx = JSON.parse(readFileSync(join(dir, 'context.json'), 'utf8'));
  assert.equal(ctx.region, true);
  assert.equal(ctx.tag, 'canvas');
  assert.equal(await p.evaluate(() => window.clicked), undefined);
  await waitFor(() => !promptFrame(p), { timeout: 3000, what: 'iframe to close' });
  await p.close();
});

test('v: hovering a canvas shows the drag hint; a small element does not', async () => {
  const p = await freshPage();
  await startPicker(server.url);
  const label = () => p.evaluate(() => document.querySelector('[data-p2c-rect]')?.dataset.p2cLabel);
  const chart = await p.locator('#chart').boundingBox();
  await p.mouse.move(chart.x + 10, chart.y + 10);
  await waitFor(async () => (await label())?.startsWith('canvas'), { what: 'canvas label' });
  assert.ok((await label()).endsWith('· click an object, or drag a region'), await label());
  const at = await hoverCard(p);
  await p.mouse.move(at.x + 1, at.y + 1);
  await waitFor(async () => (await label())?.startsWith('div'), { what: 'card label' });
  assert.ok(!(await label()).includes('drag to pick'), await label());
  await p.close();
});

test('w: a plain drag under 8x8 keeps the hovered element outlined and is a click', async () => {
  const p = await freshPage();
  await startPicker(server.url);
  const at = await hoverCard(p);
  const rect = await roundedRect(p, '#card');
  await waitRect(p, rect);
  await p.mouse.down();
  await p.mouse.move(at.x + 3, at.y + 3, { steps: 3 });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(await overlayRect(p), rect);
  await p.mouse.up();
  const frame = await waitFor(() => promptFrame(p), { what: 'prompt iframe' });
  await frame.waitForFunction(
    () => document.querySelectorAll('#target option').length > 0 && !document.querySelector('#send').disabled,
  );
  const before = writeCalls().length;
  await frame.locator('#prompt').fill('tiny plain drag');
  await frame.locator('#prompt').press('Enter');
  await waitFor(() => writeCalls().length > before, { what: 'write call' });
  const data = JSON.parse(writeCalls().at(-1).stdin).data;
  assert.match(data, /^size: 300x150 css px$/m);
  assert.ok(!data.includes('region:'));
  await waitFor(() => !promptFrame(p), { timeout: 3000, what: 'iframe to close' });
  await p.close();
});

test('m: a Shift+drag under 8x8 css px is a click on the hovered element', async () => {
  const p = await freshPage();
  await startPicker(server.url);
  const at = await hoverCard(p);
  await shiftDrag(p, at, { x: at.x + 5, y: at.y + 5 });
  const frame = await waitFor(() => promptFrame(p), { what: 'prompt iframe' });
  await frame.waitForFunction(
    () => document.querySelectorAll('#target option').length > 0 && !document.querySelector('#send').disabled,
  );
  const before = writeCalls().length;
  await frame.locator('#prompt').fill('tiny drag');
  await frame.locator('#prompt').press('Enter');
  await waitFor(() => writeCalls().length > before, { what: 'write call' });
  const data = JSON.parse(writeCalls().at(-1).stdin).data;
  assert.match(data, /^size: 300x150 css px$/m);
  assert.ok(!data.includes('region:'));
  await waitFor(() => !promptFrame(p), { timeout: 3000, what: 'iframe to close' });
  await p.close();
});

test('n: a cross-origin iframe is outlined as one element', async () => {
  const p = await freshPage();
  await p.evaluate(async (src) => {
    const f = document.createElement('iframe');
    f.id = 'xo-frame';
    f.src = src;
    f.style.cssText = 'position:absolute;left:500px;top:300px;width:300px;height:150px;border:0';
    document.body.append(f);
    await new Promise((r) => f.addEventListener('load', r));
  }, `${otherServer.url}/page.html`);
  await startPicker(server.url);
  await p.mouse.move(600, 340);
  await waitRect(p, '500,300,300,150');
  await p.mouse.move(520, 320); // the frame's own #card is not reachable: still one element
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(await overlayRect(p), '500,300,300,150');
  await p.keyboard.press('Escape');
  await waitFor(() => p.evaluate(() => !document.querySelector('[data-p2c-rect]')), { what: 'overlay removal' });
  await p.close();
});

test('r: an iframe inside an open shadow root is outlined as one element', async () => {
  const p = await freshPage();
  await startPicker(server.url);
  await p.mouse.move(600, 230); // inside #shadow-frame (500,180,200,100); its document would swallow the event
  await waitRect(p, '500,180,200,100');
  await p.mouse.move(510, 190);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(await overlayRect(p), '500,180,200,100');
  await p.keyboard.press('Escape');
  await waitFor(() => p.evaluate(() => !document.querySelector('[data-p2c-rect]')), { what: 'overlay removal' });
  await p.close();
});

// A pointer event dispatched on the element at (x, y): the page-side view of a drag whose mouseup is never seen
// (a real mouse.up would also produce a click).
const fire = (p, type, x, y, init = {}) =>
  p.evaluate(
    ({ type, x, y, init }) =>
      document
        .elementFromPoint(x, y)
        .dispatchEvent(
          new PointerEvent(type, { clientX: x, clientY: y, bubbles: true, composed: true, button: 0, ...init }),
        ),
    { type, x, y, init },
  );

async function startLostDrag(p, at) {
  await fire(p, 'pointerdown', at.x + 20, at.y + 20, { shiftKey: true, buttons: 1 });
  await fire(p, 'pointermove', at.x + 120, at.y + 90, { shiftKey: true, buttons: 1 });
  await waitRect(p, `${Math.round(at.x + 20)},${Math.round(at.y + 20)},100,70`);
}

test('s: a pointermove with no button down ends a Shift+drag; the next click picks the element', async () => {
  const p = await freshPage();
  await startPicker(server.url);
  const at = await hoverCard(p);
  await startLostDrag(p, at);
  await fire(p, 'pointermove', at.x, at.y, { buttons: 0 });
  await waitRect(p, await roundedRect(p, '#card'));
  await p.mouse.click(at.x, at.y);
  const frame = await waitFor(() => promptFrame(p), { what: 'prompt iframe' });
  await frame.waitForFunction(
    () => document.querySelectorAll('#target option').length > 0 && !document.querySelector('#send').disabled,
  );
  const before = writeCalls().length;
  await frame.locator('#prompt').fill('after lost mouseup');
  await frame.locator('#prompt').press('Enter');
  await waitFor(() => writeCalls().length > before, { what: 'write call' });
  const data = JSON.parse(writeCalls().at(-1).stdin).data;
  assert.match(data, /^size: 300x150 css px$/m);
  assert.ok(!data.includes('region:'));
  await waitFor(() => !promptFrame(p), { timeout: 3000, what: 'iframe to close' });
  await p.close();
});

test('t: pointercancel and window blur end a Shift+drag too', async () => {
  const p = await freshPage();
  await startPicker(server.url);
  const at = await hoverCard(p);
  for (const end of ['pointercancel', 'blur']) {
    await startLostDrag(p, at);
    await p.evaluate((type) => window.dispatchEvent(new Event(type)), end);
    // a button still reads as down: only the end event can have dropped the drag
    await fire(p, 'pointermove', at.x, at.y, { buttons: 1 });
    await waitRect(p, await roundedRect(p, '#card'));
  }
  await p.keyboard.press('Escape');
  await waitFor(() => p.evaluate(() => !document.querySelector('[data-p2c-rect]')), { what: 'overlay removal' });
  await p.close();
});

test('o: Esc before the slow image arrives cancels at once and deletes the pick', async () => {
  const p = await freshPage(slowServer.url);
  await p.evaluate(() => {
    const img = document.createElement('img');
    img.id = 'slow-img2';
    img.src = 'slow2.png'; // the server answers after 2.5 s
    img.width = 64;
    img.height = 48;
    img.style.cssText = 'position:absolute;left:300px;top:320px';
    document.body.append(img);
  });
  const known = pickDirs();
  await startPicker(slowServer.url);
  const box = await p.locator('#slow-img2').boundingBox();
  await p.mouse.move(box.x + 5, box.y + 5);
  await waitFor(() => overlayRect(p), { what: 'overlay rect' });
  await p.mouse.click(box.x + 5, box.y + 5);
  const frame = await waitFor(() => promptFrame(p), { what: 'prompt iframe' });
  await frame.waitForFunction(() => document.activeElement?.id === 'prompt');
  const t0 = Date.now();
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !promptFrame(p), { timeout: 2500, what: 'iframe to close' });
  const closed = Date.now() - t0;
  assert.ok(closed < 1500, `the cancel took ${closed} ms; the image needs 2.5 s`);
  assert.deepEqual(
    pickDirs().filter((n) => !known.includes(n)),
    [],
    'the pick folder must be discarded',
  );
  await new Promise((r) => setTimeout(r, 2500)); // the image arrives late and changes nothing
  assert.deepEqual(
    pickDirs().filter((n) => !known.includes(n)),
    [],
  );

  await p.close();
});

const nsCalls = () => fake.calls().filter((c) => c.argv[0] === 'window' && c.argv[1] === 'new');

async function openPrompt() {
  const p = await h.context.newPage();
  await p.goto(`${server.url}/page.html`);
  await p.bringToFront();
  const { frame } = await pickCard(p, server.url);
  return { p, frame };
}

test('p: "another folder" takes a typed ~ path and starts Claude there with the prompt as argv', async () => {
  const name = `p2c-e2e-${process.pid}`;
  const dir = join(homedir(), '.cache', name);
  mkdirSync(dir, { recursive: true });
  try {
    const { p, frame } = await openPrompt();
    await frame.locator('#target').selectOption('new-session');
    await frame.locator('#folder-select').selectOption('__other__');
    assert.equal(await frame.locator('#folder').isVisible(), true);
    assert.equal(await frame.locator('#submit').isVisible(), false, 'Press Enter has no meaning for a new session');
    await frame.locator('#prompt').fill('build this $HOME `x`');
    await frame.locator('#send').click();
    await frame.waitForFunction(() => document.querySelector('#status').textContent === 'Enter the folder path first.');
    assert.equal(nsCalls().length, 0);
    await frame.locator('#folder').fill(`~/.cache/${name}`);
    await frame.locator('#folder').press('Enter');
    await frame.waitForFunction(
      (t) => document.querySelector('#status').textContent === t,
      `Started Claude in ${name}`,
    );
    const [call] = nsCalls();
    const argv = call.argv;
    // The newest rex: entry was pane A in session S1, so the window goes there.
    assert.deepEqual(argv.slice(0, 8), [
      'window',
      'new',
      '-s',
      ids().S1,
      '-c',
      realpathSync(dir),
      '--json',
      `claude-${name}`,
    ]);
    assert.deepEqual(argv.slice(8, 11), ['--', CLAUDE_BIN, argv[10]]);
    assert.equal(argv.length, 11);
    assert.ok(argv[10].startsWith('build this $HOME `x`\n\n<picked-element'), argv[10].slice(0, 60));
    assert.ok(argv[10].endsWith('</picked-element>'));
    const after = fake.calls().slice(fake.calls().findIndex((c) => c.argv[0] === 'window' && c.argv[1] === 'new') + 1);
    assert.ok(
      !after.some((c) => c.argv[0] === 'send-key' || c.argv.includes('write')),
      'nothing is typed or submitted',
    );
    await waitFor(() => !promptFrame(p), { timeout: 3000, what: 'iframe to close' });
    await p.close();

    // The folder is now a recent entry: listed as "<name> — ~/…", preselected in #folder-select, and sent without the typed path.
    const second = await openPrompt();
    const folderOptions = await second.frame.$$eval('#folder-select option', (os) => os.map((o) => o.textContent));
    assert.ok(folderOptions.includes(`${name} — ~/.cache/${name}`), folderOptions.join(' | '));
    assert.equal(await second.frame.locator('#target').inputValue(), 'new-session');
    assert.equal(await second.frame.locator('#folder-select').inputValue(), dir);
    await second.frame.locator('#prompt').fill('again');
    await second.frame.locator('#prompt').press('Enter');
    await second.frame.waitForFunction(
      (t) => document.querySelector('#status').textContent === t,
      `Started Claude in ${name}`,
    );
    assert.equal(nsCalls().length, 2);
    assert.equal(nsCalls()[1].argv[5], realpathSync(dir));
    await waitFor(() => !promptFrame(second.p), { timeout: 3000, what: 'iframe to close' });
    await second.p.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('q: a folder that does not exist is refused, the text stays', async () => {
  const { p, frame } = await openPrompt();
  await frame.locator('#target').selectOption('new-session');
  await frame.locator('#folder-select').selectOption('__other__');
  await frame.locator('#prompt').fill('keep me');
  await frame.locator('#folder').fill('~/p2c-no-such-folder-xyz');
  await frame.locator('#send').click();
  await frame.waitForFunction(
    (t) => document.querySelector('#status').textContent === t,
    `Failed: Folder not found: ${homedir()}/p2c-no-such-folder-xyz`,
  );
  assert.equal(await frame.locator('#prompt').inputValue(), 'keep me');
  assert.equal(nsCalls().length, 2);
  await p.close();
});

test('opt-c: a new session with model sonnet and effort low passes the flags; the button says Start session; the next pick remembers both', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p2c-opt-'));
  try {
    const before = nsCalls().length;
    const { p, frame } = await openPrompt();
    const send = frame.locator('#send');
    const paneKey = await frame
      .locator('#target option')
      .evaluateAll((os) => os.find((o) => o.value.startsWith('rex:'))?.value);
    await frame.locator('#target').selectOption(paneKey);
    assert.equal(await send.textContent(), 'Send');
    assert.equal(await frame.locator('#session-opts').isVisible(), false);
    await frame.locator('#target').selectOption('new-session');
    await frame.locator('#folder-select').selectOption('__other__');
    assert.equal(await send.textContent(), 'Start session');
    assert.equal(await send.getAttribute('title'), 'Enter sends · Shift+Enter adds a line');
    assert.equal(await frame.locator('#model').inputValue(), '', 'defaults to no flag');
    assert.equal(await frame.locator('#effort').inputValue(), '');
    await frame.locator('#model').selectOption('sonnet');
    await frame.locator('#effort').selectOption('low');
    await frame.locator('#folder').fill(dir);
    await frame.locator('#prompt').fill('go');
    await send.click();
    await frame.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Started Claude in'));
    const argv = nsCalls()[before].argv;
    assert.deepEqual(argv.slice(8, 14), ['--', CLAUDE_BIN, '--model', 'sonnet', '--effort', 'low']);
    assert.equal(argv.length, 15);
    await waitFor(() => !promptFrame(p), { timeout: 3000, what: 'iframe to close' });
    await p.close();

    const second = await openPrompt();
    await second.frame.locator('#target').selectOption('new-session');
    assert.equal(await second.frame.locator('#model').inputValue(), 'sonnet');
    assert.equal(await second.frame.locator('#effort').inputValue(), 'low');
    await second.p.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const glowOf = (p) => p.evaluate(() => document.querySelector('[data-p2c-glow]')?.dataset.p2cGlow);
const rectOf = (p) => p.evaluate(() => document.querySelector('[data-p2c-rect]')?.dataset.p2cRect);

async function glowPage() {
  const p = await h.context.newPage();
  await p.goto(`${server.url}/page.html`);
  await p.bringToFront();
  return p;
}

async function closePrompt(p, frame) {
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !promptFrame(p), { what: 'iframe to close' });
  await p.close();
}

test('glow-a: hover is static, the open prompt shows the live selection on the picked rect', async () => {
  const page = await glowPage();
  await startPicker(server.url);
  await hoverCard(page);
  assert.equal(await glowOf(page), 'static');
  const at = await page.locator('#card').boundingBox();
  await page.mouse.click(at.x + 10, at.y + 10);
  const frame = await waitFor(() => promptFrame(page), { what: 'prompt iframe' });
  await waitFor(async () => (await glowOf(page)) === 'live', { what: 'live glow' });
  assert.equal(await rectOf(page), '100,120,300,150');
  await closePrompt(page, frame);
});

test('glow-b: with reduced motion the selection is still', async () => {
  const page = await glowPage();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { frame } = await pickCard(page, server.url);
  await waitFor(async () => (await glowOf(page)) === 'still', { what: 'still glow' });
  await closePrompt(page, frame);
});

test('glow-c: the selection follows a scroll', async () => {
  const page = await glowPage();
  await page.evaluate(() => {
    document.body.style.height = '3000px';
  });
  const { frame } = await pickCard(page, server.url);
  await waitFor(async () => (await glowOf(page)) === 'live', { what: 'live glow' });
  assert.equal(await rectOf(page), '100,120,300,150');
  await page.evaluate(() => window.scrollBy(0, 50));
  await waitFor(async () => (await rectOf(page)) === '100,70,300,150', { what: 'rect following the scroll' });
  await closePrompt(page, frame);
});

// scroll and resize listeners on the page's window, whichever script world added them
async function windowListeners(p) {
  const cdp = await h.context.newCDPSession(p);
  try {
    const { result } = await cdp.send('Runtime.evaluate', { expression: 'window' });
    const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId });
    return listeners.filter((l) => l.type === 'scroll' || l.type === 'resize').length;
  } finally {
    await cdp.detach();
  }
}

test('glow-d: cancel during a slow capture leaves no selection listeners', async () => {
  const page = await glowPage();
  await page.evaluate(() => {
    document.body.style.height = '3000px';
  });
  const before = await windowListeners(page);
  await h.sw.evaluate(() => {
    const orig = chrome.tabs.captureVisibleTab.bind(chrome.tabs);
    globalThis.__origCapture = chrome.tabs.captureVisibleTab;
    chrome.tabs.captureVisibleTab = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return orig(...args);
    };
  });
  try {
    await startPicker(server.url);
    const at = await hoverCard(page);
    await page.mouse.click(at.x, at.y); // the capture now waits 1.5 s
    await h.sw.evaluate(async (pattern) => {
      const [tab] = await chrome.tabs.query({ url: pattern });
      await chrome.tabs.sendMessage(tab.id, { type: 'close' }); // what Esc in the prompt sends; no prompt exists yet
    }, `${server.url}/*`);
    await waitFor(() => page.evaluate(() => !document.querySelector('[data-p2c-rect]')), { what: 'overlay removal' });
    await new Promise((resolve) => setTimeout(resolve, 2500)); // the capture reply arrives
    await page.evaluate(() => window.scrollBy(0, 50));
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('[data-p2c-rect]'))), false);
    assert.equal(await windowListeners(page), before);
    assert.equal(promptFrame(page), undefined);
  } finally {
    await h.sw.evaluate(() => {
      chrome.tabs.captureVisibleTab = globalThis.__origCapture;
    });
  }
  await page.close();
});

const dialogOf = async (p) =>
  (await p.evaluate(() => document.querySelector('[data-p2c-dialog]')?.dataset.p2cDialog))?.split(',').map(Number);
const clearAnchor = () => h.sw.evaluate(() => chrome.storage.local.remove(['dialogAnchor', 'dialogSize']));

async function dragGrip(p, dx, dy) {
  const [left, top] = await dialogOf(p);
  const x = left + 150;
  const y = top + 11;
  await p.mouse.move(x, y);
  await p.mouse.down();
  await p.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
  await p.mouse.move(x + dx, y + dy, { steps: 4 });
  await p.mouse.up();
}

test('move-a: dragging the grip moves the dialog and the next pick opens it there', async () => {
  await clearAnchor();
  const page = await glowPage();
  try {
    const { frame } = await pickCard(page, server.url);
    const [l0, t0] = await dialogOf(page);
    await dragGrip(page, 150, -80); // the card sits 100 px from the left edge, so left has no room to go -150
    const [l1, t1] = await waitFor(
      async () => {
        const d = await dialogOf(page);
        return Math.abs(d[0] - (l0 + 150)) <= 1 && Math.abs(d[1] - (t0 - 80)) <= 1 && d;
      },
      { what: 'dialog moved' },
    );
    await waitFor(() => h.sw.evaluate(async () => (await chrome.storage.local.get('dialogAnchor')).dialogAnchor), {
      what: 'saved anchor',
    });
    await closePrompt(page, frame);
    const again = await glowPage();
    const second = await pickCard(again, server.url);
    const [l2, t2] = await dialogOf(again);
    assert.ok(Math.abs(l2 - l1) <= 1 && Math.abs(t2 - t1) <= 1, `opened at ${l2},${t2}, expected ${l1},${t1}`);
    await closePrompt(again, second.frame);
  } finally {
    await clearAnchor();
    await page.close().catch(() => {});
  }
});

test('move-b: a smaller window keeps the dialog on screen', async () => {
  await clearAnchor();
  const page = await glowPage();
  try {
    const { frame } = await pickCard(page, server.url);
    await page.setViewportSize({ width: 500, height: 400 });
    await waitFor(
      async () => {
        const [l, t, w, hh] = await dialogOf(page);
        return l >= 0 && t >= 0 && l + w <= 500 && t + hh <= 400;
      },
      { what: 'dialog inside the small window' },
    );
    await closePrompt(page, frame);
  } finally {
    await clearAnchor();
    await page.close().catch(() => {});
  }
});

test('move-c: Alt+Shift+ArrowLeft in the textarea moves it 10 px', async () => {
  await clearAnchor();
  const page = await glowPage();
  try {
    const { frame } = await pickCard(page, server.url);
    const [l0, t0] = await dialogOf(page);
    await frame.locator('#prompt').press('Alt+Shift+ArrowLeft');
    await waitFor(async () => (await dialogOf(page))[0] === l0 - 10, { what: 'dialog moved 10 px' });
    assert.equal((await dialogOf(page))[1], t0);
    await closePrompt(page, frame);
  } finally {
    await clearAnchor();
    await page.close().catch(() => {});
  }
});

test('move-d: double-click on the grip puts it back next to the pick', async () => {
  await clearAnchor();
  const page = await glowPage();
  try {
    const { frame } = await pickCard(page, server.url);
    const home = await dialogOf(page);
    await dragGrip(page, 100, 40);
    await waitFor(async () => (await dialogOf(page))[0] !== home[0], { what: 'dialog moved' });
    const [left, top] = await dialogOf(page);
    await page.mouse.dblclick(left + 150, top + 11);
    await waitFor(async () => (await dialogOf(page)).join() === home.join(), { what: 'dialog back home' });
    assert.equal(
      await h.sw.evaluate(async () => (await chrome.storage.local.get('dialogAnchor')).dialogAnchor),
      undefined,
    );
    await closePrompt(page, frame);
  } finally {
    await clearAnchor();
    await page.close().catch(() => {});
  }
});

test('move-e: a click on the grip without moving does not store an anchor', async () => {
  await clearAnchor();
  const page = await glowPage();
  try {
    const { frame } = await pickCard(page, server.url);
    const [left, top] = await dialogOf(page);
    await page.mouse.click(left + 150, top + 11);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(
      await h.sw.evaluate(async () => (await chrome.storage.local.get('dialogAnchor')).dialogAnchor),
      undefined,
    );
    await closePrompt(page, frame);
  } finally {
    await clearAnchor();
    await page.close().catch(() => {});
  }
});

test('move-f: after a shrink and grow the dialog returns to its anchored place', async () => {
  await clearAnchor();
  const page = await glowPage();
  try {
    const { frame } = await pickCard(page, server.url);
    await dragGrip(page, 150, -80);
    await waitFor(() => h.sw.evaluate(async () => (await chrome.storage.local.get('dialogAnchor')).dialogAnchor), {
      what: 'saved anchor',
    });
    const placed = await dialogOf(page);
    const full = page.viewportSize();
    await page.setViewportSize({ width: 500, height: 400 });
    await waitFor(async () => (await dialogOf(page)).join() !== placed.join(), { what: 'dialog clamped' });
    await page.setViewportSize(full);
    await waitFor(async () => (await dialogOf(page)).join() === placed.join(), { what: 'dialog back at its anchor' });
    await closePrompt(page, frame);
  } finally {
    await clearAnchor();
    await page.close().catch(() => {});
  }
});

test('move-g: keyboard on the grip', async () => {
  await clearAnchor();
  const page = await glowPage();
  try {
    const { frame } = await pickCard(page, server.url);
    const [l0, t0] = await dialogOf(page);
    // The grip is the focusable element right before the iframe: walk back out of the prompt page to it.
    for (let i = 0; i < 8 && (await frame.evaluate(() => document.hasFocus())); i++)
      await page.keyboard.press('Shift+Tab');
    assert.ok(!(await frame.evaluate(() => document.hasFocus())), 'focus reached the grip');
    await page.keyboard.press('ArrowRight');
    await waitFor(async () => (await dialogOf(page))[0] === l0 + 10, { what: 'moved right' });
    await page.keyboard.press('Shift+ArrowDown');
    await waitFor(async () => (await dialogOf(page))[1] === t0 + 50, { what: 'moved down by 50' });
    await page.keyboard.press('Home');
    await waitFor(async () => (await dialogOf(page)).slice(0, 2).join() === [l0, t0].join(), { what: 'reset' });
    await page.keyboard.press('Tab');
    await frame.waitForFunction(() => document.hasFocus()); // focus moved on into the prompt page
    assert.deepEqual((await dialogOf(page)).slice(0, 2), [l0, t0]); // Tab did not move it
    await closePrompt(page, frame);
  } finally {
    await clearAnchor();
    await page.close().catch(() => {});
  }
});

test('cue-a: starting pick mode shows the viewport shimmer border and picking hides it', async () => {
  await clearAnchor();
  const page = await glowPage();
  try {
    await startPicker(server.url);
    await waitFor(() => page.evaluate(() => document.querySelector('[data-p2c-cue]')?.dataset.p2cCue === 'live'), {
      what: 'viewport shimmer cue active',
    });
    const box = await page.locator('#card').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    const frame = await waitFor(() => page.frames().find((f) => f.url().includes('/prompt.html')), {
      what: 'prompt frame',
    });
    await frame.locator('#target:not([disabled])').waitFor({ timeout: 10000 });
    assert.equal(await page.evaluate(() => document.querySelector('[data-p2c-cue]')?.dataset.p2cCue), 'off');
    await closePrompt(page, frame);
  } finally {
    await clearAnchor();
    await page.close().catch(() => {});
  }
});

test('resize-a: dragging the bottom-right corner resizes the modal, persists size, and grip double-click resets it', async () => {
  await clearAnchor();
  const page = await glowPage();
  await page.setViewportSize({ width: 1280, height: 800 });
  try {
    const { frame } = await pickCard(page, server.url);
    await page.waitForTimeout(200);
    const [l0, t0, w0, h0] = await dialogOf(page);
    const ta0 = await frame.locator('#prompt').boundingBox();
    const x = l0 + w0 - 4;
    const y = t0 + h0 - 4;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 90, y + 80, { steps: 6 });
    await page.mouse.up();
    const [, , w1, h1] = await waitFor(
      async () => {
        const d = await dialogOf(page);
        return d[2] >= w0 + 80 && d[3] >= h0 + 70 && d;
      },
      { what: 'dialog resized larger' },
    );
    const ta1 = await frame.locator('#prompt').boundingBox();
    assert.ok(ta1.height > ta0.height + 40, `textarea grew: ${ta0.height} -> ${ta1.height}`);
    await waitFor(() => h.sw.evaluate(async () => (await chrome.storage.local.get('dialogSize')).dialogSize), {
      what: 'saved dialogSize',
    });
    await closePrompt(page, frame);

    const again = await glowPage();
    await again.setViewportSize({ width: 1280, height: 800 });
    try {
      const second = await pickCard(again, server.url);
      const [l2, t2, w2, h2] = await dialogOf(again);
      assert.ok(Math.abs(w2 - w1) <= 2 && Math.abs(h2 - h1) <= 2, `reopened at ${w2}x${h2}, expected ${w1}x${h1}`);
      await again.mouse.dblclick(l2 + 150, t2 + 11);
      await waitFor(
        async () => {
          const [, , w3, h3] = await dialogOf(again);
          return Math.abs(w3 - w0) <= 2 && Math.abs(h3 - h0) <= 2;
        },
        { what: 'dialog size reset' },
      );
      assert.equal(
        await h.sw.evaluate(async () => (await chrome.storage.local.get('dialogSize')).dialogSize),
        undefined,
      );
      await closePrompt(again, second.frame);
    } finally {
      await again.close().catch(() => {});
    }
  } finally {
    await clearAnchor();
    await page.close().catch(() => {});
  }
});

test('svg-c: hovering the bar outlines its box; a pick saves original.svg with the untrusted marker and the label', async () => {
  await page.close().catch(() => {}); // startPicker picks the first tab that matches the server URL
  const p = await h.context.newPage();
  await p.goto(`${server.url}/svg.html`);
  await p.bringToFront();
  try {
    const known = pickDirs();
    await startPicker(server.url);
    const box = await p.locator('#bar').boundingBox();
    const at = { x: box.x + 5, y: box.y + 5 };
    await p.mouse.move(at.x, at.y);
    const want = [box.x, box.y, box.width, box.height].map(Math.round).join(',');
    await waitFor(async () => (await overlayRect(p)) === want, { what: 'outline on the bar' });
    await p.mouse.click(at.x, at.y);
    const frame = await waitFor(() => promptFrame(p), { what: 'prompt iframe' });
    await frame.waitForFunction(
      () => document.querySelectorAll('#target option').length > 0 && !document.querySelector('#send').disabled,
    );
    await frame.locator('#prompt').fill('look at this');
    await frame.locator('#prompt').press('Enter');
    // The saved target may be a new session (an earlier test chose it), so wait for the pick folder, not a pane write.
    const dir = await waitFor(
      () => {
        const fresh = pickDirs().filter((n) => !known.includes(n));
        return fresh.length === 1 && existsSync(join(picks, fresh[0], 'original.svg')) && join(picks, fresh[0]);
      },
      { what: 'saved pick with original.svg' },
    );
    const svg = readFileSync(join(dir, 'original.svg'), 'utf8');
    assert.ok(svg.startsWith('<!-- pick-and-pass: untrusted content captured from '));
    assert.match(svg, /<svg id="chart"[^>]*>\s*<rect id="bar"/);
    const ctx = JSON.parse(readFileSync(join(dir, 'context.json'), 'utf8'));
    assert.equal(ctx.text, 'March: 42');
    assert.equal(ctx.files.original, 'original.svg');
  } finally {
    await p.close().catch(() => {});
  }
});

async function framesPage() {
  await lastFresh?.close().catch(() => {});
  const p = await h.context.newPage();
  lastFresh = p;
  await p.goto(`${server.url}/frames.html`);
  await p.bringToFront();
  await p.frameLocator('#same').locator('#inner-btn').waitFor();
  await p.frameLocator('#same').frameLocator('#nested').locator('#deep').waitFor();
  return p;
}

const roundedBox = (box) => [box.x, box.y, box.width, box.height].map(Math.round).join(',');

// Hovers the middle of box (viewport css px), clicks it, sends the prompt to the preselected pane; returns the text typed.
async function frameSend(p, box) {
  const known = pickDirs();
  await startPicker(server.url);
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await p.mouse.move(at.x, at.y);
  await waitFor(async () => (await overlayRect(p)) === roundedBox(box), { what: 'outline on the frame element' });
  await p.mouse.click(at.x, at.y);
  const frame = await waitFor(() => promptFrame(p), { what: 'prompt iframe' });
  await frame.waitForFunction(
    () => document.querySelectorAll('#target option').length > 0 && !document.querySelector('#send').disabled,
  );
  await frame.locator('#target').selectOption(`rex:${ids().A}`);
  const before = writeCalls().length;
  await frame.locator('#prompt').fill('look at this');
  await frame.locator('#prompt').press('Enter');
  await waitFor(() => writeCalls().length > before, { what: 'write call' });
  const data = JSON.parse(writeCalls().at(-1).stdin).data;
  const fresh = pickDirs().filter((n) => !known.includes(n));
  assert.equal(fresh.length, 1);
  return { data, ctx: JSON.parse(readFileSync(join(picks, fresh[0], 'context.json'), 'utf8')) };
}

test('frame-a: hovering #inner-btn outlines it at frame offset + button rect', async () => {
  const p = await framesPage();
  try {
    await startPicker(server.url);
    const box = await p.frameLocator('#same').locator('#inner-btn').boundingBox();
    assert.equal(roundedBox(box), '124,134,120,40'); // 100 + 4 border + 20, 100 + 4 + 30
    await p.mouse.move(box.x + 5, box.y + 5);
    await waitFor(async () => (await overlayRect(p)) === '124,134,120,40', { what: 'outline on #inner-btn' });
    await p.keyboard.press('Escape');
  } finally {
    await p.close().catch(() => {});
  }
});

test('frame-b: a pick sends selector #inner-btn and frame selectors ["#same"], the message has "frame: #same"', async () => {
  const p = await framesPage();
  try {
    const { data, ctx } = await frameSend(p, await p.frameLocator('#same').locator('#inner-btn').boundingBox());
    assert.equal(ctx.selector, '#inner-btn');
    assert.deepEqual(ctx.frame.selectors, ['#same']);
    assert.match(ctx.frame.url, /\/frame-inner\.html$/);
    assert.match(data, /^selector: #inner-btn$/m);
    assert.match(data, /^frame: #same$/m);
  } finally {
    await p.close().catch(() => {});
  }
});

test('frame-c: the nested frame reaches #deep with two frame selectors', async () => {
  const p = await framesPage();
  try {
    const box = await p.frameLocator('#same').frameLocator('#nested').locator('#deep').boundingBox();
    const { data, ctx } = await frameSend(p, box);
    assert.equal(ctx.selector, '#deep');
    assert.deepEqual(ctx.frame.selectors, ['#same', '#nested']);
    assert.match(data, /^frame: #same then #nested$/m);
  } finally {
    await p.close().catch(() => {});
  }
});

test("frame-d: ArrowUp from the frame's html outlines the iframe", async () => {
  const p = await framesPage();
  try {
    await startPicker(server.url);
    const iframe = await p.locator('#same').boundingBox();
    await p.mouse.move(iframe.x + 200, iframe.y + 250); // below the 200 px body: the frame's html
    await waitFor(async () => (await overlayRect(p)) !== undefined, { what: 'outline in the frame' });
    assert.notEqual(await overlayRect(p), roundedBox(iframe));
    await p.keyboard.press('ArrowUp');
    await waitFor(async () => (await overlayRect(p)) === roundedBox(iframe), { what: 'outline on the iframe' });
    await p.keyboard.press('Escape');
  } finally {
    await p.close().catch(() => {});
  }
});

async function canvasPage() {
  await lastFresh?.close().catch(() => {});
  const p = await h.context.newPage();
  lastFresh = p;
  await p.goto(`${server.url}/canvas.html`);
  await p.bringToFront();
  return p;
}

const labelOf = (p) => p.evaluate(() => document.querySelector('[data-p2c-rect]')?.dataset.p2cLabel);
const BLUE_AT = { x: 200, y: 187 }; // inside the blue rect: viewport 150,150 to 250,225
const BLANK_AT = { x: 420, y: 260 }; // white, farther than 6 css px from every shape

// Starts the picker, hovers and clicks `at`; waits until the label starts with `want`.
async function clickAt(p, at, want) {
  await startPicker(server.url);
  await p.mouse.move(at.x, at.y);
  await waitFor(async () => (await labelOf(p))?.startsWith('canvas'), { what: 'canvas label' });
  await p.mouse.click(at.x, at.y);
  await waitFor(async () => (await labelOf(p))?.startsWith(want), { what: `label ${want}` });
}

const rectNums = async (p) => (await overlayRect(p)).split(',').map(Number);
const near = (got, want, tol) => got.every((v, i) => Math.abs(v - want[i]) <= tol);

test('smart-a: a click on the blue rect outlines it (±2 css px) with an "object" label', async () => {
  const p = await canvasPage();
  try {
    await clickAt(p, BLUE_AT, 'object');
    const r = await rectNums(p);
    assert.ok(near(r, [150, 150, 100, 75], 2), r.join());
    assert.match(
      await labelOf(p),
      /^object {2}\d+x\d+ {2}· Enter to pick · drag a corner or use the arrow keys · Esc to go back$/,
    );
    assert.equal(await glowOf(p), 'live');
    assert.equal(promptFrame(p), undefined);
    await p.keyboard.press('Escape');
    await p.keyboard.press('Escape');
  } finally {
    await p.close().catch(() => {});
  }
});

test('smart-b: Enter picks it; context.canvas.box ≈ {100,100,200,150}; regionSource smart; the shot is 2x the box; the message has the canvas line', async () => {
  const p = await canvasPage();
  try {
    const known = pickDirs();
    await clickAt(p, BLUE_AT, 'object');
    const [, , cw, chh] = await rectNums(p);
    await p.keyboard.press('Enter');
    const frame = await waitFor(() => promptFrame(p), { what: 'prompt iframe' });
    await frame.waitForFunction(
      () => document.querySelectorAll('#target option').length > 0 && !document.querySelector('#send').disabled,
    );
    await frame.locator('#target').selectOption(`rex:${ids().A}`);
    const before = writeCalls().length;
    await frame.locator('#prompt').fill('what is this bar');
    await frame.locator('#prompt').press('Enter');
    await waitFor(() => writeCalls().length > before, { what: 'write call' });
    const data = JSON.parse(writeCalls().at(-1).stdin).data;
    const dir = join(picks, pickDirs().find((n) => !known.includes(n)) ?? 'none');
    const ctx = JSON.parse(readFileSync(join(dir, 'context.json'), 'utf8'));
    assert.equal(ctx.regionSource, 'smart');
    assert.equal(ctx.region, true);
    assert.equal(ctx.tag, 'canvas');
    const c = ctx.canvas;
    assert.ok(near([c.box.x, c.box.y, c.box.width, c.box.height], [100, 100, 200, 150], 4), JSON.stringify(c.box));
    assert.deepEqual([c.width, c.height, c.cssWidth, c.cssHeight, c.dpr], [800, 400, 400, 200, 2]);
    assert.match(data, /^region: \d+x\d+ css px at \d+,\d+, outlined from the pixels around the click$/m);
    assert.match(
      data,
      /^canvas: 800x400 canvas px shown at 400x200 css px \(devicePixelRatio 2\); region in canvas px: \d+,\d+ \d+x\d+$/m,
    );
    const png = readFileSync(/^screenshot: (.+)$/m.exec(data)[1]);
    assert.ok(Math.abs(png.readUInt32BE(16) - 2 * cw) <= 2 && Math.abs(png.readUInt32BE(20) - 2 * chh) <= 2);
    await waitFor(() => !promptFrame(p), { timeout: 3000, what: 'iframe to close' });
  } finally {
    await p.close().catch(() => {});
  }
});

test('smart-c: a click on blank white shows "no object found here" and opens no prompt', async () => {
  const p = await canvasPage();
  try {
    await clickAt(p, BLANK_AT, 'no object found here');
    assert.equal(await labelOf(p), 'no object found here  · drag a region, or press Enter for the whole canvas');
    assert.equal(promptFrame(p), undefined);
    await waitFor(async () => (await labelOf(p))?.startsWith('canvas'), { what: 'hovering again' });
    await p.keyboard.press('Escape');
  } finally {
    await p.close().catch(() => {});
  }
});

test('smart-d: Esc after the box goes back to hovering; a second Esc cancels', async () => {
  const p = await canvasPage();
  try {
    await clickAt(p, BLUE_AT, 'object');
    await p.keyboard.press('Escape');
    await waitFor(async () => (await labelOf(p))?.startsWith('canvas'), { what: 'hovering again' });
    assert.equal(await overlayRect(p), '100,100,400,200');
    assert.equal(await glowOf(p), 'static');
    await p.keyboard.press('Escape');
    await waitFor(async () => (await overlayRect(p)) === undefined, { what: 'overlay removed' });
  } finally {
    await p.close().catch(() => {});
  }
});

test('smart-e: one probe + pick makes one capture', async () => {
  const p = await canvasPage();
  try {
    const count = () => h.sw.evaluate(() => globalThis.__p2cCaptures);
    const base = await count();
    await clickAt(p, BLUE_AT, 'object');
    assert.equal((await count()) - base, 1);
    await p.keyboard.press('Enter');
    const frame = await waitFor(() => promptFrame(p), { what: 'prompt iframe' });
    await frame.waitForFunction(() => document.activeElement?.id === 'prompt');
    assert.equal((await count()) - base, 1);
    await frame.locator('#prompt').press('Escape');
    await waitFor(() => !promptFrame(p), { timeout: 3000, what: 'iframe to close' });
  } finally {
    await p.close().catch(() => {});
  }
});

test('smart-f: a scroll after the smart box returns to hovering and the next pick takes a fresh capture', async () => {
  const p = await canvasPage();
  try {
    await p.evaluate(() => {
      document.body.style.height = '3000px';
    });
    const count = () => h.sw.evaluate(() => globalThis.__p2cCaptures);
    const base = await count();
    await clickAt(p, BLUE_AT, 'object');
    assert.equal(await glowOf(p), 'live');
    await p.evaluate(() => window.scrollBy(0, 50));
    await waitFor(async () => (await labelOf(p))?.startsWith('canvas'), { what: 'hovering again after the scroll' });
    assert.equal(await glowOf(p), 'static');
    await p.keyboard.press('Enter');
    const frame = await waitFor(() => promptFrame(p), { what: 'prompt iframe' });
    await frame.waitForFunction(() => document.activeElement?.id === 'prompt');
    assert.equal((await count()) - base, 2);
    await frame.locator('#prompt').press('Escape');
    await waitFor(() => !promptFrame(p), { timeout: 3000, what: 'iframe to close' });
  } finally {
    await p.close().catch(() => {});
  }
});

test('smart-g: a canvas with no content area is picked without a canvas field', async () => {
  const p = await canvasPage();
  try {
    await p.evaluate(() => {
      const c = document.getElementById('plot');
      c.style.boxSizing = 'border-box';
      c.style.border = '200px solid #ccc'; // 400x200 css px box, so no content area
    });
    const known = pickDirs();
    await startPicker(server.url);
    await p.mouse.move(120, 120);
    await p.mouse.down();
    await p.mouse.move(420, 270, { steps: 5 });
    await p.mouse.up();
    const frame = await waitFor(() => promptFrame(p), { what: 'prompt iframe' });
    await frame.waitForFunction(
      () => document.querySelectorAll('#target option').length > 0 && !document.querySelector('#send').disabled,
    );
    const before = writeCalls().length;
    await frame.locator('#prompt').fill('empty canvas');
    await frame.locator('#prompt').press('Enter');
    await waitFor(() => writeCalls().length > before, { what: 'write call' });
    const dir = join(picks, pickDirs().find((n) => !known.includes(n)) ?? 'none');
    const ctx = JSON.parse(readFileSync(join(dir, 'context.json'), 'utf8'));
    assert.equal(ctx.tag, 'canvas');
    assert.equal(ctx.region, true);
    assert.equal(ctx.canvas, undefined);
    await waitFor(() => !promptFrame(p), { timeout: 3000, what: 'iframe to close' });
  } finally {
    await p.close().catch(() => {});
  }
});

async function drag(p, from, to) {
  await p.mouse.move(from.x, from.y);
  await p.mouse.down();
  await p.mouse.move(to.x, to.y, { steps: 5 });
  await p.mouse.up();
}

test('adj-a: dragging the bottom-right handle by +30,+20 grows the box by that', async () => {
  const p = await canvasPage();
  try {
    await clickAt(p, BLUE_AT, 'object');
    const [x, y, w, hh] = await rectNums(p);
    await drag(p, { x: x + w, y: y + hh }, { x: x + w + 30, y: y + hh + 20 });
    await waitFor(async () => near(await rectNums(p), [x, y, w + 30, hh + 20], 1), { what: 'grown box' });
    assert.match(
      await labelOf(p),
      /^object {2}\d+x\d+ {2}· Enter to pick · drag a corner or use the arrow keys · Esc to go back$/,
    );
    assert.equal(promptFrame(p), undefined);
    await p.keyboard.press('Escape');
    await p.keyboard.press('Escape');
  } finally {
    await p.close().catch(() => {});
  }
});

test('adj-b: dragging inside moves it', async () => {
  const p = await canvasPage();
  try {
    await clickAt(p, BLUE_AT, 'object');
    const [x, y, w, hh] = await rectNums(p);
    await drag(p, BLUE_AT, { x: BLUE_AT.x + 25, y: BLUE_AT.y + 15 });
    await waitFor(async () => near(await rectNums(p), [x + 25, y + 15, w, hh], 1), { what: 'moved box' });
    assert.equal(promptFrame(p), undefined);
    await p.keyboard.press('Escape');
    await p.keyboard.press('Escape');
  } finally {
    await p.close().catch(() => {});
  }
});

test('adj-c: ArrowRight x3 moves 3 px, Alt+ArrowRight grows 1 px', async () => {
  const p = await canvasPage();
  try {
    await clickAt(p, BLUE_AT, 'object');
    const [x, y, w, hh] = await rectNums(p);
    for (let i = 0; i < 3; i++) await p.keyboard.press('ArrowRight');
    await waitFor(async () => near(await rectNums(p), [x + 3, y, w, hh], 0.6), { what: 'moved 3 px' });
    await p.keyboard.press('Alt+ArrowRight');
    await waitFor(async () => near(await rectNums(p), [x + 3, y, w + 1, hh], 0.6), { what: 'grown 1 px' });
    await p.keyboard.press('ArrowUp'); // does not walk the tree: the box moves and stays a smart box
    await waitFor(async () => near(await rectNums(p), [x + 3, y - 1, w + 1, hh], 0.6), { what: 'moved up' });
    assert.ok((await labelOf(p)).startsWith('object'));
    await p.keyboard.press('Escape');
    await p.keyboard.press('Escape');
  } finally {
    await p.close().catch(() => {});
  }
});

test('adj-d: Enter after an adjustment picks the adjusted rect (the shot size matches)', async () => {
  const p = await canvasPage();
  try {
    const known = pickDirs();
    const count = () => h.sw.evaluate(() => globalThis.__p2cCaptures);
    const base = await count();
    await clickAt(p, BLUE_AT, 'object');
    const [x, y, w, hh] = await rectNums(p);
    await drag(p, { x: x + w, y: y + hh }, { x: x + w + 30, y: y + hh + 20 });
    await waitFor(async () => near(await rectNums(p), [x, y, w + 30, hh + 20], 1), { what: 'grown box' });
    const [, , cw, chh] = await rectNums(p);
    await p.keyboard.press('Enter');
    const frame = await waitFor(() => promptFrame(p), { what: 'prompt iframe' });
    await frame.waitForFunction(
      () => document.querySelectorAll('#target option').length > 0 && !document.querySelector('#send').disabled,
    );
    assert.equal((await count()) - base, 1);
    await frame.locator('#target').selectOption(`rex:${ids().A}`);
    const before = writeCalls().length;
    await frame.locator('#prompt').fill('adjusted');
    await frame.locator('#prompt').press('Enter');
    await waitFor(() => writeCalls().length > before, { what: 'write call' });
    const data = JSON.parse(writeCalls().at(-1).stdin).data;
    const dir = join(picks, pickDirs().find((n) => !known.includes(n)) ?? 'none');
    const ctx = JSON.parse(readFileSync(join(dir, 'context.json'), 'utf8'));
    assert.equal(ctx.regionSource, 'smart');
    assert.ok(near([ctx.rect.width, ctx.rect.height], [cw, chh], 1), JSON.stringify(ctx.rect));
    const png = readFileSync(/^screenshot: (.+)$/m.exec(data)[1]);
    assert.ok(Math.abs(png.readUInt32BE(16) - 2 * cw) <= 2 && Math.abs(png.readUInt32BE(20) - 2 * chh) <= 2);
    await waitFor(() => !promptFrame(p), { timeout: 3000, what: 'iframe to close' });
  } finally {
    await p.close().catch(() => {});
  }
});

test('adj-e: a drag that starts outside the box starts a new region', async () => {
  const p = await canvasPage();
  try {
    await clickAt(p, BLUE_AT, 'object');
    await drag(p, { x: 300, y: 130 }, { x: 420, y: 200 });
    await waitFor(async () => (await labelOf(p))?.startsWith('region'), { what: 'region label' });
    await waitFor(async () => near(await rectNums(p), [300, 130, 120, 70], 1), { what: 'new region' });
    await p.keyboard.press('Escape');
  } finally {
    await p.close().catch(() => {});
  }
});

test('adj-f: Shift+arrow, Alt+arrow shrink, 8 px minimum, viewport edge clamp, tiny-box handles, and scroll mid-adjust', async () => {
  const p = await canvasPage();
  try {
    await p.evaluate(() => {
      document.body.style.minHeight = '2000px';
    });
    const vp = await p.evaluate(() => ({ w: innerWidth, h: innerHeight }));
    await clickAt(p, BLUE_AT, 'object');
    const [x0, y0, w0, h0] = await rectNums(p);
    // Shift+Arrow moves by 10 px
    await p.keyboard.press('Shift+ArrowRight');
    await p.keyboard.press('Shift+ArrowDown');
    await waitFor(async () => near(await rectNums(p), [x0 + 10, y0 + 10, w0, h0], 0.6), { what: 'Shift+Arrow 10 px' });
    // Alt+ArrowLeft / Alt+ArrowUp shrinks by 1 px (Shift+Alt by 10 px)
    await p.keyboard.press('Alt+ArrowLeft');
    await p.keyboard.press('Alt+ArrowUp');
    await waitFor(async () => near(await rectNums(p), [x0 + 10, y0 + 10, w0 - 1, h0 - 1], 0.6), {
      what: 'Alt+Arrow shrink',
    });
    // Shrink down to 8 px minimum via SE drag past NW
    const [x1, y1, w1, h1] = await rectNums(p);
    await drag(p, { x: x1 + w1, y: y1 + h1 }, { x: x1 - 50, y: y1 - 50 });
    await waitFor(async () => near(await rectNums(p), [x1, y1, 8, 8], 1), { what: '8 px minimum' });
    // Alt+ArrowLeft cannot shrink below 8 px
    await p.keyboard.press('Alt+ArrowLeft');
    await waitFor(async () => near(await rectNums(p), [x1, y1, 8, 8], 1), { what: 'still 8 px' });
    // On an 8x8 box, dragging the SE handle (shifted outward so it does not overlap NW) grows width & height from SE
    await drag(p, { x: x1 + 9, y: y1 + 9 }, { x: x1 + 39, y: y1 + 29 });
    await waitFor(async () => near(await rectNums(p), [x1, y1, 38, 28], 2), { what: 'SE handle on tiny box' });
    // Clamp at right/bottom viewport edge: moving and resizing never extends past innerWidth/innerHeight
    const [x2, y2, w2, h2] = await rectNums(p);
    await drag(p, { x: x2 + w2 / 2, y: y2 + h2 / 2 }, { x: vp.w + 200, y: vp.h + 200 });
    await waitFor(
      async () => {
        const [rx, ry, rw, rh] = await rectNums(p);
        return rx + rw <= vp.w && ry + rh <= vp.h && rx >= 0 && ry >= 0;
      },
      { what: 'edge clamp move' },
    );
    const [ex, ey, ew, eh] = await rectNums(p);
    await drag(p, { x: ex + ew, y: ey + eh }, { x: vp.w + 100, y: vp.h + 100 });
    const [cx, cy, cw, ch] = await rectNums(p);
    assert.ok(cx >= 0 && cy >= 0 && cx + cw <= vp.w && cy + ch <= vp.h && cw >= 8 && ch >= 8);
    // Scroll mid-adjust ends the smart box and returns to hovering
    await p.mouse.move(cx + cw / 2, cy + ch / 2);
    await p.mouse.down();
    await p.mouse.move(cx + cw / 2 - 10, cy + ch / 2 - 10);
    await p.evaluate(() => window.scrollBy(0, 100));
    await p.mouse.up();
    await waitFor(async () => !(await labelOf(p))?.startsWith('object'), { what: 'scroll ends smart adjust' });
    await p.keyboard.press('Escape');
  } finally {
    await p.close().catch(() => {});
  }
});

test('frame-g: a frame that goes cross-origin mid-pick does not break the cancel', async () => {
  const p = await framesPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  try {
    await startPicker(server.url);
    const box = await p.frameLocator('#same').locator('#inner-btn').boundingBox();
    await p.mouse.move(box.x + 5, box.y + 5); // enters the frame: its window gets a scroll listener
    await waitFor(async () => (await overlayRect(p)) === '124,134,120,40', { what: 'outline in the frame' });
    await p.evaluate((src) => {
      document.getElementById('same').src = src;
    }, `${otherServer.url}/page.html`);
    await waitFor(() => p.evaluate(() => document.getElementById('same').contentDocument === null), {
      what: 'the frame to leave the origin',
    });
    await p.keyboard.press('Escape');
    await waitFor(async () => (await overlayRect(p)) === undefined, { what: 'overlay host removed' });
    assert.deepEqual(errors, []);
  } finally {
    await p.close().catch(() => {});
  }
});

test('move-h: a pointer that ends in pointercancel after a move still stores the anchor', async () => {
  // The grip is in a closed shadow root, so no event can be dispatched on it. A touch drag cancelled through CDP
  // ends with pointercancel (and then lostpointercapture), which runs the same end() as a lost capture.
  await clearAnchor();
  const page = await glowPage();
  try {
    const { frame } = await pickCard(page, server.url);
    const [left, top] = await dialogOf(page);
    const cdp = await h.context.newCDPSession(page);
    const at = { x: left + 150, y: top + 11 };
    const touch = (type, x, y) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await touch('touchStart', at.x, at.y);
    await touch('touchMove', at.x + 20, at.y + 10);
    await touch('touchMove', at.x + 60, at.y + 30);
    await waitFor(async () => (await dialogOf(page))[0] !== left, { what: 'dialog moved' });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    const anchor = await waitFor(
      () => h.sw.evaluate(async () => (await chrome.storage.local.get('dialogAnchor')).dialogAnchor),
      { what: 'saved anchor' },
    );
    assert.ok(anchor);
    await cdp.detach();
    await closePrompt(page, frame);
  } finally {
    await clearAnchor();
    await page.close().catch(() => {});
  }
});

test('f: timings', () => {
  console.log(
    `REVIEW-NOTE: e2e timings overlay=${timings.overlay} prompt=${timings.prompt} targets=${timings.targets} send=${timings.send} slowPrompt=${timings.slowPrompt}`,
  );
});

// A pick of the whole canvas on chart.html (a fake Chart; `hash` picks a hostile variant); returns the message and the
// stored context.
async function chartSend(hash = '', act = null) {
  await lastFresh?.close().catch(() => {});
  const p = await h.context.newPage();
  lastFresh = p;
  await p.goto(`${server.url}/chart.html${hash}`);
  await p.bringToFront();
  try {
    const known = pickDirs();
    await startPicker(server.url);
    if (act) await act(p);
    else {
      await p.mouse.move(300, 200);
      await waitFor(async () => (await labelOf(p))?.startsWith('canvas'), { what: 'canvas label' });
      await p.keyboard.press('Enter'); // the whole canvas; a click would outline an object instead
    }
    const frame = await waitFor(() => promptFrame(p), { timeout: 10000, what: 'prompt iframe' });
    await frame.waitForFunction(
      () => document.querySelectorAll('#target option').length > 0 && !document.querySelector('#send').disabled,
    );
    await frame.locator('#target').selectOption(`rex:${ids().A}`);
    const before = writeCalls().length;
    await frame.locator('#prompt').fill('what is this bar');
    await frame.locator('#prompt').press('Enter');
    await waitFor(() => writeCalls().length > before, { what: 'write call' });
    const data = JSON.parse(writeCalls().at(-1).stdin).data;
    const dir = join(picks, pickDirs().find((n) => !known.includes(n)) ?? 'none');
    return { data, ctx: JSON.parse(readFileSync(join(dir, 'context.json'), 'utf8')) };
  } finally {
    await p.close().catch(() => {});
  }
}

const objectLines = (data) => data.split('\n').filter((l) => l.startsWith('object: '));
const setScene = (on) => h.sw.evaluate((v) => chrome.storage.local.set({ sceneAdapters: v }), on);

test('scene-h: a pick on the canvas has the object line, and context.json holds the scene', async () => {
  const { data, ctx } = await chartSend();
  assert.deepEqual(objectLines(data), ['object: Chart.js bar chart: dataset "Sales", label "Q1", value {"x":1,"y":2}']);
  assert.ok(
    data.indexOf('<picked-element') < data.indexOf('object: ') &&
      data.indexOf('object: ') < data.indexOf('</picked-element>'),
  );
  assert.deepEqual(ctx.scene, {
    lib: 'chartjs',
    chartType: 'bar',
    dataset: 'Sales',
    label: 'Q1',
    value: '{"x":1,"y":2}',
  });
});

test('scene-i: with the option off there is no object line', async () => {
  await setScene(false);
  try {
    const { data, ctx } = await chartSend();
    assert.deepEqual(objectLines(data), []);
    assert.equal(ctx.scene, undefined);
  } finally {
    await setScene(true);
  }
  assert.equal(objectLines((await chartSend()).data).length, 1, 'switched back on, the line returns');
});

test('scene-j: a page whose getChart throws still picks, with no object line', async () => {
  const { data, ctx } = await chartSend('#throw');
  assert.deepEqual(objectLines(data), []);
  assert.equal(ctx.scene, undefined);
  assert.match(data, /^screenshot: /m);
});

test('scene-k: a slow adapter times out; the pick goes on without the object line', async () => {
  const t0 = Date.now();
  const { data, ctx } = await chartSend('#loop');
  assert.deepEqual(objectLines(data), []);
  assert.equal(ctx.scene, undefined);
  assert.ok(Date.now() - t0 < 20000);
});

test('scene-l: a name holding </picked-element> and a line break stays inside the block as one line', async () => {
  const { data } = await chartSend('#evil-tag');
  const [line] = objectLines(data);
  assert.ok(line.startsWith('object: Chart.js bar chart: dataset "Sales", label "Q1 '), line);
  assert.ok(!line.includes('<') && !line.includes('>'));
  assert.equal(data.split('</picked-element>').length, 2);
  assert.equal(data.split('<picked-element').length, 2);
});

test('scene-m: a name holding \\x1b[201~ never reaches the message or the files', async () => {
  const { data, ctx } = await chartSend('#evil-esc');
  assert.deepEqual(objectLines(data), []);
  // `data` is the bracketed paste: one \x1b[201~ ends it, and none may come before that.
  assert.equal(data.split('\x1b[201~').length, 2);
  assert.ok(data.endsWith('\x1b[201~'));
  assert.ok(!data.includes('rm -') && !JSON.stringify(ctx).includes('201~'));
  assert.equal(ctx.scene, undefined);
});

test('scene-n: the bridge log holds no adapter output', async () => {
  const log = readFileSync(join(home, 'bridge.log'), 'utf8');
  assert.ok(log.includes('"op":"stage"'));
  for (const word of ['Sales', 'Q1', 'chartjs', 'Chart.js']) assert.ok(!log.includes(word), word);
});

test('scene-o: a click on the third bar names the third datum (the click point, not the element centre)', async () => {
  const { data, ctx } = await chartSend('', async (p) => {
    await p.mouse.move(360, 450); // the third bar (320..400); the svg's centre (250, 450) is on the second
    await waitFor(async () => (await overlayRect(p)) !== undefined, { what: 'overlay rect' });
    await p.keyboard.press('ArrowUp'); // widen the pick from the bar to the svg
    await waitFor(async () => (await labelOf(p))?.startsWith('svg'), { what: 'svg label' });
    await p.mouse.click(360, 450);
  });
  assert.deepEqual(objectLines(data), ['object: D3 datum {"n":3}']);
  assert.deepEqual(ctx.scene, { lib: 'd3', datum: '{"n":3}' });
});

test('focus-a: with no running sessions the prompt keeps the focus; the textarea is labelled Prompt', async () => {
  writeFileSync(fake.env.FAKE_REX_STATE, '{"sessions":[],"blocks":{},"replies":{}}');
  await page.close().catch(() => {}); // startPicker picks the first tab that matches the server URL
  await lastFresh?.close().catch(() => {});
  const p = await h.context.newPage();
  // Earlier tests left used targets; with none, "another folder" is the preselected entry.
  const recent = await h.sw.evaluate(async () => {
    const { recent = {} } = await chrome.storage.local.get('recent');
    await chrome.storage.local.set({ recent: {} });
    return recent;
  });
  try {
    await p.goto(`${server.url}/page.html`);
    await p.bringToFront();
    const { frame } = await pickCard(p, server.url);
    await frame.waitForFunction(() => !document.querySelector('#folder').hidden);
    assert.equal(await frame.evaluate(() => document.activeElement.id), 'prompt');
    assert.equal(await frame.locator('#prompt').getAttribute('aria-label'), 'Prompt');
    await frame.locator('#prompt').press('Escape');
    await waitFor(() => !promptFrame(p), { what: 'iframe to close' });
  } finally {
    await h.sw.evaluate((r) => chrome.storage.local.set({ recent: r }), recent);
    await p.close().catch(() => {});
    writeFileSync(fake.env.FAKE_REX_STATE, JSON.stringify(fake.state));
  }
});

test('badge-a: a page the picker cannot run on gets a badge and a title', async () => {
  const { badge, title } = await h.sw.evaluate(async () => {
    const tab = await chrome.tabs.create({ url: 'chrome://version' });
    try {
      await startFrom(tab);
      return {
        badge: await chrome.action.getBadgeText({ tabId: tab.id }),
        title: await chrome.action.getTitle({ tabId: tab.id }),
      };
    } finally {
      await chrome.tabs.remove(tab.id);
    }
  });
  assert.equal(badge, '!');
  assert.equal(title, "Pick and Pass can't run on this page (browser pages and the Chrome Web Store are off limits).");
});

test('badge-b: a second blocked start resets the badge clear timer instead of clearing early', async () => {
  const stayed = await h.sw.evaluate(async () => {
    const origSet = globalThis.setTimeout;
    const origClear = globalThis.clearTimeout;
    const timers = new Map();
    let next = 1;
    globalThis.setTimeout = (fn, ms) => {
      if (ms !== 5000) return origSet(fn, ms);
      const id = next++;
      timers.set(id, origSet(fn, 250));
      return id;
    };
    globalThis.clearTimeout = (id) => {
      if (timers.has(id)) {
        origClear(timers.get(id));
        timers.delete(id);
        return;
      }
      return origClear(id);
    };
    const tab = await chrome.tabs.create({ url: 'chrome://version' });
    try {
      await startFrom(tab);
      await new Promise((r) => origSet(r, 150));
      await startFrom(tab);
      await new Promise((r) => origSet(r, 150)); // 300 ms after first (> 250), 150 ms after second (< 250)
      const mid = await chrome.action.getBadgeText({ tabId: tab.id });
      await new Promise((r) => origSet(r, 200)); // 350 ms after second (> 250)
      const end = await chrome.action.getBadgeText({ tabId: tab.id });
      return { mid, end };
    } finally {
      globalThis.setTimeout = origSet;
      globalThis.clearTimeout = origClear;
      await chrome.tabs.remove(tab.id);
    }
  });
  assert.deepEqual(stayed, { mid: '!', end: '' });
});
