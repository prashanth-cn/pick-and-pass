import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const { smartBox } = createRequire(import.meta.url)('../../extension/lib/segment.js');

// A white RGBA image of w x h; paint(x, y, [r, g, b]) colours single pixels.
function image(w, h) {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  const paint = (x, y, [r, g, b]) => {
    const i = (y * w + x) * 4;
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  };
  const fill = (x, y, bw, bh, c) => {
    for (let j = y; j < y + bh; j++) for (let i = x; i < x + bw; i++) paint(i, j, c);
  };
  return { img: { data, width: w, height: h }, paint, fill };
}
const BLUE = [20, 60, 220];

test('seg-a: a blue bar on white gives the bar box + 2', () => {
  const { img, fill } = image(100, 80);
  fill(30, 20, 40, 10, BLUE);
  assert.deepEqual(smartBox(img, { x: 40, y: 25 }), { x: 28, y: 18, width: 44, height: 14 });
});

test('seg-b: a seed 5 px off the bar snaps to it', () => {
  const { img, fill } = image(100, 80);
  fill(30, 20, 40, 10, BLUE);
  assert.deepEqual(smartBox(img, { x: 40, y: 35 }), { x: 28, y: 18, width: 44, height: 14 });
});

test('seg-c: a blank area gives null', () => {
  const { img } = image(100, 80);
  assert.equal(smartBox(img, { x: 50, y: 40 }), null);
});

test('seg-d: noise filling the image gives null (maxShare)', () => {
  const { img, fill } = image(60, 60);
  fill(2, 2, 56, 56, BLUE); // the edges stay white; the object is 87% of the image
  assert.equal(smartBox(img, { x: 30, y: 30 }), null);
});

test('seg-e: diagonal pixels join (8-connected)', () => {
  const { img, paint } = image(40, 40);
  for (let i = 0; i < 10; i++) paint(10 + i, 10 + i, BLUE);
  assert.deepEqual(smartBox(img, { x: 10, y: 10 }), { x: 8, y: 8, width: 14, height: 14 });
});

test('seg-f: an oversize image gives null', () => {
  const { img } = image(10, 10);
  assert.equal(smartBox({ ...img, width: 5000, height: 5000 }, { x: 1, y: 1 }), null);
  assert.equal(smartBox(img, { x: 1, y: 1 }, { maxPixels: 50 }), null);
});

test('a seed beyond the search radius gives null; a box clamps to the image', () => {
  const { img, fill } = image(100, 80);
  fill(0, 0, 10, 10, BLUE);
  assert.equal(smartBox(img, { x: 60, y: 60 }), null);
  assert.deepEqual(smartBox(img, { x: 5, y: 5 }), { x: 0, y: 0, width: 12, height: 12 });
});
