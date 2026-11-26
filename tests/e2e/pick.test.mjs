import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { makeFakeRex } from '../fixtures/fake-rex-setup.mjs';
import { launchWithExtension } from './harness.mjs';
import { startServer } from './server.mjs';

const CLAUDE_BIN = '/opt/p2c-fake/claude';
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

const pickDirs = () => (existsSync(picks) ? readdirSync(picks) : []);
const writeCalls = () => fake.calls().filter((c) => c.argv.includes('write'));

before(async () => {
  home = mkdtempSync(join(tmpdir(), 'p2c-home-'));
  picks = join(home, 'picks');
  fake = makeFakeRex();
  server = await startServer();
  cspServer = await startServer({ headers: { 'Content-Security-Policy': "frame-src 'none'; default-src 'self'" } });
  otherServer = await startServer();
  slowServer = await startServer({ slow: { '/slow.png': { file: 'hero.png', delayMs: 2500 } } });
  h = await launchWithExtension({ env: { P2C_HOME: home, P2C_CLAUDE_BIN: CLAUDE_BIN, ...fake.env } });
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
    'New session in /tmp/p2c-a',
    'New session in /tmp/p2c-c',
    'New session in /tmp/p2c-d',
    'New session in another folder…',
  ]);
  assert.equal(await frame.locator('#folder').isHidden(), true);
  assert.equal(await frame.locator('#submit').isVisible(), true);

  await frame.locator('#prompt').fill('make this blue');
  const t0 = Date.now();
  await frame.locator('#prompt').press('Enter');
  await frame.waitForFunction(() => document.querySelector('#status').textContent === 'Sent to Plan tool');
  timings.send = Date.now() - t0;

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
    readFileSync(join(dir, 'element.html'), 'utf8').startsWith('<!-- pick-to-claude: untrusted content captured from '),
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

const nsCalls = () => fake.calls().filter((c) => c.argv[0] === 'window' && c.argv[1] === 'new');

async function openPrompt() {
  const p = await h.context.newPage();
  await p.goto(`${server.url}/page.html`);
  await p.bringToFront();
  const { frame } = await pickCard(p, server.url);
  return { p, frame };
}

test('j: "another folder" takes a typed ~ path and starts Claude there with the prompt as argv', async () => {
  const name = `p2c-e2e-${process.pid}`;
  const dir = join(homedir(), '.cache', name);
  mkdirSync(dir, { recursive: true });
  try {
    const { p, frame } = await openPrompt();
    await frame.locator('#target').selectOption({ label: 'New session in another folder…' });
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

    // The folder is now a recent entry: listed as "~/…", preselected, and sent without the typed path.
    const second = await openPrompt();
    const options = await second.frame.$$eval('#target option', (os) => os.map((o) => o.textContent));
    assert.ok(options.includes(`New session in ~/.cache/${name}`), options.join(' | '));
    assert.equal(await second.frame.locator('#target').inputValue(), `new:${dir}`);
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

test('k: a folder that does not exist is refused, the text stays', async () => {
  const { p, frame } = await openPrompt();
  await frame.locator('#target').selectOption({ label: 'New session in another folder…' });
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

test('f: timings', () => {
  console.log(
    `REVIEW-NOTE: e2e timings overlay=${timings.overlay} prompt=${timings.prompt} targets=${timings.targets} send=${timings.send} slowPrompt=${timings.slowPrompt}`,
  );
});
