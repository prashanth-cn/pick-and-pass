import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const { cropRect, fitWithin } = createRequire(import.meta.url)('../../extension/lib/crop.js');

const viewport = { width: 1280, height: 800 };

test('device pixel ratio 2', () => {
  assert.deepEqual(
    cropRect({ rect: { x: 10, y: 20, width: 100, height: 50 }, viewport, image: { width: 2560, height: 1600 } }),
    { sx: 20, sy: 40, sw: 200, sh: 100, clipped: false, scale: 2 },
  );
});

test('browser zoom 2.5 with a fractional rect rounds outward', () => {
  const r = cropRect({
    rect: { x: 10.3, y: 20.3, width: 100.2, height: 50.2 },
    viewport,
    image: { width: 3200, height: 2000 },
  });
  assert.equal(r.scale, 2.5);
  assert.equal(r.sx, Math.floor(10.3 * 2.5));
  assert.equal(r.sy, Math.floor(20.3 * 2.5));
  assert.equal(r.sx + r.sw, Math.ceil(110.5 * 2.5));
  assert.equal(r.sy + r.sh, Math.ceil(70.5 * 2.5));
  assert.equal(r.clipped, false);
});

test('a rect above the top edge is clipped at 0', () => {
  const r = cropRect({
    rect: { x: 0, y: -30, width: 100, height: 100 },
    viewport,
    image: { width: 2560, height: 1600 },
  });
  assert.equal(r.sy, 0);
  assert.equal(r.sh, 140);
  assert.equal(r.clipped, true);
});

test('an element larger than the viewport gives the whole image, clipped', () => {
  const r = cropRect({
    rect: { x: -5, y: -5, width: 5000, height: 5000 },
    viewport,
    image: { width: 2560, height: 1600 },
  });
  assert.deepEqual(r, { sx: 0, sy: 0, sw: 2560, sh: 1600, clipped: true, scale: 2 });
});

test('an element off the screen throws', () => {
  assert.throws(
    () => cropRect({ rect: { x: 0, y: 900, width: 10, height: 10 }, viewport, image: { width: 2560, height: 1600 } }),
    /The element is not visible in the window/,
  );
});

test('fitWithin keeps the ratio and only shrinks', () => {
  assert.deepEqual(fitWithin(4000, 2000), { width: 2000, height: 1000 });
  assert.deepEqual(fitWithin(1000, 500), { width: 1000, height: 500 });
  assert.deepEqual(fitWithin(600, 1200, 320), { width: 160, height: 320 });
});
