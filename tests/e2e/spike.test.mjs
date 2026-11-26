import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { launchWithExtension } from './harness.mjs';
import { startServer } from './server.mjs';

let h;
let server;
let home;

before(async () => {
  home = mkdtempSync(join(tmpdir(), 'p2c-home-'));
  server = await startServer();
  h = await launchWithExtension({ env: { P2C_HOME: home } });
});

after(async () => {
  await h?.close();
  await server?.close();
});

test('captureVisibleTab returns a PNG twice the viewport size', async () => {
  const page = await h.context.newPage();
  await page.goto(`${server.url}/page.html`);
  await page.bringToFront();
  const viewport = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  const size = await h.sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    const bmp = await createImageBitmap(await (await fetch(url)).blob());
    return { w: bmp.width, h: bmp.height };
  });
  assert.equal(size.w, viewport.w * 2);
  assert.equal(size.h, viewport.h * 2);
  await page.close();
});

test('sendNativeMessage reaches the bridge host (ping)', async () => {
  const reply = await h.sw.evaluate(
    () =>
      new Promise((resolve) =>
        chrome.runtime.sendNativeMessage('com.pick_to_claude.bridge', { op: 'ping' }, (r) =>
          resolve(r ?? { lastError: chrome.runtime.lastError?.message }),
        ),
      ),
  );
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(reply.home, home);
});
