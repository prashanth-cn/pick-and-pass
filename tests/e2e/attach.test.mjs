import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { isPickId } from '../../bridge/validate.mjs';
import { makeFakeRex } from '../fixtures/fake-rex-setup.mjs';
import { launchWithExtension } from './harness.mjs';
import { startServer } from './server.mjs';

let CLAUDE_BIN; // an executable stand-in; the bridge refuses a claude that is missing or not absolute

let h;
let server;
let fake;
let home;
let picks;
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

async function startPicker(base) {
  const t0 = Date.now();
  await h.sw.evaluate(async (pattern) => {
    const [tab] = await chrome.tabs.query({ url: pattern });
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

const writeCalls = () => fake.calls().filter((c) => c.argv.includes('write'));
const HERO = readFileSync(new URL('../fixtures/hero.png', import.meta.url));
const png = (name) => ({ name, mimeType: 'image/png', buffer: HERO });
const chipTexts = (frame) => frame.$$eval('#chips .chip-name', (els) => els.map((e) => e.textContent));
const statusText = (frame) => frame.locator('#status').textContent();

before(async () => {
  home = mkdtempSync(join(tmpdir(), 'p2c-home-'));
  picks = join(home, 'picks');
  CLAUDE_BIN = join(home, 'claude');
  writeFileSync(CLAUDE_BIN, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fake = makeFakeRex();
  server = await startServer();
  h = await launchWithExtension({ env: { P2C_HOME: home, P2C_CLAUDE_BIN: CLAUDE_BIN, ...fake.env } });
  page = await h.context.newPage();
  await page.goto(`${server.url}/page.html`);
  await page.bringToFront();
});

after(async () => {
  await h?.close();
  await server?.close();
});

// A fresh pick with its prompt open; closes the one before.
async function openPrompt() {
  const old = promptFrame(page);
  if (old) {
    await old.locator('#prompt').press('Escape');
    await waitFor(() => !promptFrame(page), { what: 'iframe to close' });
  }
  const { frame } = await pickCard(page, server.url);
  return frame;
}

const attachDir = () => {
  const [id] = readdirSync(picks).filter(isPickId).sort().slice(-1);
  return join(picks, id, 'attachments');
};

test('attach-a: a PNG from the file picker shows a chip; send puts the attachments block in the message', async () => {
  const frame = await openPrompt();
  assert.equal(await frame.locator('#chips').isHidden(), true);
  assert.equal(
    await frame.locator('#attach').getAttribute('title'),
    'Attach images, PDF or text files (up to 5, 10 MB each)',
  );
  await frame.locator('#files').setInputFiles(png('shot.png'));
  await frame.waitForFunction(() => document.querySelectorAll('#chips .chip').length === 1);
  assert.deepEqual(await chipTexts(frame), [`shot.png (${Math.ceil(HERO.length / 1024)} KB)`]);
  assert.equal(await frame.locator('#chips button').getAttribute('aria-label'), 'Remove shot.png');

  const files = readdirSync(attachDir());
  assert.deepEqual(files, ['1-shot.png']);
  assert.equal(statSync(join(attachDir(), files[0])).mode & 0o777, 0o600);

  await frame.locator('#prompt').fill('read the screenshot');
  await frame.locator('#prompt').press('Enter');
  await waitFor(() => writeCalls().length > 0, { what: 'a write to the pane' });
  const { data } = JSON.parse(writeCalls().at(-1).stdin);
  const block = /<attachments [^>]*>\n([\s\S]*?)\n<\/attachments>/.exec(data);
  assert.ok(block, data.slice(-400));
  assert.match(
    block[1],
    new RegExp(`^file: .*/attachments/1-shot\\.png \\(image/png, ${Math.ceil(HERO.length / 1024)} KB\\)$`),
  );
  assert.ok(data.indexOf('</picked-element>') < data.indexOf('<attachments'));
  await waitFor(() => !promptFrame(page), { timeout: 3000, what: 'iframe to close' });
});

test('attach-b: a .exe is refused with the exact text and no chip', async () => {
  const frame = await openPrompt();
  await frame
    .locator('#files')
    .setInputFiles({ name: 'run.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') });
  await frame.waitForFunction(() => document.querySelector('#status').className === 'error');
  assert.equal(
    await statusText(frame),
    'Failed: run.exe: this file type is not supported (images, PDF and text files only).',
  );
  assert.equal(await frame.locator('#chips .chip').count(), 0);
  assert.equal(await frame.locator('#send').isDisabled(), false);
});

test('attach-c: the remove button takes the chip and the file away', async () => {
  const frame = await openPrompt();
  await frame.locator('#files').setInputFiles([png('a.png'), png('b.png')]);
  await frame.waitForFunction(() => document.querySelectorAll('#chips .chip').length === 2);
  assert.deepEqual(readdirSync(attachDir()).sort(), ['1-a.png', '2-b.png']);
  await frame.getByRole('button', { name: 'Remove a.png' }).click();
  await frame.waitForFunction(() => document.querySelectorAll('#chips .chip').length === 1);
  assert.deepEqual(await chipTexts(frame), [`b.png (${Math.ceil(HERO.length / 1024)} KB)`]);
  assert.deepEqual(readdirSync(attachDir()), ['2-b.png']);
  await frame.getByRole('button', { name: 'Remove b.png' }).click();
  await frame.waitForFunction(() => document.querySelector('#chips').hidden);
  assert.deepEqual(readdirSync(attachDir()), []);
});

test('attach-d: pasting an image attaches pasted.png and the text paste is untouched', async () => {
  const frame = await openPrompt();
  const prevented = await frame.evaluate(
    (bytes) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], '', { type: 'image/png' }));
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      document.querySelector('#prompt').dispatchEvent(ev);
      return ev.defaultPrevented;
    },
    [...HERO],
  );
  assert.equal(prevented, true);
  await frame.waitForFunction(() => document.querySelectorAll('#chips .chip').length === 1);
  assert.match((await chipTexts(frame))[0], /^pasted\.png \(\d+ KB\)$/);
  assert.deepEqual(readdirSync(attachDir()), ['1-pasted.png']);
  const textPrevented = await frame.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('text/plain', 'hello');
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    document.querySelector('#prompt').dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  assert.equal(textPrevented, false);
});

