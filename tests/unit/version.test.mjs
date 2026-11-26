import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { bump, VERSION_FILES } from '../../scripts/bump.mjs';

const REPO = join(import.meta.dirname, '..', '..');
const json = (root, f) => JSON.parse(readFileSync(join(root, f), 'utf8'));
const versions = (root) => [
  json(root, 'extension/manifest.json').version,
  json(root, 'mod/.claude-plugin/plugin.json').version,
  json(root, '.claude-plugin/marketplace.json').plugins[0].version,
  json(root, 'package.json').version,
];

test('ver-a: manifest, plugin.json, marketplace and package.json versions are equal', () => {
  const v = versions(REPO);
  assert.equal(new Set(v).size, 1, v.join(' '));
  assert.match(v[0], /^\d+\.\d+\.\d+$/);
});

test('ver-b: bump on a temp copy writes all four; "1.2" is refused', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'p2c-bump-'));
  for (const f of VERSION_FILES) {
    mkdirSync(dirname(join(tmp, f)), { recursive: true });
    cpSync(join(REPO, f), join(tmp, f));
  }
  assert.throws(() => bump(tmp, '1.2'), /not a version/);
  assert.throws(() => bump(tmp, '1.2.3-beta'), /not a version/);
  for (const bad of ['01.2.3', '1.02.3', '1.2.03', '00.0.0']) assert.throws(() => bump(tmp, bad), /not a version/, bad);
  assert.deepEqual(versions(tmp), versions(REPO));
  assert.deepEqual(bump(tmp, '1.2.3'), VERSION_FILES);
  assert.deepEqual(versions(tmp), ['1.2.3', '1.2.3', '1.2.3', '1.2.3']);
});

test('ver-c: a file with no version line fails the bump and leaves every file as it was', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'p2c-bump-'));
  for (const f of VERSION_FILES) {
    mkdirSync(dirname(join(tmp, f)), { recursive: true });
    cpSync(join(REPO, f), join(tmp, f));
  }
  const last = VERSION_FILES.at(-1);
  writeFileSync(join(tmp, last), '{}\n');
  const before = VERSION_FILES.map((f) => readFileSync(join(tmp, f)));
  assert.throws(() => bump(tmp, '9.9.9'), new RegExp(`${last} has no "version" line`));
  for (const [i, f] of VERSION_FILES.entries()) assert.deepEqual(readFileSync(join(tmp, f)), before[i], f);
});
