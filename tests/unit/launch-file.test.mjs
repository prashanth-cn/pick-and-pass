import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  cancelLaunch,
  LAUNCH_SWEEP_MS,
  launchPending,
  newToken,
  sweepLaunches,
  takeLaunch,
  writeLaunch,
} from '../../bridge/launch-file.mjs';

const makeDir = () => mkdtempSync(join(tmpdir(), 'p2c-lf-'));

test('lf-a: writeLaunch leaves only launch-<t>.json, mode 0600', () => {
  const dir = makeDir();
  const tok = newToken();
  writeLaunch(dir, tok, { v: 1, cwd: '/p', text: 'hi', expiresAt: 1000 });
  assert.deepEqual(readdirSync(dir), [`launch-${tok}.json`]);
  assert.equal(lstatSync(join(dir, `launch-${tok}.json`)).mode & 0o777, 0o600);
  assert.equal(launchPending(dir, tok), true);
});

test('lf-b: takeLaunch returns the data once, then null, and leaves no file', () => {
  const dir = makeDir();
  const tok = newToken();
  const data = { v: 1, cwd: '/p', text: 'hi', expiresAt: 2000 };
  writeLaunch(dir, tok, data);
  assert.deepEqual(takeLaunch(dir, tok, 1000), data);
  assert.equal(takeLaunch(dir, tok, 1000), null);
  assert.deepEqual(readdirSync(dir), []);
});

test('lf-c: takeLaunch of an expired file returns null and removes it', () => {
  const dir = makeDir();
  const tok = newToken();
  writeLaunch(dir, tok, { v: 1, cwd: '/p', text: 'hi', expiresAt: 1000 });
  assert.equal(takeLaunch(dir, tok, 1000), null);
  assert.deepEqual(readdirSync(dir), []);
});

test('lf-d: cancelLaunch is true while pending, false after takeLaunch', () => {
  const dir = makeDir();
  const t1 = newToken();
  const t2 = newToken();
  writeLaunch(dir, t1, { v: 1, cwd: '/p', text: 'hi', expiresAt: 2000 });
  writeLaunch(dir, t2, { v: 1, cwd: '/p', text: 'hi', expiresAt: 2000 });
  assert.equal(cancelLaunch(dir, t1), true);
  assert.equal(cancelLaunch(dir, t1), false);
  assert.equal(launchPending(dir, t1), false);
  assert.notEqual(takeLaunch(dir, t2, 1000), null);
  assert.equal(cancelLaunch(dir, t2), false);
});

test('lf-e: sweepLaunches removes launch files older than 120 s, keeps newer ones, and skips .lock-rex-x and non-pick names', () => {
  const home = makeDir();
  const picks = join(home, 'picks');
  const pickId = '20261127-120000-abcdef';
  const dir = join(picks, pickId);
  const lock = join(picks, '.lock-rex-00000000-0000-4000-8000-000000000000');
  const other = join(picks, 'not-a-pick');
  for (const d of [dir, lock, other]) mkdirSync(d, { recursive: true });
  const now = Date.now();
  const old = new Date(now - LAUNCH_SWEEP_MS - 5000);
  const fresh = new Date(now - 10000);
  const tOld = newToken();
  const tNew = newToken();
  for (const ext of ['json', 'tmp', 'taken']) {
    const p = join(dir, `launch-${tOld}.${ext}`);
    writeFileSync(p, '{}');
    utimesSync(p, old, old);
  }
  const keep = join(dir, `launch-${tNew}.json`);
  writeFileSync(keep, '{}');
  utimesSync(keep, fresh, fresh);
  writeFileSync(join(dir, 'context.json'), '{}');
  utimesSync(join(dir, 'context.json'), old, old);
  const lockLaunch = join(lock, `launch-${tOld}.json`);
  writeFileSync(lockLaunch, '{}');
  utimesSync(lockLaunch, old, old);
  const otherLaunch = join(other, `launch-${tOld}.json`);
  writeFileSync(otherLaunch, '{}');
  utimesSync(otherLaunch, old, old);

  sweepLaunches(home, now);
  assert.deepEqual(readdirSync(dir).sort(), ['context.json', `launch-${tNew}.json`]);
  assert.equal(existsSync(lockLaunch), true);
  assert.equal(existsSync(otherLaunch), true);
});

test('lf-f: a token outside [0-9a-f]{16} is refused by every helper', () => {
  const dir = makeDir();
  for (const bad of ['', 'abc', 'g'.repeat(16), '../0123456789abcdef', '0123456789ABCDEF', null]) {
    assert.throws(() => writeLaunch(dir, bad, { v: 1 }), /launch token is invalid/);
    assert.throws(() => launchPending(dir, bad), /launch token is invalid/);
    assert.throws(() => cancelLaunch(dir, bad), /launch token is invalid/);
    assert.throws(() => takeLaunch(dir, bad, 1000), /launch token is invalid/);
  }
});
