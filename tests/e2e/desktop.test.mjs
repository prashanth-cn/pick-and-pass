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
  dir = mkdtempSync(join(tmpdir(), 'p2c-desk-e2e-'));
  p2cHome = join(dir, 'home');
  mkdirSync(p2cHome, { recursive: true });
  const claude = join(dir, 'claude');
  writeFileSync(claude, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const fakeBin = (name, extra = '') => {
    const f = join(dir, name);
    writeFileSync(f, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${join(dir, `${name}.log`)}"\n${extra}exit 0\n`);
    chmodSync(f, 0o755);
    return f;
  };
  const snapScript = `"${process.execPath}" -e 'const fs=require("fs");const f=process.argv[1];if(!f){console.log("${join(dir, 'picked-dir')}");process.exit(0);}fs.copyFileSync(f,process.argv[2]);fs.writeFileSync(process.argv[3],String(fs.statSync(f).mode&0o777));' "$5" "${join(dir, 'seen-message.txt')}" "${join(dir, 'seen-mode.txt')}"\n`;
  mkdirSync(join(dir, 'picked-dir'), { recursive: true });
  const fake = makeFakeRex();
  server = await startServer();
  h = await launchWithExtension({
    env: {
      PAP_HOME: p2cHome,
      PAP_CLAUDE_BIN: claude,
      PAP_OSASCRIPT_BIN: fakeBin('osascript', snapScript),
      PAP_OPEN_BIN: fakeBin('open'),
      PAP_DESKTOP_APP: dir,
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

test('desk-d: choosing desktop logs both calls and shows "Copied. Paste in Claude with Cmd+V"', async () => {
  const frame = await pickCard(page);
  assert.deepEqual(
    await frame.$$eval('#target optgroup', (gs) => gs.map((g) => g.label)).then((l) => l.at(-1)),
    'Clipboard & apps',
  );
  assert.notEqual(await frame.locator('#target').inputValue(), 'desktop');
  await frame.locator('#target').selectOption('desktop');
  assert.equal(await frame.locator('#submit').evaluate((e) => e.parentElement.hidden), true);
  assert.equal(
    await frame.locator('#target option[value="desktop"]').textContent(),
    'Claude desktop (copy, then paste with Cmd+V)',
  );
  await frame.locator('#prompt').fill('make this blue');
  await frame.locator('#prompt').press('Enter');
  await frame.waitForFunction(
    () => document.querySelector('#status').textContent === 'Copied. Paste in Claude with Cmd+V',
  );
  const [osa] = logOf('osascript.log');
  assert.match(osa, /^-l JavaScript -e ObjC\.import\('AppKit'\);/);
  assert.ok(!osa.includes('make this blue'));
  const msg = /(\S+\/message\.txt)$/.exec(osa)[1];
  assert.ok(readFileSync(join(dir, 'seen-message.txt'), 'utf8').startsWith('make this blue\n\n<picked-element'));
  assert.equal(Number(readFileSync(join(dir, 'seen-mode.txt'), 'utf8')), 0o600);
  assert.equal(existsSync(msg), false, 'message.txt was deleted after send');
  assert.deepEqual(logOf('open.log'), ['-b com.anthropic.claudefordesktop']);
  await waitFor(() => !promptFrame(page), { timeout: 3000, what: 'iframe to close' });
  const log = readFileSync(join(p2cHome, 'bridge.log'), 'utf8');
  assert.match(log, /"kind":"desktop"/);
  assert.ok(!log.includes('make this blue'));
  const again = await pickCard(page);
  assert.equal(await again.locator('#target').inputValue(), 'desktop');
  await again.locator('#close').click();
  await waitFor(() => !promptFrame(page), { timeout: 3000, what: 'iframe to close' });
});

test('desk-e: choosing desktop-link opens claude://code/new?q=..., hides submit, and preselects desktop-link next', async () => {
  const frame = await pickCard(page);
  await frame.locator('#target').selectOption('desktop-link');
  assert.equal(await frame.locator('#submit').evaluate((e) => e.parentElement.hidden), true);
  assert.equal(
    await frame.locator('#target option[value="desktop-link"]').textContent(),
    'Claude desktop: new session (prompt filled in)',
  );
  await frame.locator('#prompt').fill('fix the spacing & align');
  await frame.locator('#prompt').press('Enter');
  await frame.waitForFunction(
    () =>
      document.querySelector('#status').textContent ===
      'Opened a new Claude desktop session with the prompt filled in. Press Enter there to send.',
  );
  const last = logOf('open.log').at(-1);
  assert.ok(last.startsWith('claude://code/new?q=fix%20the%20spacing%20%26%20align%0A%0A%3Cpicked-element'));
  await waitFor(() => !promptFrame(page), { timeout: 3000, what: 'iframe to close' });
  const again = await pickCard(page);
  assert.equal(await again.locator('#target').inputValue(), 'desktop-link');
  await again.locator('#close').click();
  await waitFor(() => !promptFrame(page), { timeout: 3000, what: 'iframe to close' });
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
