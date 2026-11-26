import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const { toBase64 } = createRequire(import.meta.url)('../../extension/lib/bytes.js');

test('toBase64 matches Buffer for small and large inputs', () => {
  for (const n of [0, 1, 2, 3, 100, 0x8000, 0x8000 + 7, 300_000]) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 31) % 256);
    assert.equal(toBase64(bytes.buffer), Buffer.from(bytes).toString('base64'), `length ${n}`);
  }
});
