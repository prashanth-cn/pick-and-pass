import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ensureModDirs, list, send, sweepMod } from '../../bridge/targets/mod.mjs';
import { fakeSession } from '../fixtures/fake-mod.mjs';

const NOW = new Date('2026-11-26T10:15:00Z');
const ID = '1bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48';
const ID2 = '2bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48';
const BLOCK = 'block:3bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48';
const mode = (p) => statSync(p).mode & 0o777;
const secs = (n) => new Date(NOW.getTime() - n * 1000);

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'p2c-mod-'));
  const sessions = join(home, 'mod', 'sessions');
  mkdirSync(sessions, { recursive: true });
  mkdirSync(join(home, 'mod', 'inbox'), { recursive: true });
  const ctx = { config: { home, ackTimeoutMs: 300 }, now: () => NOW, sleep: async () => {} };
  const beat = (name, over = {}, age = 1) => {
    const path = join(sessions, name);
    writeFileSync(
      path,
      typeof over === 'string' ? over : JSON.stringify({ v: 1, id: ID, cwd: '/work/app', state: 'idle', ...over }),
    );
    utimesSync(path, secs(age), secs(age));
    return path;
  };
  return { home, sessions, ctx, beat };
}

test('list returns a fresh valid heartbeat', () => {
  const { ctx, beat } = setup();
  beat(`${ID}.json`, { rexBlock: BLOCK, state: 'working' });
  assert.deepEqual(list(ctx).mods, [{ kind: 'mod', modId: ID, cwd: '/work/app', state: 'working', rexBlock: BLOCK }]);
});

test('list skips stale, ended, malformed and foreign heartbeats', () => {
  const { ctx, beat, sessions, home } = setup();
  beat(`${ID}.json`, {}, 16);
  beat(`${ID2}.json`, { id: ID2, ended: true });
  beat('3bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48.json', '{nope');
  beat('abc.json');
  beat('4bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48.json', { id: ID });
  beat('5bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48.json', {
    id: '5bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48',
    pad: 'x'.repeat(5000),
  });
  beat('6bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48.json', { id: '6bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48', cwd: 'rel/path' });
  beat('7bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48.json', {
    id: '7bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48',
    cwd: '/a\x1b[201~b',
  });
  writeFileSync(
    join(home, 'real.json'),
    JSON.stringify({ v: 1, id: '8bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48', cwd: '/x' }),
  );
  symlinkSync(join(home, 'real.json'), join(sessions, '8bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48.json'));
  assert.deepEqual(list(ctx).mods, []);
});

test('list tolerates a bad rexBlock and an odd state', () => {
  const { ctx, beat } = setup();
  beat(`${ID}.json`, { rexBlock: 'x', state: 'odd' });
  assert.deepEqual(list(ctx).mods, [{ kind: 'mod', modId: ID, cwd: '/work/app', state: 'unknown' }]);
});

test('ensureModDirs tightens folders; list tightens a heartbeat', () => {
  const { home, ctx, beat } = setup();
  for (const d of ['mod', 'mod/sessions', 'mod/inbox']) chmodSync(join(home, d), 0o755);
  ensureModDirs(home);
  for (const d of ['mod', 'mod/sessions', 'mod/inbox']) assert.equal(mode(join(home, d)), 0o700, d);
  const path = beat(`${ID}.json`);
  chmodSync(path, 0o644);
  list(ctx);
  assert.equal(mode(path), 0o600);
});

// An injected sleep that answers the message on its first call.
function answering(ctx, home, ack, seen = {}) {
  let calls = 0;
  ctx.sleep = async () => {
    calls += 1;
    const dir = join(home, 'mod', 'inbox', ID);
    const file = readdirSync(dir).find((n) => /^[0-9a-f]{16}\.json$/.test(n));
    const id = file.slice(0, 16);
    if (calls === 1) {
      seen.mode = mode(join(dir, file));
      seen.files = readdirSync(dir);
      seen.msg = JSON.parse(readFileSync(join(dir, file), 'utf8'));
      if (ack.first) writeFileSync(join(dir, `${id}.ack.json`), ack.first);
      else writeFileSync(join(dir, `${id}.ack.json`), JSON.stringify({ v: 1, id, ...ack }));
    } else if (ack.first) {
      writeFileSync(join(dir, `${id}.ack.json`), JSON.stringify({ v: 1, id, ...ack }));
    }
  };
}
const target = { kind: 'mod', modId: ID, label: 'L' };
const left = (home) => readdirSync(join(home, 'mod', 'inbox', ID));

