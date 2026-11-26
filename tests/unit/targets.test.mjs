import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const { cutLabel, nativeError, orderTargets, pingText, targetKey, targetLabel } = createRequire(import.meta.url)(
  '../../extension/lib/targets.js',
);

const pane = (blockId, state, title, cwd = '/tmp/x') => ({
  kind: 'rex-pane',
  blockId,
  sessionId: 's',
  state,
  title,
  cwd,
});

test('targetKey', () => {
  assert.equal(targetKey(pane('block:1', 'idle')), 'rex:block:1');
  assert.equal(targetKey({ kind: 'new-session', cwd: '/a' }), 'new:/a');
  assert.equal(targetKey({ kind: 'desktop' }), 'desktop');
});

test('targetLabel falls back to the folder name', () => {
  assert.equal(targetLabel(pane('b', 'idle', '', '/tmp/p2c-a')), 'p2c-a');
  assert.equal(targetLabel(pane('b', 'idle', 'Plan', '/tmp/p2c-a')), 'Plan');
});

test('without history: idle, working, unknown, blocked, then label A-Z', () => {
  const entries = [
    pane('b1', 'blocked', 'A'),
    pane('b2', 'unknown', 'A'),
    pane('b3', 'working', 'A'),
    pane('b4', 'idle', 'Z'),
    pane('b5', 'idle', 'M'),
  ];
  assert.deepEqual(
    orderTargets(entries, {}).map((t) => t.blockId),
    ['b5', 'b4', 'b3', 'b2', 'b1'],
  );
});

test('recent targets come first, newest first', () => {
  const entries = [pane('b1', 'idle', 'A'), pane('b2', 'blocked', 'B'), pane('b3', 'working', 'C')];
  const recent = { 'rex:b2': 100, 'rex:b3': 200 };
  assert.deepEqual(
    orderTargets(entries, recent).map((t) => t.blockId),
    ['b3', 'b2', 'b1'],
  );
});

test('orderTargets does not change its input', () => {
  const entries = [pane('b1', 'blocked', 'A'), pane('b2', 'idle', 'B')];
  orderTargets(entries, {});
  assert.equal(entries[0].blockId, 'b1');
});

test('nativeError explains a missing host and passes other errors through', () => {
  assert.equal(
    nativeError('Specified native messaging host not found.'),
    'Bridge not installed. Run "just install" in the pick-to-claude folder.',
  );
  assert.equal(nativeError('boom'), 'boom');
});

test('cutLabel keeps a label of 200 characters or fewer and cuts a longer one to 200', () => {
  assert.equal(cutLabel('abc'), 'abc');
  assert.equal(cutLabel('a'.repeat(200)).length, 200);
  assert.equal(cutLabel('a'.repeat(250)).length, 200);
  assert.equal(cutLabel(targetLabel(pane('b', 'idle', 'T'.repeat(250)))), 'T'.repeat(200));
});

test('pingText names what the bridge found', () => {
  assert.equal(pingText({ version: '0.1.0', rex: true, claude: true }), 'Bridge OK (v0.1.0), rex found, claude found');
  assert.equal(
    pingText({ version: '0.1.0', rex: false, claude: false }),
    'Bridge OK (v0.1.0), rex not found (install rex, then run "just install" again), claude not found (install claude, then run "just install" again)',
  );
});
