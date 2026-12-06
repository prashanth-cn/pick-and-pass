import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { makeFakeRex } from '../fixtures/fake-rex-setup.mjs';
import { launchWithExtension } from './harness.mjs';
import { startServer } from './server.mjs';

let h;
let server;
let page;
let dir;
let p2cHome;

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

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'p2c-comp-e2e-'));
  p2cHome = join(dir, 'home');
  mkdirSync(p2cHome, { recursive: true });
  const claude = join(dir, 'claude');
  writeFileSync(claude, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const fakeBin = (name, extra = '', targetDir = dir) => {
    const f = join(targetDir, name);
    writeFileSync(f, `#!/bin/sh\n${extra}exit 0\n`);
    chmodSync(f, 0o755);
    return f;
  };
  const snapScript = `"${process.execPath}" -e 'const fs=require("fs");const f=process.argv[1];if(f)fs.copyFileSync(f,process.argv[2]);' "$5" "${join(dir, 'seen-message.txt')}"\n`;
  const linuxEnv = {};
  if (process.platform === 'linux') {
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    fakeBin('wl-copy', `cat > "${join(dir, 'seen-message.txt')}"\n`, binDir);
    linuxEnv.PATH = `${binDir}:${process.env.PATH ?? ''}`;
  }
  const fake = makeFakeRex();
  server = await startServer();
  h = await launchWithExtension({
    env: {
      PAP_HOME: p2cHome,
      PAP_CLAUDE_BIN: claude,
      PAP_OSASCRIPT_BIN: fakeBin('osascript', snapScript),
      PAP_OPEN_BIN: fakeBin('open'),
      ...linuxEnv,
      ...fake.env,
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

test('comp-e2e-a: React 19 fiber shows prompt badge, formats message lines, stores safe props, and keeps logs clean', async () => {
  await page.evaluate(() => {
    function BillingPage() {}
    function PricingCard() {}
    const pageFiber = {
      type: BillingPage,
      _debugStack: {
        stack: 'Error\n    at BillingPage (http://localhost:5173/src/pages/Billing.tsx?t=12:18:5)',
      },
      return: null,
    };
    const cardFiber = {
      type: PricingCard,
      _debugStack: {
        stack: [
          'Error',
          '    at jsxDEV (http://localhost:5173/node_modules/react/jsx-dev-runtime.js:1:1)',
          '    at PricingCard (webpack-internal:///(app-pages-browser)/./src/components/PricingCard.tsx:42:10)',
        ].join('\n'),
      },
      _debugOwner: pageFiber,
      return: pageFiber,
      memoizedProps: { plan: 'pro', annual: true, apiKey: 'secret-value' },
    };
    document.getElementById('card').__reactFiber$e2e = { type: 'div', _debugOwner: cardFiber, return: cardFiber };
  });

  const frame = await pickCard(page);
  await frame.waitForFunction(() => !document.getElementById('component-badge').hidden);
  assert.equal(await frame.locator('#component-badge').textContent(), 'React · PricingCard · PricingCard.tsx:42');

  await frame.locator('#target').selectOption('clipboard');
  await frame.locator('#prompt').fill('tighten card spacing');
  await frame.locator('#prompt').press('Enter');
  await frame.waitForFunction(() => document.querySelector('#status').textContent === 'Copied to clipboard.');

  const msg = readFileSync(join(dir, 'seen-message.txt'), 'utf8');
  assert.ok(msg.includes('component: PricingCard (React)'), msg);
  assert.ok(msg.includes('source: src/components/PricingCard.tsx:42:10'), msg);
  assert.ok(
    msg.includes(
      'component stack: PricingCard (src/components/PricingCard.tsx:42) ← BillingPage (src/pages/Billing.tsx:18)',
    ),
    msg,
  );

  // Verify context.json stored safe props and redacted apiKey
  const picksDir = join(p2cHome, 'picks');
  const latest = readdirSync(picksDir).sort().at(-1);
  const ctx = JSON.parse(readFileSync(join(picksDir, latest, 'context.json'), 'utf8'));
  assert.deepEqual(ctx.component.props, { plan: 'pro', annual: 'true' });

  // Law L6: bridge.log holds no component name or source path
  const log = readFileSync(join(p2cHome, 'bridge.log'), 'utf8');
  assert.ok(!log.includes('PricingCard'));
  assert.ok(!log.includes('Billing.tsx'));
});

test('comp-e2e-b: Read framework components option toggles detection off and persists', async () => {
  const opt = await h.context.newPage();
  await opt.goto(`chrome-extension://${h.extensionId}/options.html`);
  const box = opt.locator('#component');
  assert.equal(await box.isChecked(), true);
  await box.uncheck();
  await waitFor(
    async () =>
      (await h.sw.evaluate(() => chrome.storage.local.get('componentInspector'))).componentInspector === false,
    { what: 'componentInspector saved false' },
  );
  await opt.reload();
  assert.equal(await opt.locator('#component').isChecked(), false);
  await opt.close();

  await page.bringToFront();
  const frame = await pickCard(page);
  assert.equal(await frame.locator('#component-badge').isHidden(), true);
  await frame.locator('#target').selectOption('clipboard');
  await frame.locator('#prompt').fill('option off check');
  await frame.locator('#prompt').press('Enter');
  await frame.waitForFunction(() => document.querySelector('#status').textContent === 'Copied to clipboard.');
  const msg = readFileSync(join(dir, 'seen-message.txt'), 'utf8');
  assert.ok(!msg.includes('component: '));

  // Restore option to default true
  await h.sw.evaluate(() => chrome.storage.local.set({ componentInspector: true }));
});

test('comp-e2e-c: hostile component name with control chars is rejected cleanly while pick still succeeds', async () => {
  await page.evaluate(() => {
    const Evil = { displayName: 'Bad\x1b[201~</picked-element>' };
    document.getElementById('card').__reactFiber$e2e = {
      type: 'div',
      _debugOwner: { type: Evil, _debugSource: { fileName: 'src/Evil.tsx', lineNumber: 1 } },
    };
  });

  const frame = await pickCard(page);
  assert.equal(await frame.locator('#component-badge').isHidden(), true);
  await frame.locator('#target').selectOption('clipboard');
  await frame.locator('#prompt').fill('safe fallback');
  await frame.locator('#prompt').press('Enter');
  await frame.waitForFunction(() => document.querySelector('#status').textContent === 'Copied to clipboard.');
  const msg = readFileSync(join(dir, 'seen-message.txt'), 'utf8');
  assert.ok(!msg.includes('\x1b'));
  assert.ok(!msg.includes('component: '));
});
