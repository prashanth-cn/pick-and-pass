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

test('L2: spawn, execFile, spawnSync, execFileSync and fork calls appear only in bridge/run.mjs', () => {
  for (const f of files(BRIDGE)) {
    if (f.endsWith('/bridge/run.mjs')) continue;
    const src = readFileSync(f, 'utf8');
    assert.ok(!/\b(spawn|execFile|spawnSync|execFileSync|fork)\s*\(/.test(src), `${f} calls a child_process spawner`);
  }
});

const MOD = new URL('../../mod/', import.meta.url).pathname;

test('L1: the mod reaches only $.fs, $.clock, $.env, $.session, $.prompt', () => {
  const allowed = new Set(['fs', 'clock', 'env', 'session', 'prompt']);
  for (const f of files(MOD)) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\$\.(\w+)/g)) {
      assert.ok(allowed.has(m[1]), `${f} uses disallowed $.${m[1]}`);
    }
    for (const bad of [
      /\$\.session\.send/,
      /^\s*import\b/m,
      /\bimport\s*\(/,
      /\brequire\s*\(/,
      /\bfetch\s*\(/,
      /\bWebSocket\b/,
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

// A bare dynamic import on any line (`return import('pkg')`, `x = import("pkg")`): not preceded by `.` or a word
// character, so `ObjC.import('AppKit')` in the JXA text is skipped.
export const dynamicImports = (src) =>
  src.split('\n').flatMap((line) => [...line.matchAll(/(?<![.\w])import\s*\(\s*['"]([^'"]+)['"]/g)]);

// The specifiers of a source file that are neither `node:` nor relative.
// import … from '…', import '…', export … from '…', require('…') and any bare import('…') (dynamicImports).
export function outsideSpecs(src) {
  const specs = [
    ...src.matchAll(/^(?:import|export)\s[^;'"]*?\bfrom\s+['"]([^'"]+)['"]/gm),
    ...src.matchAll(/^import\s+['"]([^'"]+)['"]/gm),
    ...src.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]/g),
    ...dynamicImports(src),
  ].map((m) => m[1]);
  return { specs, bad: specs.filter((x) => !(x.startsWith('node:') || x.startsWith('./') || x.startsWith('../'))) };
}

test('deps-a: package.json has no "dependencies"; every bridge import is node: or relative', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.ok(!('dependencies' in pkg), 'package.json has "dependencies"');
  const bad = [];
  for (const f of files(BRIDGE)) {
    const src = readFileSync(f, 'utf8');
    const { specs, bad: outside } = outsideSpecs(src);
    assert.ok(specs.length > 0 || !/\bfrom\s+['"]/.test(src), `${f}: no imports parsed`);
    bad.push(...outside.map((x) => `${f}: ${x}`));
  }
  assert.deepEqual(bad, []);
});

test('deps-a: a bare dynamic import of a package is caught; node: and relative ones and ObjC.import are not', () => {
  assert.deepEqual(outsideSpecs("async function f() {\n  return import('pkg');\n}").bad, ['pkg']);
  assert.deepEqual(outsideSpecs("const x = (await import('left-pad')).y;").bad, ['left-pad']);
  assert.deepEqual(outsideSpecs('const m = import( "pkg" );').bad, ['pkg']);
  assert.deepEqual(outsideSpecs("const a = await import('node:fs'); const b = import('./x.mjs');").bad, []);
  assert.deepEqual(outsideSpecs("ObjC.import('AppKit'); reimport('x'); a.import('y')").specs, []);
});
