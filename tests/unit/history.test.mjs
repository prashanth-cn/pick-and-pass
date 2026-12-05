import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const { sendStatus, storedPick, pickBytes, pruneSelect, restagePick } = createRequire(import.meta.url)(
  '../../extension/lib/history.js',
);

const NOW = Date.UTC(2026, 10, 27, 12);
const H = 3_600_000;
const D = 24 * H;

test('hist-a: sendStatus for each case', () => {
  const unconfirmed = 'That Claude Code session did not confirm the message. It may still arrive.';
  assert.equal(sendStatus('mod', { ok: true }), 'delivered');
  assert.equal(sendStatus('mod', { ok: true, queued: true }), 'queued');
  assert.equal(sendStatus('rex-pane', { ok: true }), 'sent');
  assert.equal(sendStatus('new-session', { ok: true }), 'sent');
  assert.equal(sendStatus('desktop', { ok: true }), 'sent');
  assert.equal(sendStatus('mod', undefined, unconfirmed), 'unconfirmed');
  assert.equal(sendStatus('mod', undefined, 'Failed: the session ended'), 'failed');
  assert.equal(sendStatus('rex-pane', undefined, 'Failed: blocked'), 'failed');
  assert.equal(sendStatus('mod', { ok: true }, ''), 'failed');
});

test('hist-b: storedPick drops a big image', () => {
  const small = { url: 'https://a.test/', image: { url: 'u', base64: 'x'.repeat(2_000_000) } };
  assert.equal(storedPick(small), small);
  const big = { url: 'https://a.test/', html: '<p>', image: { url: 'u', base64: 'x'.repeat(2_000_001) } };
  const kept = storedPick(big);
  assert.deepEqual(kept.image, { url: 'u', error: 'not kept in history (larger than 2 MB)' });
  assert.equal(kept.html, '<p>');
  assert.equal(big.image.base64.length, 2_000_001, 'the input is not changed');
  assert.deepEqual(storedPick({ url: 'x' }), { url: 'x' });
});

test('hist-c: pruneSelect by days, by count, by bytes, and orphan picks', () => {
  const opts = { now: NOW, days: 30, max: 500, maxBytes: 200e6 };
  const send = (id, ageMs, pickId) => ({ id, t: NOW - ageMs, pickId });
  const pick = (pickId, ageMs, bytes = 10) => ({ pickId, t: NOW - ageMs, bytes });

  // days: a send of 31 days goes, and its pick with it; a send of 29 days stays
  assert.deepEqual(
    pruneSelect([send(1, 31 * D, 'a'), send(2, 29 * D, 'b')], [pick('a', 31 * D), pick('b', 29 * D)], opts),
    {
      sendIds: [1],
      pickIds: ['a'],
    },
  );

  // count: the oldest beyond max go, oldest first
  const many = [4, 1, 3, 2].map((i) => send(i, i * H, `p${i}`));
  const manyPicks = [1, 2, 3, 4].map((i) => pick(`p${i}`, i * H));
  assert.deepEqual(pruneSelect(many, manyPicks, { ...opts, max: 2 }), { sendIds: [4, 3], pickIds: ['p3', 'p4'] });

  // bytes: oldest sends go until the picks left fit
  const sends = [send(1, 5 * H, 'a'), send(2, 4 * H, 'b'), send(3, 3 * H, 'c')];
  const picks = [pick('a', 5 * H, 60), pick('b', 4 * H, 60), pick('c', 3 * H, 60)];
  assert.deepEqual(pruneSelect(sends, picks, { ...opts, maxBytes: 100 }), { sendIds: [1, 2], pickIds: ['a', 'b'] });
  assert.deepEqual(pruneSelect(sends, picks, { ...opts, maxBytes: 180 }), { sendIds: [], pickIds: [] });
  assert.deepEqual(pruneSelect(sends, picks, { ...opts, maxBytes: 0 }).sendIds, [1, 2, 3]);

  // two sends of one pick: the pick stays until the last of them goes
  const twice = [send(1, 5 * H, 'a'), send(2, 4 * H, 'a'), send(3, 3 * H, 'c')];
  const twicePicks = [pick('a', 6 * H, 60), pick('c', 3 * H, 60)];
  assert.deepEqual(pruneSelect(twice, twicePicks, { ...opts, maxBytes: 100 }), { sendIds: [1, 2], pickIds: ['a'] });

  // orphans: a pick no send refers to goes after 1 h, and not before
  assert.deepEqual(pruneSelect([], [pick('old', 2 * H), pick('fresh', H / 2)], opts), {
    sendIds: [],
    pickIds: ['old'],
  });
  // a fresh orphan still counts toward the byte cap
  assert.deepEqual(
    pruneSelect([send(1, 2 * H, 'a')], [pick('a', 2 * H, 60), pick('fresh', H / 2, 60)], { ...opts, maxBytes: 100 }),
    { sendIds: [1], pickIds: ['a'] },
  );
  // SR6 (Ext-M1): fresh sends (< 1 h) exceeding maxBytes evict only the oldest sends and their picks, not all history
  const freshSends = [send(1, 30 * 60e3, 'a'), send(2, 20 * 60e3, 'b'), send(3, 10 * 60e3, 'c')];
  const freshPicks = [pick('a', 30 * 60e3, 60), pick('b', 20 * 60e3, 60), pick('c', 10 * 60e3, 60)];
  assert.deepEqual(pruneSelect(freshSends, freshPicks, { ...opts, maxBytes: 100 }), {
    sendIds: [1, 2],
    pickIds: ['a', 'b'],
  });
});

