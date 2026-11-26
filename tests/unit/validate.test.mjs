import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateRequest } from '../../bridge/validate.mjs';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]).toString(
  'base64',
);
const ID = '20261126-101500-a1b2c3';
const BLOCK = 'block:00000000-0000-0000-0000-000000000001';
const SESSION = 'session:00000000-0000-0000-0000-000000000001';

const pick = (over = {}) => ({
  url: 'https://example.com/a?b=1',
  selector: '#card',
  tag: 'div',
  rect: { x: 1, y: 2, width: 3, height: 4 },
  viewport: { width: 1280, height: 720 },
  scale: 2,
  clipped: false,
  region: false,
  shotPng: PNG,
  ...over,
});
const send = (over = {}) => ({
  op: 'send',
  pickId: ID,
  prompt: 'hi',
  target: { kind: 'rex-pane', blockId: BLOCK, sessionId: SESSION },
  submit: true,
  ...over,
});
const rejects = (req, re) => assert.throws(() => validateRequest(req), re);

test('valid requests pass through unchanged', () => {
  for (const req of [
    { op: 'ping' },
    { op: 'targets' },
    { op: 'discard', pickId: ID },
    { op: 'stage', pick: pick() },
    send(),
  ]) {
    assert.equal(validateRequest(req), req);
  }
});

test('op and pickId rules', () => {
  rejects({ op: 'nope' }, /unknown op/);
  rejects(null, /object/);
  rejects({ op: 'discard', pickId: '../../etc' }, /pickId/);
  rejects(send({ pickId: '20261126-101500-ZZZZZZ' }), /pickId/);
});

test('prompt and target rules', () => {
  rejects(send({ prompt: '' }), /empty/);
  rejects(send({ prompt: 'x'.repeat(20001) }), /longer/);
  rejects(send({ target: { kind: 'tmux' } }), /kind/);
  rejects(send({ target: { kind: 'rex-pane', blockId: 'block:x', sessionId: SESSION } }), /blockId/);
  rejects(send({ target: { kind: 'rex-pane', blockId: BLOCK, sessionId: 'nope' } }), /sessionId/);
  rejects(send({ submit: 'yes' }), /submit/);
  assert.ok(validateRequest(send({ target: { kind: 'desktop' } })));
  assert.ok(validateRequest(send({ target: { kind: 'new-session', cwd: '~/projekts' } })));
});

test('a relative cwd is rejected', () => {
  rejects(send({ target: { kind: 'new-session', cwd: 'projekts/x' } }), /absolute/);
  rejects(send({ target: { kind: 'new-session', cwd: './x' } }), /absolute/);
});

test('pick rules', () => {
  rejects({ op: 'stage', pick: pick({ url: 'x'.repeat(4097) }) }, /url/);
  rejects({ op: 'stage', pick: pick({ url: 'not a url' }) }, /URL/);
  rejects({ op: 'stage', pick: pick({ selector: 'x'.repeat(2001) }) }, /selector/);
  rejects({ op: 'stage', pick: pick({ tag: 'x'.repeat(41) }) }, /tag/);
  rejects({ op: 'stage', pick: pick({ rect: { x: 1, y: 2, width: Number.NaN, height: 4 } }) }, /rect/);
  rejects({ op: 'stage', pick: pick({ viewport: { width: 1 } }) }, /viewport/);
  rejects({ op: 'stage', pick: pick({ scale: 0 }) }, /scale/);
  rejects({ op: 'stage', pick: pick({ clipped: 'no' }) }, /clipped/);
  rejects({ op: 'stage', pick: pick({ region: 1 }) }, /region/);
  rejects({ op: 'stage', pick: pick({ html: 'x'.repeat(60001) }) }, /html/);
  rejects({ op: 'stage', pick: pick({ text: 'x'.repeat(4001) }) }, /text/);
  rejects(
    { op: 'stage', pick: pick({ styles: Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`k${i}`, 'v'])) }) },
    /styles/,
  );
  assert.ok(
    validateRequest({
      op: 'stage',
      pick: pick({ html: '<p>', text: 't', styles: { color: 'red' }, image: { url: 'u', error: 'cors' } }),
    }),
  );
});

test('shotPng must be base64 with the PNG signature', () => {
  rejects({ op: 'stage', pick: pick({ shotPng: Buffer.from('GIF89a......').toString('base64') }) }, /not a PNG/);
  rejects({ op: 'stage', pick: pick({ shotPng: '***' }) }, /base64/);
});

test('error texts never echo the offending value', () => {
  try {
    validateRequest(send({ pickId: 'SECRET-VALUE' }));
  } catch (err) {
    assert.ok(!err.message.includes('SECRET-VALUE'));
  }
});
