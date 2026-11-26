import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { log } from '../../bridge/log.mjs';

test('only the allowlisted keys are written', () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-log-'));
  log(home, {
    t: 'now',
    op: 'send',
    ms: 5,
    ok: true,
    kind: 'rex-pane',
    origin: 'https://a.com',
    error: 'e',
    prompt: 'SECRET',
    html: '<p>',
    url: 'https://a.com/p?q=1',
  });
  const line = JSON.parse(readFileSync(join(home, 'bridge.log'), 'utf8'));
  assert.deepEqual(Object.keys(line), ['t', 'op', 'ms', 'ok', 'kind', 'origin', 'error']);
  assert.equal(statSync(join(home, 'bridge.log')).mode & 0o777, 0o600);
});

test('the file is truncated after it passes 1 MB', () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-log-'));
  writeFileSync(join(home, 'bridge.log'), 'x'.repeat(1_000_001));
  log(home, { op: 'ping' });
  assert.equal(readFileSync(join(home, 'bridge.log'), 'utf8'), '{"op":"ping"}\n');
});