test('hist-h: README and privacy policy state what history keeps', () => {
  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  const privacy = readFileSync(new URL('../../docs/privacy.md', import.meta.url), 'utf8');
  assert.match(readme, /local browser history \(IndexedDB\) is optional and deletable anytime/i);
  assert.ok(readme.includes('docs/privacy.md'));
  assert.ok(
    privacy.includes(
      'It is kept for 30 days by default (you can set 1 to 365), at most 500 sends and 200 MB. You can turn history off on the options page and delete entries on the history page.',
    ),
  );
});

test('hist-k: pickBytes counts what is stored, so a dropped image weighs nothing', () => {
  const big = { shotPng: 'abc', html: 'hh', text: 't', styles: { a: 1 }, image: { base64: 'x'.repeat(2_000_001) } };
  assert.equal(pickBytes(big, 'thumb'), 3 + 2 + 1 + JSON.stringify({ a: 1 }).length + 2_000_001 + 5);
  assert.equal(pickBytes(storedPick(big), 'thumb'), 3 + 2 + 1 + JSON.stringify({ a: 1 }).length + 5);
  assert.equal(pickBytes(undefined, undefined), 2);
});

test('resend-u1: a pick open in a prompt is not pruned however old, and goes once the prompt is closed', () => {
  const opts = { now: NOW, days: 30, max: 500, maxBytes: 200e6 };
  const picks = [{ pickId: 'open', t: NOW - 5 * H, bytes: 10 }];
  assert.deepEqual(pruneSelect([], picks, opts).pickIds, ['open']);
  assert.deepEqual(pruneSelect([], picks, { ...opts, pinned: ['open'] }), { sendIds: [], pickIds: [] });
  assert.deepEqual(pruneSelect([], picks, { ...opts, pinned: ['other'] }).pickIds, ['open']);
});

test('resend-u2: restagePick keeps the known fields, cleans the scene and guards the image', () => {
  const cleanScene = (s) =>
    s?.lib === 'd3' && typeof s.datum === 'string' ? { lib: 'd3', datum: s.datum.trim() } : undefined;
  const guardImage = (image, other) =>
    image.base64.length + other > 20 ? { url: image.url, error: 'too large' } : image;
  const stored = {
    url: 'https://a.test/',
    selector: 'p',
    shotPng: 'iVBO',
    files: { shot: '../../etc/passwd' },
    thumb: 'x',
    extra: '\x1b[201~',
    scene: { lib: 'd3', datum: ' \x1b[201~ ', evil: 1 },
    image: { url: 'u', base64: 'a'.repeat(30) },
  };
  const out = restagePick(stored, { cleanScene, guardImage });
  assert.deepEqual(Object.keys(out).sort(), ['image', 'scene', 'selector', 'shotPng', 'url']);
  assert.deepEqual(out.scene, { lib: 'd3', datum: '\x1b[201~' });
  assert.deepEqual(out.image, { url: 'u', error: 'too large' });
  assert.equal(restagePick({ ...stored, scene: { lib: 'nope' } }, { cleanScene, guardImage }).scene, undefined);
  assert.deepEqual(restagePick(undefined, { cleanScene, guardImage }), { shotPng: undefined });
});
