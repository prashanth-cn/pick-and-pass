import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const { createImageWaits } = createRequire(import.meta.url)('../../extension/lib/imagewait.js');

const IMAGE = { url: 'u', mime: 'image/png', base64: 'AAAA' };
const pending = Symbol('pending');
// 'pending' when p has not settled after a few ticks.
const settled = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r(pending), 30))]);

test('the image message of the pick resolves the wait', async () => {
  const waits = createImageWaits(1000);
  const p = waits.expect(1, 'tok', 'u');
  waits.deliver(1, 'tok', IMAGE);
  assert.equal(await p, IMAGE);
});

test('an image message with a wrong token, or from another tab, is ignored', async () => {
  const waits = createImageWaits(1000);
  const p = waits.expect(1, 'tok', 'u');
  waits.deliver(1, 'other', { url: 'u', mime: 'image/png', base64: 'ZZZZ' });
  waits.deliver(2, 'tok', { url: 'u', mime: 'image/png', base64: 'ZZZZ' });
  assert.equal(await settled(p), pending);
  waits.deliver(1, 'tok', IMAGE);
  assert.equal(await p, IMAGE);
});

test('a cancel (drop) resolves the wait at once with no image, long before the timeout', async () => {
  const waits = createImageWaits(60_000);
  const p = waits.expect(1, 'tok', 'u');
  waits.drop(1);
  assert.equal(await settled(p), undefined);
  waits.deliver(1, 'tok', IMAGE); // a late image after the cancel changes nothing
  assert.equal(await p, undefined);
});

test('the timeout records {url, error} with the exact error text', async () => {
  const waits = createImageWaits(20);
  assert.deepEqual(await waits.expect(1, 'tok', 'https://e.com/a.png'), {
    url: 'https://e.com/a.png',
    error: 'the image did not arrive in time',
  });
  waits.deliver(1, 'tok', IMAGE); // the wait is gone; a late message is ignored
});

test('a new pick in the same tab drops the earlier wait', async () => {
  const waits = createImageWaits(1000);
  const first = waits.expect(1, 'a', 'u');
  const second = waits.expect(1, 'b', 'u');
  assert.equal(await first, undefined);
  waits.deliver(1, 'a', IMAGE);
  assert.equal(await settled(second), pending);
  waits.deliver(1, 'b', IMAGE);
  assert.equal(await second, IMAGE);
});