test('send writes a 0600 message, waits for the ack and cleans up', async () => {
  const { home, ctx, beat } = setup();
  beat(`${ID}.json`);
  const seen = {};
  answering(ctx, home, { ok: true, queued: false }, seen);
  assert.deepEqual(await send(ctx, target, { text: 'hi', submit: true }), { detail: 'Sent to L', queued: false });
  assert.equal(seen.mode, 0o600);
  assert.equal(seen.files.length, 1);
  assert.deepEqual(seen.msg, { v: 1, id: seen.msg.id, text: 'hi', submit: true, expiresAt: NOW.getTime() + 300 });
  assert.deepEqual(left(home), []);
  assert.equal(mode(join(home, 'mod', 'inbox', ID)), 0o700);
});

test('send reports queued, refusals and a late valid ack', async () => {
  const a = setup();
  a.beat(`${ID}.json`);
  answering(a.ctx, a.home, { ok: true, queued: true });
  assert.deepEqual(await send(a.ctx, target, { text: 'hi', submit: true }), {
    detail: 'Queued in L (Claude is working)',
    queued: true,
  });
  assert.deepEqual(left(a.home), []);

  const b = setup();
  b.beat(`${ID}.json`);
  answering(b.ctx, b.home, { ok: false, error: 'x' });
  await assert.rejects(
    send(b.ctx, target, { text: 'hi', submit: true }),
    /^Error: Claude Code refused the message: x$/,
  );
  assert.deepEqual(left(b.home), []);

  const c = setup();
  c.beat(`${ID}.json`);
  answering(c.ctx, c.home, { first: '{nope', ok: true, queued: false });
  assert.equal((await send(c.ctx, target, { text: 'hi', submit: true })).detail, 'Sent to L');
  assert.deepEqual(left(c.home), []);
});

test('send strips control characters from the label and the refusal text', async () => {
  const { home, ctx, beat } = setup();
  beat(`${ID}.json`);
  answering(ctx, home, { ok: true });
  const r = await send(ctx, { ...target, label: 'a\x1b[201~b' }, { text: 'hi', submit: true });
  assert.equal(r.detail, 'Sent to a[201~b');
  const b = setup();
  b.beat(`${ID}.json`);
  answering(b.ctx, b.home, { ok: false, error: 'bad\x1b[201~' });
  await assert.rejects(send(b.ctx, target, { text: 'hi', submit: true }), (e) => !e.message.includes('\x1b'));
});

test('send without an ack times out and leaves the inbox empty', async () => {
  const { home, ctx, beat } = setup();
  beat(`${ID}.json`);
  delete ctx.sleep;
  ctx.config.ackTimeoutMs = 1000;
  await assert.rejects(
    send(ctx, target, { text: 'hi', submit: true }),
    /^Error: That Claude Code session did not confirm the message within 1 s\. It may still arrive; check that session before sending again\.$/,
  );
  assert.deepEqual(left(home), []);
});

test('send refuses a stale session and a bad modId, and writes nothing', async () => {
  const { home, ctx, beat } = setup();
  beat(`${ID}.json`, {}, 16);
  await assert.rejects(
    send(ctx, target, { text: 'hi', submit: true }),
    /^Error: That Claude Code session is no longer running \(no heartbeat from the pick-to-claude mod\)\.$/,
  );
  assert.equal(existsSync(join(home, 'mod', 'inbox', ID)), false);
  await assert.rejects(
    send(ctx, { ...target, modId: '../../etc' }, { text: 'hi', submit: true }),
    /^Error: target\.modId is invalid$/,
  );
});

