import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { crc32, inflateRawSync } from 'node:zlib';
import { buildPackage, readTree } from '../../scripts/package.mjs';
import { zipFiles } from '../../scripts/zip.mjs';

const REPO = join(import.meta.dirname, '..', '..');

// A small zip reader: walks the central directory, inflates each entry and checks its crc32 and sizes.
function unzip(buf) {
  const end = buf.length - 22;
  assert.equal(buf.readUInt32LE(end), 0x06054b50);
  const n = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const out = {};
  for (let i = 0; i < n; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const [crc, packed, size] = [buf.readUInt32LE(p + 16), buf.readUInt32LE(p + 20), buf.readUInt32LE(p + 24)];
    const [nameLen, extraLen, commentLen] = [
      buf.readUInt16LE(p + 28),
      buf.readUInt16LE(p + 30),
      buf.readUInt16LE(p + 32),
    ];
    const at = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    assert.equal(buf.readUInt32LE(at), 0x04034b50);
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    const data = inflateRawSync(buf.subarray(start, start + packed));
    assert.equal(data.length, size, name);
    assert.equal(crc32(data), crc, name);
    out[name] = data;
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

test('pkg-a: zipFiles round trip (every entry inflates with the right crc32 and bytes)', () => {
  const entries = [
    { name: 'b/two.txt', data: Buffer.from('two '.repeat(500)) },
    { name: 'a.txt', data: Buffer.from('héllo') },
    { name: 'empty', data: Buffer.alloc(0) },
    { name: 'bin.dat', data: Buffer.from([0, 255, 1, 254, 2, 0, 0, 7]) },
  ];
  const got = unzip(zipFiles(entries));
  assert.deepEqual(Object.keys(got), ['a.txt', 'b/two.txt', 'bin.dat', 'empty']);
  for (const e of entries) assert.deepEqual(got[e.name], e.data);
});

test('pkg-a2: zipFiles refuses names that escape or are absolute, and duplicates', () => {
  const one = (name) => () => zipFiles([{ name, data: Buffer.from('x') }]);
  for (const name of ['../x', 'a/../x', '/etc/passwd', 'a\\b', './x', 'a//b', '', 'a/'])
    assert.throws(one(name), /bad zip/, name);
  assert.throws(
    () =>
      zipFiles([
        { name: 'a', data: Buffer.from('') },
        { name: 'a', data: Buffer.from('') },
      ]),
    /duplicate/,
  );
});

test('pkg-b: the packaged manifest has no key and the same permissions', () => {
  const real = JSON.parse(readFileSync(join(REPO, 'extension/manifest.json'), 'utf8'));
  assert.ok(real.key, 'the source manifest keeps its key');
  const { file, zip } = buildPackage(REPO);
  assert.equal(file, `dist/pick-to-claude-${real.version}.zip`);
  const packed = JSON.parse(unzip(zip)['manifest.json'].toString('utf8'));
  assert.equal('key' in packed, false);
  assert.deepEqual(packed, Object.fromEntries(Object.entries(real).filter(([k]) => k !== 'key')));
  assert.deepEqual(packed.permissions, real.permissions);
});

test('pkg-c: every file under extension/ is in the zip; dotfiles, symlinks and outside files are not', () => {
  const walk = (dir, pre = '') =>
    readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
      d.isDirectory() ? walk(join(dir, d.name), `${pre}${d.name}/`) : [`${pre}${d.name}`],
    );
  const want = walk(join(REPO, 'extension')).filter((n) => !n.split('/').some((p) => p.startsWith('.')));
  const got = Object.keys(unzip(buildPackage(REPO).zip));
  assert.deepEqual(got, [...want].sort());
  assert.ok(got.includes('manifest.json') && got.includes('sw.js'));

  const root = mkdtempSync(join(tmpdir(), 'p2c-pkg-'));
  const ext = join(root, 'extension');
  mkdirSync(join(ext, 'lib'), { recursive: true });
  mkdirSync(join(ext, '.git'));
  writeFileSync(join(ext, 'manifest.json'), '{"version":"1.2.3","key":"k"}');
  writeFileSync(join(ext, 'lib', 'a.js'), 'a');
  writeFileSync(join(ext, '.DS_Store'), 'junk');
  writeFileSync(join(ext, '.git', 'config'), 'junk');
  writeFileSync(join(root, 'secret.txt'), 'outside');
  symlinkSync(join(root, 'secret.txt'), join(ext, 'link.txt'));
  symlinkSync(root, join(ext, 'linkdir'));
  assert.deepEqual(
    readTree(ext).map((f) => f.name),
    ['lib/a.js', 'manifest.json'],
  );
  const pkg = buildPackage(root);
  assert.equal(pkg.file, 'dist/pick-to-claude-1.2.3.zip');
  assert.deepEqual(Object.keys(unzip(pkg.zip)), ['lib/a.js', 'manifest.json']);
});

test('pkg-d: the same input gives byte-identical zips', () => {
  assert.ok(buildPackage(REPO).zip.equals(buildPackage(REPO).zip));
  const a = [
    { name: 'x', data: Buffer.from('1') },
    { name: 'y', data: Buffer.from('2') },
  ];
  assert.ok(zipFiles(a).equals(zipFiles([...a].reverse())));
  const zip = zipFiles(a);
  assert.equal(zip.readUInt16LE(10), 0, 'DOS time 00:00');
  assert.equal(zip.readUInt16LE(12), 0x21, 'DOS date 1980-01-01');
});
