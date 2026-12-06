import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { modRoot, QUEUE_AFTER_MS } from '../../mod/hooks/register.mjs';
import { fakeSession } from '../fixtures/fake-mod.mjs';

const REPO = new URL('../../', import.meta.url).pathname;
const json = (p) => JSON.parse(readFileSync(p, 'utf8'));
const ID = '1bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48';
const ID2 = '2bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48';
const BLOCK = 'block:3bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48';
const M1 = '0123456789abcdef';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function setup(over = {}) {
  const home = mkdtempSync(join(tmpdir(), 'p2c-modplugin-'));
  const root = join(home, 'Library', 'Caches', 'pick-and-pass', 'mod');
  const inbox = join(root, 'inbox', ID);
  mkdirSync(inbox, { recursive: true });
  const s = fakeSession({ home, sessionId: ID, cwd: '/work/app', rexBlock: BLOCK, ...over });
  const beatPath = join(root, 'sessions', `${ID}.json`);
  const put = (id, msg) =>
    writeFileSync(
      join(inbox, `${id}.json`),
      typeof msg === 'string'
        ? msg
        : JSON.stringify({ v: 1, id, text: 'hello', submit: true, expiresAt: Date.now() + 60000, ...msg }),
    );
  const ack = (id) => json(join(inbox, `${id}.ack.json`));
  return { s, root, inbox, beatPath, put, ack };
}

test('manifests agree and match the extension version', () => {
  const plugin = json(join(REPO, 'mod/.claude-plugin/plugin.json'));
  const market = json(join(REPO, '.claude-plugin/marketplace.json'));
  assert.equal(plugin.name, 'pick-and-pass');
  assert.equal(market.name, plugin.name);
  assert.equal(market.plugins[0].name, plugin.name);
  assert.equal(market.plugins[0].source, './mod');
  assert.deepEqual(json(join(REPO, 'mod/hooks/hooks.json')).modules, ['./register.mjs']);
  assert.equal(plugin.version, json(join(REPO, 'extension/manifest.json')).version);
});

test('plugin icon is a 512x512 PNG under 2 MB', () => {
  const buf = readFileSync(join(REPO, 'mod/.claude-plugin/icon.png'));
  assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR');
  assert.equal(buf.readUInt32BE(16), 512);
  assert.equal(buf.readUInt32BE(20), 512);
  assert.ok(buf.length < 2 * 1024 * 1024);
});