async function dropFiles(frame, count, name = (i) => `drop${i}.png`) {
  await frame.evaluate(
    ({ bytes, count: n, names }) => {
      const dt = new DataTransfer();
      for (let i = 0; i < n; i++) dt.items.add(new File([new Uint8Array(bytes)], names[i], { type: 'image/png' }));
      document.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      window.__overlay = !document.querySelector('#drop').hidden;
      document.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    },
    { bytes: [...HERO], count, names: Array.from({ length: count }, (_, i) => name(i + 1)) },
  );
}

test('attach-e: dropping a file shows the overlay, then attaches it', async () => {
  const frame = await openPrompt();
  await dropFiles(frame, 1, () => 'dropped.png');
  assert.equal(await frame.evaluate(() => window.__overlay), true, 'the overlay shows while dragging over');
  await frame.waitForFunction(() => document.querySelectorAll('#chips .chip').length === 1);
  assert.equal(await frame.locator('#drop').isHidden(), true);
  assert.deepEqual(readdirSync(attachDir()), ['1-dropped.png']);
});

test('attach-f: six files dropped at once give exactly 5 chips and the limit message', async () => {
  const frame = await openPrompt();
  await dropFiles(frame, 6);
  await frame.waitForFunction(() => document.querySelector('#status').className === 'error');
  assert.equal(await statusText(frame), 'Failed: Too many files: at most 5.');
  assert.equal(await frame.locator('#chips .chip').count(), 5);
  assert.deepEqual(readdirSync(attachDir()).sort(), [
    '1-drop1.png',
    '2-drop2.png',
    '3-drop3.png',
    '4-drop4.png',
    '5-drop5.png',
  ]);
  assert.deepEqual(JSON.parse(readFileSync(join(attachDir(), '..', 'context.json'), 'utf8')).attachments.length, 5);
});

