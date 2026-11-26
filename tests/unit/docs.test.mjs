import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BROWSERS } from '../../bridge/browsers.mjs';
import { MIN_CLAUDE } from '../../bridge/config.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('extension/manifest.json'));
const pkg = JSON.parse(read('package.json'));

test('docs-a: README requirements match the sources', () => {
  const readme = read('README.md');
  const node = pkg.engines.node.replace(/^>=/, '');
  assert.ok(readme.includes(`Chrome ${manifest.minimum_chrome_version}`));
  assert.ok(readme.includes(`Node.js ${node}`));
  assert.ok(readme.includes(`Claude Code ${MIN_CLAUDE}`));
  assert.match(readme.match(/^\| OS \|.*$/m)?.[0] ?? '', /macOS only/);
});

test('docs-b: LICENSE is MIT and package.json says so', () => {
  const license = read('LICENSE');
  assert.match(license, /^MIT License/);
  assert.ok(license.includes('Copyright (c) 2026 prashanth-cn'));
  assert.equal(pkg.license, 'MIT');
});

test('docs-c: every recipe CONTRIBUTING names exists in the justfile', () => {
  const justfile = read('justfile');
  const names = [...read('CONTRIBUTING.md').matchAll(/`just ([a-z][a-z0-9-]*)[^`]*`/g)].map((m) => m[1]);
  assert.ok(names.length >= 10);
  for (const name of names) assert.match(justfile, new RegExp(`^${name}\\b.*:`, 'm'), `just ${name}`);
  const recipes = [...justfile.matchAll(/^([a-z][a-z0-9-]*)\b[^:=\n]*:(?!=)/gm)].map((m) => m[1]);
  assert.ok(recipes.length >= 10);
  const doc = read('CONTRIBUTING.md');
  for (const name of recipes)
    assert.match(doc, new RegExp(`^- \`just ${name}\`: `, 'm'), `CONTRIBUTING bullet for just ${name}`);
});

test('docs-br: README names every browser id and --browser', () => {
  const readme = read('README.md');
  for (const b of BROWSERS) assert.ok(readme.includes(b.name), b.name);
  assert.ok(readme.includes('--browser'));
});
