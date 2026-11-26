import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const BRIDGE = new URL('../../bridge/', import.meta.url).pathname;
const files = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.m?js$/.test(e.name) ? [join(dir, e.name)] : [],
  );

test('L2: only bridge/run.mjs imports child_process', () => {
  for (const f of files(BRIDGE)) {
    const has = /child_process/.test(readFileSync(f, 'utf8'));
    assert.equal(has, f.endsWith('/bridge/run.mjs'), f);
  }
});

test('L2: no shell option and no exec( anywhere in bridge/', () => {
  for (const f of files(BRIDGE)) {
    const src = readFileSync(f, 'utf8');
    assert.ok(!/shell\s*:/.test(src), `${f} has shell:`);
    assert.ok(!/\bexec\s*\(/.test(src), `${f} has exec(`);
  }
});
