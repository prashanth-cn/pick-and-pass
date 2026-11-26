import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const { placeNear, clampPos, anchorOf, fromAnchor } = createRequire(import.meta.url)('../../extension/lib/place.js');

const view = { width: 1000, height: 700 };
const size = { width: 400, height: 312 };

test('place-a: placeNear matches the old placeFrame cases', () => {
  // below the pick, left edge on the pick's
  assert.deepEqual(placeNear({ left: 100, top: 120, bottom: 270 }, view, size), { left: 100, top: 278 });
  // no room below: above the pick
  assert.deepEqual(placeNear({ left: 100, top: 500, bottom: 650 }, view, size), { left: 100, top: 180 });
  // clamped 8 px from every edge
  assert.deepEqual(placeNear({ left: 900, top: 0, bottom: 20 }, view, size), { left: 592, top: 28 });
  assert.deepEqual(placeNear({ left: -50, top: 0, bottom: 690 }, view, size), { left: 8, top: 8 });
});

test('place-b: clampPos keeps the box inside, and a small viewport gives gap,gap', () => {
  assert.deepEqual(clampPos({ left: -30, top: 9999 }, view, size), { left: 8, top: 380 });
  assert.deepEqual(clampPos({ left: 9999, top: -5 }, view, size), { left: 592, top: 8 });
  assert.deepEqual(clampPos({ left: 50, top: 60 }, view, size), { left: 50, top: 60 });
  assert.deepEqual(clampPos({ left: 50, top: 60 }, { width: 300, height: 200 }, size), { left: 8, top: 8 });
});

test('place-c: anchorOf/fromAnchor round trip in the same viewport, and keep the right/bottom distance in a wider one', () => {
  for (const pos of [
    { left: 20, top: 30 },
    { left: 560, top: 350 },
    { left: 592, top: 8 },
    { left: 8, top: 380 },
  ]) {
    assert.deepEqual(fromAnchor(anchorOf(pos, view, size), view, size), pos);
  }
  const a = anchorOf({ left: 560, top: 350 }, view, size);
  assert.deepEqual(a, { h: 'right', x: 40, v: 'bottom', y: 38 });
  assert.deepEqual(fromAnchor(a, { width: 1400, height: 900 }, size), { left: 960, top: 550 });
  const b = anchorOf({ left: 20, top: 30 }, view, size);
  assert.deepEqual(fromAnchor(b, { width: 1400, height: 900 }, size), { left: 20, top: 30 });
});
