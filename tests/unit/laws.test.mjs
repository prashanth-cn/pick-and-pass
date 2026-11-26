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

const MOD = new URL('../../mod/', import.meta.url).pathname;

test('L1: the mod reaches only $.fs, $.clock, $.env, $.session, $.prompt', () => {
  for (const f of files(MOD)) {
    const src = readFileSync(f, 'utf8');
    for (const bad of [
      /\$\.http/,
      /\$\.process/,
      /\$\.mcp/,
      /\$\.session\.send/,
      /\bimport\s*\(/,
      /\brequire\s*\(/,
      /node:/,
    ]) {
      assert.ok(!bad.test(src), `${f} matches ${bad}`);
    }
  }
});

test('L1: nothing in bridge/ or mod/ opens a socket', () => {
  for (const f of [...files(BRIDGE), ...files(MOD)]) {
    const src = readFileSync(f, 'utf8');
    for (const bad of [/node:net/, /node:http/, /node:https/, /node:dgram/, /createServer/]) {
      assert.ok(!bad.test(src), `${f} matches ${bad}`);
    }
  }
});

const EXT = new URL('../../extension/', import.meta.url).pathname;

test('L4: no innerHTML, outerHTML assignment, insertAdjacentHTML or document.write in extension/*.js', () => {
  const found = files(EXT).filter((f) =>
    /\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|document\.write/.test(readFileSync(f, 'utf8')),
  );
  assert.ok(files(EXT).some((f) => f.endsWith('/extension/history.js')));
  assert.deepEqual(found, []);
});

test('deps-a: package.json has no "dependencies"; every bridge import is node: or relative', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.ok(!('dependencies' in pkg), 'package.json has "dependencies"');
  const bad = [];
  for (const f of files(BRIDGE)) {
    const src = readFileSync(f, 'utf8');
    // Statements only (a string such as the JXA text may say import('AppKit')):
    // import … from '…', import '…', export … from '…', await import('…'), require('…').
    const specs = [
      ...src.matchAll(/^(?:import|export)\s[^;'"]*?\bfrom\s+['"]([^'"]+)['"]/gm),
      ...src.matchAll(/^import\s+['"]([^'"]+)['"]/gm),
      ...src.matchAll(/\b(?:await\s+import|require)\s*\(\s*['"]([^'"]+)['"]/g),
    ].map((m) => m[1]);
    assert.ok(specs.length > 0 || !/\bfrom\s+['"]/.test(src), `${f}: no imports parsed`);
    for (const spec of specs)
      if (!(spec.startsWith('node:') || spec.startsWith('./') || spec.startsWith('../'))) bad.push(`${f}: ${spec}`);
  }
  assert.deepEqual(bad, []);
});