test('plugin directory files: mod/README.md (>= 40 prose words), mod/LICENSE, and directory URLs', () => {
  const plugin = json(join(REPO, 'mod/.claude-plugin/plugin.json'));
  const readme = readFileSync(join(REPO, 'mod/README.md'), 'utf8');
  const prose = readme.replace(/```[\s\S]*?```/g, ' ').trim();
  assert.ok(prose.split(/\s+/).length >= 40, 'mod/README.md needs at least 40 words outside code blocks');
  assert.match(readFileSync(join(REPO, 'mod/LICENSE'), 'utf8'), /^MIT License/);
  assert.equal(plugin.displayName, 'Pick and Pass');
  for (const key of ['documentationUrl', 'supportUrl', 'privacyPolicyUrl']) {
    assert.match(plugin[key], /^https:\/\//, key);
  }
});

test('a non-interactive session starts no timer and writes no heartbeat', async () => {
  const { s, beatPath } = setup();
  await s.start({ isInteractive: false });
  await s.fire();
  assert.equal(existsSync(beatPath), false);
});

test('an interactive session writes its heartbeat; a bad REX_BLOCK is left out', async () => {
  const a = setup();
  await a.s.start();
  await a.s.fire();
  const body = json(a.beatPath);
  const { t, ...rest } = body;
  assert.equal(typeof t, 'number');
  assert.deepEqual(rest, { v: 1, id: ID, cwd: '/work/app', state: 'idle', rexBlock: BLOCK });
  const b = setup({ rexBlock: 'nope' });
  await b.s.start();
  await b.s.fire();
  assert.equal('rexBlock' in json(b.beatPath), false);
});

test('the state follows main-loop turns only', async () => {
  const a = setup();
  await a.s.start();
  await a.s.turnStart();
  await a.s.fire();
  assert.equal(json(a.beatPath).state, 'working');
  const b = setup();
  await b.s.start();
  await b.s.turnStart('agent-1');
  await b.s.fire();
  assert.equal(json(b.beatPath).state, 'idle');
});

test('the heartbeat is not rewritten within BEAT_MS', async () => {
  const { s, beatPath } = setup();
  await s.start();
  await s.fire();
  const old = new Date(Date.now() - 60000);
  utimesSync(beatPath, old, old);
  const before = statSync(beatPath).mtimeMs;
  await s.fire();
  assert.equal(statSync(beatPath).mtimeMs, before);
});

test('a message is submitted once and acked', async () => {
  const { s, put, ack, inbox } = setup();
  await s.start();
  put(M1, {});
  await s.fire();
  assert.deepEqual(s.submitted, [{ text: 'hello', asUser: true }]);
  assert.deepEqual(ack(M1), { v: 1, id: M1, ok: true, queued: false });
  await s.fire();
  assert.equal(s.submitted.length, 1);
  assert.deepEqual(readdirSync(inbox).sort(), [`${M1}.ack.json`, `${M1}.json`]);
});

test('queued, hung, dropped and thrown submits', async () => {
  const a = setup();
  await a.s.start();
  await a.s.turnStart();
  a.put(M1, {});
  await a.s.fire();
  assert.deepEqual(a.ack(M1), { v: 1, id: M1, ok: true, queued: true });

  const b = setup({ submit: 'hang' });
  await b.s.start();
  b.put(M1, {});
  const t0 = Date.now();
  await b.s.fire();
  assert.ok(Date.now() - t0 >= QUEUE_AFTER_MS * 0.01 - 5);
  assert.deepEqual(b.ack(M1), { v: 1, id: M1, ok: true, queued: true });

  const c = setup({ submit: 'drop' });
  await c.s.start();
  c.put(M1, {});
  await c.s.fire();
  assert.deepEqual(c.ack(M1), { v: 1, id: M1, ok: false, error: 'held by a hook' });

  const d = setup({ submit: 'throw' });
  await d.s.start();
  d.put(M1, {});
  await d.s.fire();
  assert.deepEqual(d.ack(M1), { v: 1, id: M1, ok: false, error: 'engine said no' });
});

test('an expired message is refused and not submitted', async () => {
  const { s, put, ack } = setup();
  await s.start();
  put(M1, { expiresAt: Date.now() - 1 });
  await s.fire();
  assert.deepEqual(ack(M1), { v: 1, id: M1, ok: false, error: 'the message expired' });
  assert.equal(s.submitted.length, 0);
});

test('a malformed message is refused and not submitted', async () => {
  const bad = [
    ['bad JSON', '{nope'],
    ['id differs from the file name', { id: 'fedcba9876543210' }],
    ['control character', { text: 'a\x1b[201~b' }],
    ['text too long', { text: 'x'.repeat(100001) }],
    ['submit missing', { submit: undefined }],
  ];
  for (const [name, msg] of bad) {
    const { s, put, ack } = setup();
    await s.start();
    put(M1, msg);
    await s.fire();
    assert.deepEqual(ack(M1), { v: 1, id: M1, ok: false, error: 'the message was malformed' }, name);
    assert.equal(s.submitted.length, 0, name);
  }
});

test('odd names, links, answered messages and other sessions are ignored', async () => {
  const { s, put, inbox, root } = setup();
  await s.start();
  const M2 = 'fedcba9876543210';
  const M3 = 'aaaaaaaaaaaaaaaa';
  put('abc', {});
  writeFileSync(join(inbox, `${M1}.tmp`), '{}');
  writeFileSync(join(root, 'target.json'), '{}');
  symlinkSync(join(root, 'target.json'), join(inbox, `${M2}.json`));
  put(M3, {});
  writeFileSync(join(inbox, `${M3}.ack.json`), 'orig');
  mkdirSync(join(root, 'inbox', ID2), { recursive: true });
  writeFileSync(
    join(root, 'inbox', ID2, `${M1}.json`),
    JSON.stringify({ v: 1, id: M1, text: 'x', submit: true, expiresAt: Date.now() + 9e4 }),
  );
  await s.fire();
  assert.equal(s.submitted.length, 0);
  assert.deepEqual(readdirSync(inbox).sort(), [`${M1}.tmp`, `${M3}.ack.json`, `${M3}.json`, 'abc.json', `${M2}.json`]);
  assert.equal(readFileSync(join(inbox, `${M3}.ack.json`), 'utf8'), 'orig');
  assert.deepEqual(readdirSync(join(root, 'inbox', ID2)), [`${M1}.json`]);
});

test('submit:false fills the box and reports the refusals', async () => {
  const a = setup();
  await a.s.start();
  a.put(M1, { submit: false });
  await a.s.fire();
  assert.deepEqual(a.s.filled, [{ text: 'hello', mode: 'append' }]);
  assert.equal(a.s.submitted.length, 0);
  assert.deepEqual(a.ack(M1), { v: 1, id: M1, ok: true, queued: false });

  const b = setup({ draft: 'x' });
  await b.s.start();
  b.put(M1, { submit: false });
  await b.s.fire();
  assert.equal(b.s.filled[0].text, '\n\nhello');

  const c = setup({ fill: { isFilled: false, refusal: 'dialog' } });
  await c.s.start();
  c.put(M1, { submit: false });
  await c.s.fire();
  assert.equal(c.ack(M1).error, 'a dialog is open in that session; close it and send again');

  const d = setup({ fill: { isFilled: false } });
  await d.s.start();
  d.put(M1, { submit: false });
  await d.s.fire();
  assert.equal(d.ack(M1).error, 'that session has no prompt box to fill');
});

test('a fill result with empty text still counts as filled', async () => {
  const { s, put, ack } = setup({ fill: { isFilled: true, text: '', cursor: 0 } });
  await s.start();
  put(M1, { submit: false });
  await s.fire();
  assert.equal(ack(M1).ok, true);
});

test('session end: exit stops the timer; clear keeps it and the new id beats', async () => {
  const a = setup();
  await a.s.start();
  await a.s.fire();
  await a.s.end('prompt_input_exit');
  assert.equal(json(a.beatPath).ended, true);
  assert.equal(a.s.timer.cancelled, 1);
  a.s.setSessionId(ID2);
  await a.s.fire();
  assert.equal(existsSync(join(a.root, 'sessions', `${ID2}.json`)), false);

  const b = setup();
  await b.s.start();
  await b.s.fire();
  await b.s.end('clear');
  assert.equal(json(b.beatPath).ended, true);
  assert.equal(b.s.timer.cancelled, 0);
  b.s.setSessionId(ID2);
  await b.s.fire();
  assert.equal(json(join(b.root, 'sessions', `${ID2}.json`)).id, ID2);
});

test('the auto timer drives ticks', async () => {
  const { s, beatPath } = setup({ auto: true, scale: 0.05 });
  await s.start();
  await wait(150);
  s.stop();
  assert.equal(json(beatPath).id, ID);
});

test('plat-e: modRoot order (PAP_HOME, LOCALAPPDATA, mac folder, XDG, ~/.cache)', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-modroot-'));
  const mk = (env, exists = false) => ({
    env: { get: async (n) => env[n] },
    fs: { exists: async (p) => exists && p === `${home}/Library/Caches/pick-and-pass` },
  });
  const all = { PAP_HOME: '/p', LOCALAPPDATA: 'C:/L', XDG_CACHE_HOME: '/x' };
  assert.equal(await modRoot(mk(all, true), home), '/p/mod');
  assert.equal(await modRoot(mk({ ...all, PAP_HOME: undefined }, true), home), 'C:/L/pick-and-pass-cache/mod');
  assert.equal(await modRoot(mk({ XDG_CACHE_HOME: '/x' }, true), home), `${home}/Library/Caches/pick-and-pass/mod`);
  assert.equal(await modRoot(mk({ XDG_CACHE_HOME: '/x' }), home), '/x/pick-and-pass/mod');
  assert.equal(await modRoot(mk({}), home), `${home}/.cache/pick-and-pass/mod`);
  assert.equal(await modRoot(mk({}), undefined), '');
  assert.equal(await modRoot(mk({ LOCALAPPDATA: 'C:/L' }), undefined), 'C:/L/pick-and-pass-cache/mod');
});

