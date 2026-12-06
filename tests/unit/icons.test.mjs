import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { validatePng } from '../../scripts/icons.mjs';

const repo = new URL('../../', import.meta.url);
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

test('icons-c: SVG sources exist, declare exact viewBox, and have no external URLs', () => {
  const sources = [
    ['icons/icon.svg', '0 0 128 128'],
    ['icons/icon-16.svg', '0 0 16 16'],
  ];
  for (const [file, viewBox] of sources) {
    const url = new URL(file, root);
    assert.ok(existsSync(url), `${file} exists`);
    const svg = readFileSync(url, 'utf8').trim();
    assert.match(svg, /^<svg\b[^>]*>[\s\S]*<\/svg>$/, `${file} is a valid <svg> document`);
    assert.ok(svg.includes(`viewBox="${viewBox}"`), `${file} declares viewBox="${viewBox}"`);
    const withoutXmlns = svg.replaceAll('xmlns="http://www.w3.org/2000/svg"', '');
    assert.doesNotMatch(withoutXmlns, /https?:\/\//i, `${file} has no external http/https references`);
  }
});

test('icons-d: mod/.claude-plugin/icon.png exists and is a valid 512x512 RGBA PNG under 2 MB', () => {
  const url = new URL('mod/.claude-plugin/icon.png', repo);
  assert.ok(existsSync(url), 'mod/.claude-plugin/icon.png exists');
  const buf = readFileSync(url);
  const info = validatePng(buf, 512, { maxBytes: 2 * 1024 * 1024 });
  assert.equal(info.width, 512);
  assert.equal(info.height, 512);
  assert.ok(info.bytes > 0 && info.bytes < 2 * 1024 * 1024);
});

test('icons-e: scripts/icons.mjs --check exits 0 and validatePng rejects invalid buffers', () => {
  const script = fileURLToPath(new URL('scripts/icons.mjs', repo));
  const out = execFileSync(process.execPath, [script, '--check'], { encoding: 'utf8' });
  assert.match(out, /extension\/icons\/icon-16\.png/);
  assert.match(out, /mod\/\.claude-plugin\/icon\.png/);

  const valid = readFileSync(new URL('icons/icon-16.png', root));
  assert.throws(() => validatePng(valid, 32), /Expected 32x32 PNG/);
  assert.throws(() => validatePng(valid, 16, { maxBytes: 10 }), /exceeds limit/);
  assert.throws(() => validatePng(Buffer.from('not-a-png'), 16), /Invalid PNG/);
});