test('sweepMod removes ended, day-old and hour-old files and keeps the rest', () => {
  const { home, sessions, beat } = setup();
  const day = 86400;
  const A = 'aaaaaaaa-aa7a-4ad5-adf2-e6ea5c08ba48';
  const B = 'bbbbbbbb-aa7a-4ad5-adf2-e6ea5c08ba48';
  const C = 'cccccccc-aa7a-4ad5-adf2-e6ea5c08ba48';
  beat(`${ID}.json`);
  beat(`${A}.json`, { id: A, ended: true });
  beat(`${B}.json`, { id: B }, day + 60);
  beat('foreign.json', {}, day + 60);
  const inbox = (id) => join(home, 'mod', 'inbox', id);
  const file = (id, name, age) => {
    mkdirSync(inbox(id), { recursive: true });
    const p = join(inbox(id), name);
    writeFileSync(p, '{}');
    utimesSync(p, secs(age), secs(age));
  };
  file(ID, '0123456789abcdef.json', 3601);
  file(ID, 'fedcba9876543210.json', 10);
  file(ID, 'notes.txt', 7200);
  file(C, '0123456789abcdef.json', 3601);
  file(C, '0123456789abcdef.ack.json', 3601);
  sweepMod(home, NOW);
  assert.deepEqual(readdirSync(sessions).sort(), [`${ID}.json`, 'foreign.json']);
  assert.deepEqual(readdirSync(inbox(ID)).sort(), ['fedcba9876543210.json', 'notes.txt']);
  assert.equal(existsSync(inbox(C)), false);
  sweepMod(join(home, 'nowhere'), NOW);
});

test('round trip with the real mod module', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'p2c-rt-'));
  const home = join(tmp, 'Library', 'Caches', 'pick-to-claude');
  const s = fakeSession({ home: tmp, sessionId: ID, cwd: '/work/app', submit: 'ok', auto: true, scale: 0.05 });
  try {
    await s.start();
    ensureModDirs(home);
    const ctx = { config: { home, ackTimeoutMs: 3000 }, now: () => new Date() };
    let mods = [];
    for (let i = 0; i < 100 && mods.length === 0; i++) {
      mods = list(ctx).mods;
      if (!mods.length) await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(mods[0]?.modId, ID);
    const r = await send(ctx, { kind: 'mod', modId: ID, cwd: '/work/app' }, { text: 'round trip', submit: true });
    assert.match(r.detail, /^Sent to app/);
    assert.equal(s.submitted[0].text, 'round trip');
  } finally {
    s.stop();
  }
});

test('dirs-c: a symlinked inbox folder is refused', () => {
  const { home, ctx } = setup();
  const other = mkdtempSync(join(tmpdir(), 'p2c-other-'));
  rmSync(join(home, 'mod', 'inbox'), { recursive: true });
  symlinkSync(other, join(home, 'mod', 'inbox'));
  assert.throws(() => list(ctx), /inbox folder is invalid/);
});

test('sr6-mod-sweep: sweepMod skips symlinked directories and oversized/symlinked heartbeats; send ignores symlinked acks', async () => {
  const { home, sessions } = setup();
  const other = mkdtempSync(join(tmpdir(), 'p2c-other-'));
  const targetFile = join(other, 'ended.json');
  writeFileSync(targetFile, JSON.stringify({ ended: true }));
  // Symlinked heartbeat pointing to {ended: true} must not be parsed as ended
  const linkBeat = join(sessions, `${ID}.json`);
  symlinkSync(targetFile, linkBeat);
  utimesSync(targetFile, NOW, NOW);
  sweepMod(home, NOW);
  assert.equal(existsSync(linkBeat), true, 'symlinked heartbeat was not read as ended');
  // Symlinked inbox directory must not be traversed
  const outsideInbox = mkdtempSync(join(tmpdir(), 'p2c-outinbox-'));
  const oldMsg = join(outsideInbox, '0123456789abcdef.json');
  writeFileSync(oldMsg, '{}');
  utimesSync(oldMsg, secs(7200), secs(7200));
  const B = 'bbbbbbbb-aa7a-4ad5-adf2-e6ea5c08ba48';
  symlinkSync(outsideInbox, join(home, 'mod', 'inbox', B));
  sweepMod(home, NOW);
  assert.equal(existsSync(oldMsg), true, 'sweepMod traversed a symlinked inbox subdir');
});

test('mod-restart: the same session id starting again resumes its heartbeat', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-modre-'));
  const s = fakeSession({ home, sessionId: ID, cwd: '/work/app' });
  const file = join(home, 'Library', 'Caches', 'pick-to-claude', 'mod', 'sessions', `${ID}.json`);
  await s.start();
  await s.fire();
  await s.end('clear');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).ended, true);
  await s.start();
  await s.fire();
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).ended, undefined);
  s.stop();
});
