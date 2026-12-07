import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launchWithExtension } from './harness.mjs';
import { startServer } from './server.mjs';

let h;
let server;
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

before(async () => {
  server = await startServer();
  h = await launchWithExtension();
  // Simulate a fresh Chrome Web Store install with no native messaging host registered yet.
  await h.sw.evaluate(() => {
    chrome.runtime.sendNativeMessage = (_host, _msg, cb) => {
      Object.defineProperty(chrome.runtime, 'lastError', {
        configurable: true,
        get: () => ({ message: 'Specified native messaging host not found.' }),
      });
      try {
        cb(undefined);
      } finally {
        delete chrome.runtime.lastError;
      }
    };
  });
  page = await h.context.newPage();
  await page.goto(`${server.url}/page.html`);
  await page.bringToFront();
});

after(async () => {
  await h?.close();
  await server?.close();
});

test('onb-e2e-a: without the bridge, picking shows setup banner and copies fenced context via browser clipboard', async () => {
  await page.evaluate(() => {
    function HeroCard() {}
    document.getElementById('card').__reactFiber$nb = {
      type: 'div',
      _debugOwner: { type: HeroCard, _debugSource: { fileName: 'src/HeroCard.tsx', lineNumber: 15 } },
    };
  });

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

  const frame = await waitFor(() => promptFrame(page), { what: 'prompt iframe' });
  await frame.waitForFunction(() => !document.getElementById('setup-banner').hidden);
  assert.equal(await frame.locator('#setup-cmd').textContent(), 'npx pick-and-pass install --configure-claude');
  assert.equal(await frame.locator('#attach').isDisabled(), true);
  assert.equal(await frame.locator('#component-badge').textContent(), 'React · HeroCard · HeroCard.tsx:15');

  // Stub clipboard inside the prompt iframe and verify Copy command + browser clipboard send
  await frame.evaluate(() => {
    window.__copied = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.__copied.push(text);
        },
      },
    });
  });

  await frame.locator('#copy-setup-cmd').click();
  await frame.waitForFunction(() => document.getElementById('copy-setup-cmd').textContent === 'Copied');
  assert.equal((await frame.evaluate(() => window.__copied))[0], 'npx pick-and-pass install --configure-claude');

  await frame.locator('#prompt').fill('make this card stand out');
  await frame.locator('#prompt').press('Enter');
  await frame.waitForFunction(() =>
    document.getElementById('status').textContent.includes('Copied to clipboard (install bridge'),
  );
  const copied = await frame.evaluate(() => window.__copied.at(-1));
  assert.ok(copied.startsWith('make this card stand out\n\n<picked-element '), copied);
  assert.ok(copied.includes('component: HeroCard (React)'), copied);
  assert.ok(copied.includes('source: src/HeroCard.tsx:15'), copied);
});

test('onb-e2e-b: options page shows one-command install helper when bridge is missing', async () => {
  const opt = await h.context.newPage();
  await opt.goto(`chrome-extension://${h.extensionId}/options.html`);
  await opt.waitForFunction(() => !document.getElementById('bridge-setup').hidden);
  assert.equal(await opt.locator('#bridge-setup-cmd').textContent(), 'npx pick-and-pass install --configure-claude');
  await opt.evaluate(() => {
    window.__copied = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.__copied.push(text);
        },
      },
    });
  });
  await opt.locator('#copy-bridge-cmd').click();
  await opt.waitForFunction(() => document.getElementById('copy-bridge-cmd').textContent === 'Copied');
  assert.equal((await opt.evaluate(() => window.__copied))[0], 'npx pick-and-pass install --configure-claude');
  await opt.close();
});