test('attach-g: Send stays disabled while an upload runs, and the status names the file', async () => {
  const frame = await openPrompt();
  await frame.evaluate(() => {
    const real = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = async (msg) => {
      if (msg.type === 'attach') await new Promise((r) => setTimeout(r, 600));
      return real(msg);
    };
  });
  await frame.locator('#files').setInputFiles(png('slow.png'));
  await frame.waitForFunction(() => document.querySelector('#status').textContent === 'Attaching slow.png…');
  assert.equal(await frame.locator('#send').isDisabled(), true);
  await frame.waitForFunction(() => document.querySelectorAll('#chips .chip').length === 1);
  await frame.waitForFunction(() => !document.querySelector('#send').disabled);
});

// Wraps sendMessage in the prompt frame: each attach/detach takes `ms`, and the peak number in flight is counted.
const slowAttach = (frame, ms) =>
  frame.evaluate((delay) => {
    const real = chrome.runtime.sendMessage.bind(chrome.runtime);
    window.__inflight = 0;
    window.__max = 0;
    chrome.runtime.sendMessage = async (msg) => {
      if (msg.type !== 'attach' && msg.type !== 'detach') return real(msg);
      window.__max = Math.max(window.__max, ++window.__inflight);
      try {
        await new Promise((r) => setTimeout(r, delay));
        return await real(msg);
      } finally {
        window.__inflight--;
      }
    };
  }, ms);

test('attach-h: attach and detach never overlap across calls', async () => {
  const frame = await openPrompt();
  await frame.locator('#files').setInputFiles(png('first.png'));
  await frame.waitForFunction(() => document.querySelectorAll('#chips .chip').length === 1);
  await slowAttach(frame, 300);
  await frame.evaluate(
    (bytes) => {
      for (const name of ['x.png', 'y.png']) {
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array(bytes)], name, { type: 'image/png' }));
        document.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      }
      document.querySelector('#chips button').click();
    },
    [...HERO],
  );
  await frame.waitForFunction(() => window.__inflight === 0 && document.querySelectorAll('#chips .chip').length === 2);
  assert.equal(await frame.evaluate(() => window.__max), 1);
});

test('attach-i: Esc during a slow attach leaves no pick folder', async () => {
  const frame = await openPrompt();
  const [id] = readdirSync(picks).filter(isPickId).sort().slice(-1);
  await slowAttach(frame, 800);
  await frame.locator('#files').setInputFiles(png('late.png'));
  await frame.waitForFunction(() => window.__inflight === 1);
  await frame.locator('#prompt').press('Escape');
  await waitFor(() => !promptFrame(page), { what: 'iframe to close' });
  await waitFor(() => !readdirSync(picks).includes(id), { what: 'pick folder removed' });
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(readdirSync(picks).includes(id), false);
});

test('attach-j: a pasted file with no name is named from its type; an unknown type is refused', async () => {
  const frame = await openPrompt();
  const paste = (type, text) =>
    frame.evaluate(
      ({ type: t, text: x }) => {
        const dt = new DataTransfer();
        dt.items.add(new File([x], '', { type: t }));
        document
          .querySelector('#prompt')
          .dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      },
      { type, text },
    );
  await paste('application/pdf', '%PDF-1.4 x');
  await frame.waitForFunction(() => document.querySelectorAll('#chips .chip').length === 1);
  assert.match((await chipTexts(frame))[0], /^pasted\.pdf /);
  await paste('application/x-foo', 'abc');
  await frame.waitForFunction(() => document.querySelector('#status').className === 'error');
  assert.equal(
    await statusText(frame),
    'Failed: pasted.bin: this file type is not supported (images, PDF and text files only).',
  );
});
