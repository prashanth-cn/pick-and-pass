import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const { guardImage, STYLE_PROPS } = createRequire(import.meta.url)('../../extension/lib/capture.js');

test('guardImage keeps an image that fits and replaces one that would pass the limit', () => {
  const img = { url: 'u', mime: 'image/png', base64: 'A'.repeat(100) };
  assert.equal(guardImage(img, 50, 200), img);
  assert.equal(guardImage(img, 100, 200), img);
  assert.deepEqual(guardImage(img, 101, 200), { url: 'u', error: 'the image is too large to send to the bridge' });
});

test('guardImage leaves a missing image and an error record alone', () => {
  assert.equal(guardImage(undefined, 1e9, 10), undefined);
  const err = { url: 'u', error: 'e' };
  assert.equal(guardImage(err, 1e9, 10), err);
});

test('the default limit is below the 64 MiB native message limit', () => {
  const big = { url: 'u', mime: 'image/png', base64: 'A'.repeat(14_000_000) };
  assert.equal(guardImage(big, 40_000_000), big);
  assert.ok(guardImage(big, 54_000_000).error);
});

test('there are at most 40 style properties, so the bridge accepts them', () => {
  assert.ok(STYLE_PROPS.length <= 40);
});