test('plat-e: a session with no mac folder writes its heartbeat under XDG_CACHE_HOME; none needs no HOME with LOCALAPPDATA', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-xdg-'));
  const xdg = join(home, 'xdg');
  const s = fakeSession({ home, sessionId: ID, cwd: '/w', macCache: false, xdgCache: xdg });
  await s.start();
  await s.fire();
  assert.equal(existsSync(join(xdg, 'pick-and-pass', 'mod', 'sessions', `${ID}.json`)), true);
  s.stop();
  const local = join(home, 'local');
  const w = fakeSession({ home: undefined, sessionId: ID, cwd: '/w', localAppData: local });
  await w.start();
  await w.fire();
  assert.equal(existsSync(join(local, 'pick-and-pass-cache', 'mod', 'sessions', `${ID}.json`)), true);
  w.stop();
});

test('mod-throw: a prompt.read that throws is acked as failed', async () => {
  const { s, put, ack } = setup({ read: 'throw' });
  await s.start();
  put(M1, { submit: false });
  await s.fire();
  assert.deepEqual(ack(M1), { v: 1, id: M1, ok: false, error: 'delivery failed: box gone' });
});

test('mod-ended: a tick after session end does not revive the heartbeat', async () => {
  const { s, beatPath } = setup();
  const realNow = Date.now;
  try {
    await s.start();
    await s.fire();
    await s.end('clear');
    Date.now = () => realNow() + 6000;
    await s.fire();
    assert.equal(json(beatPath).ended, true);
  } finally {
    Date.now = realNow;
  }
});

