import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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
const logOf = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8').trim().split('\n') : []);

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
  dir = mkdtempSync(join(tmpdir(), 'p2c-clip-e2e-'));
  p2cHome = join(dir, 'home');
  mkdirSync(p2cHome, { recursive: true });
  const claude = join(dir, 'claude');
  writeFileSync(claude, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const fakeBin = (name, extra = '', targetDir = dir) => {
    const f = join(targetDir, name);
    writeFileSync(f, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${join(dir, `${name}.log`)}"\n${extra}exit 0\n`);
    chmodSync(f, 0o755);
    return f;
  };
  const pickedDir = join(dir, 'picked-dir');
  mkdirSync(pickedDir, { recursive: true });
  const snapScript = `"${process.execPath}" -e 'const fs=require("fs");const f=process.argv[1];if(!f){console.log("${pickedDir}");process.exit(0);}fs.copyFileSync(f,process.argv[2]);' "$5" "${join(dir, 'seen-message.txt')}"\n`;
  const linuxEnv = {};
  if (process.platform === 'linux') {
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    fakeBin('zenity', `printf '%s\\n' "${pickedDir}"\n`, binDir);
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

test('clip-e2e: Copy to clipboard copies text without opening Claude desktop; Browse selects picked folder', async () => {
  const openBefore = logOf('open.log').length;
  const frame = await pickCard(page);
  await frame.locator('#target').selectOption('new-session');
  await frame.locator('#pick-folder').click();
  await frame.waitForFunction(
    (want) => document.querySelector('#folder-select').value === want,
    join(dir, 'picked-dir'),
  );
  await frame.locator('#target').selectOption('clipboard');
  assert.equal(await frame.locator('#submit').evaluate((e) => e.parentElement.hidden), true);
  await frame.locator('#prompt').fill('copy this anywhere');
  await frame.locator('#prompt').press('Enter');
  await frame.waitForFunction(() => document.querySelector('#status').textContent === 'Copied to clipboard.');
  assert.equal(logOf('open.log').length, openBefore);
  assert.ok(readFileSync(join(dir, 'seen-message.txt'), 'utf8').startsWith('copy this anywhere\n\n<picked-element'));
});
