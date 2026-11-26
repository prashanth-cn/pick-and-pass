import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../../extension/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', root), 'utf8'));

test('icons-a: manifest icons exist and each PNG IHDR is s x s', () => {
  assert.deepEqual(Object.keys(manifest.icons ?? {}), ['16', '32', '48', '128']);
  for (const [size, file] of Object.entries(manifest.icons)) {
    const url = new URL(file, root);
    assert.ok(existsSync(url), `${file} exists`);
    const b = readFileSync(url);
    assert.equal(b.subarray(1, 4).toString('latin1'), 'PNG');
    assert.equal(b.subarray(12, 16).toString('latin1'), 'IHDR');
    assert.equal(b.readUInt32BE(16), Number(size), `${file} width`);
    assert.equal(b.readUInt32BE(20), Number(size), `${file} height`);
  }
});

test('icons-b: action.default_icon names 16 and 32', () => {
  assert.deepEqual(manifest.action?.default_icon, { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png' });
  for (const f of Object.values(manifest.action.default_icon)) assert.ok(existsSync(new URL(f, root)));
});