test('sr6-mod-limits: oversized inbox file is refused without reading; tags/bidi rejected; macOS Library/Caches detected', async () => {
  const { MAX_FILE_BYTES, parseMessage } = await import('../../mod/hooks/register.mjs');
  // Unicode tags and bidi overrides are rejected by parseMessage
  for (const bad of ['hi\u{E0041}there', 'hi\u202Ethere', 'hi\u2066there']) {
    assert.equal(
      parseMessage(M1, JSON.stringify({ v: 1, id: M1, text: bad, submit: true, expiresAt: Date.now() + 5000 })),
      null,
    );
  }
  // Oversized inbox file rejected via entry.size before reading
  const { s, inbox, ack } = setup();
  await s.start();
  writeFileSync(join(inbox, `${M1}.json`), 'x'.repeat(MAX_FILE_BYTES + 10));
  await s.fire();
  assert.deepEqual(ack(M1), { v: 1, id: M1, ok: false, error: 'the message was malformed' });
  // macOS detection uses ~/Library/Caches even when pick-and-pass was removed; relative PAP_HOME/HOME ignored
  const home = mkdtempSync(join(tmpdir(), 'p2c-macroot-'));
  const mk = (env, caches) => ({
    env: { get: async (n) => env[n] },
    fs: { exists: async (p) => caches && p === `${home}/Library/Caches` },
  });
  assert.equal(await modRoot(mk({}, true), home), `${home}/Library/Caches/pick-and-pass/mod`);
  assert.equal(
    await modRoot(mk({ PAP_HOME: 'relative/path' }, true), home),
    `${home}/Library/Caches/pick-and-pass/mod`,
  );
  assert.equal(await modRoot(mk({}, false), 'relative/home'), '');
});
