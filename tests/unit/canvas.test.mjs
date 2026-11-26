import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const { canvasBox } = createRequire(import.meta.url)('../../extension/lib/canvas.js');

const base = {
  elRect: { x: 100, y: 100, width: 404, height: 204 }, // 400x200 css content, 2 px border
  border: { l: 2, t: 2, r: 2, b: 2 },
  backing: { width: 800, height: 400 },
  dpr: 2,
};

test('cv-a: 400x200 css canvas with an 800x400 backing and a 2 px border maps a css region to canvas px', () => {
  assert.deepEqual(canvasBox({ ...base, region: { x: 152, y: 152, width: 100, height: 75 } }), {
    width: 800,
    height: 400,
    cssWidth: 400,
    cssHeight: 200,
    dpr: 2,
    box: { x: 100, y: 100, width: 200, height: 150 },
  });
});

test('cv-b: the box is clamped to the backing size', () => {
  const r = canvasBox({ ...base, region: { x: 90, y: 90, width: 1000, height: 1000 } });
  assert.deepEqual(r.box, { x: 0, y: 0, width: 800, height: 400 });
});

test('css sizes are rounded to 2 decimals', () => {
  const r = canvasBox({
    ...base,
    elRect: { x: 0, y: 0, width: 100.126, height: 50 },
    border: { l: 0, t: 0, r: 0, b: 0 },
    region: { x: 0, y: 0, width: 10, height: 10 },
  });
  assert.equal(r.cssWidth, 100.13);
});
