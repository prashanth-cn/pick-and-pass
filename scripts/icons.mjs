// Render extension/icons/icon-<size>.png and mod/.claude-plugin/icon.png from the SVG sources.
// Usage:
//   node scripts/icons.mjs          Render all icon PNGs, validate them, and print a summary table.
//   node scripts/icons.mjs --check  Validate existing PNGs on disk without modifying them.
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ICONS_DIR = resolve(REPO_ROOT, 'extension/icons');
const MOD_ICON_MAX_BYTES = 2 * 1024 * 1024;

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const TARGETS = [
  ...[16, 32, 48, 128].map((size) => ({
    size,
    src: resolve(ICONS_DIR, size === 16 ? 'icon-16.svg' : 'icon.svg'),
    out: resolve(ICONS_DIR, `icon-${size}.png`),
  })),
  {
    size: 512,
    src: resolve(ICONS_DIR, 'icon.svg'),
    out: resolve(REPO_ROOT, 'mod/.claude-plugin/icon.png'),
    maxBytes: MOD_ICON_MAX_BYTES,
  },
];

export function validatePng(buf, expectedSize, { maxBytes } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 33) {
    throw new Error(`Invalid PNG buffer (length ${buf?.length ?? 0})`);
  }
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }
  if (buf.readUInt32BE(8) !== 13 || buf.subarray(12, 16).toString('ascii') !== 'IHDR') {
    throw new Error('Missing or malformed IHDR chunk');
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width !== expectedSize || height !== expectedSize) {
    throw new Error(`Expected ${expectedSize}x${expectedSize} PNG, got ${width}x${height}`);
  }
  const colorType = buf[25];
  if (colorType !== 6 && colorType !== 4) {
    throw new Error(`Expected PNG with alpha channel (color type 6 or 4), got ${colorType}`);
  }
  if (
    buf.readUInt32BE(buf.length - 12) !== 0 ||
    buf.subarray(buf.length - 8, buf.length - 4).toString('ascii') !== 'IEND'
  ) {
    throw new Error('Missing or malformed IEND chunk');
  }
  if (maxBytes !== undefined && buf.length >= maxBytes) {
    throw new Error(`PNG size ${buf.length} bytes exceeds limit of ${maxBytes} bytes`);
  }
  return { width, height, colorType, bytes: buf.length };
}

function writeAtomic(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(tmpPath, data);
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

function formatSummary(rows) {
  const pathHeader = 'Icon';
  const sizeHeader = 'Size';
  const bytesHeader = 'Bytes';
  const pathWidth = Math.max(pathHeader.length, ...rows.map((r) => r.path.length));
  const sizeWidth = Math.max(sizeHeader.length, ...rows.map((r) => r.size.length));
  const bytesWidth = Math.max(bytesHeader.length, ...rows.map((r) => r.bytes.length));
  const lines = [
    `${pathHeader.padEnd(pathWidth)}  ${sizeHeader.padStart(sizeWidth)}  ${bytesHeader.padStart(bytesWidth)}`,
    `${'-'.repeat(pathWidth)}  ${'-'.repeat(sizeWidth)}  ${'-'.repeat(bytesWidth)}`,
    ...rows.map((r) => `${r.path.padEnd(pathWidth)}  ${r.size.padStart(sizeWidth)}  ${r.bytes.padStart(bytesWidth)}`),
  ];
  return lines.join('\n');
}

function buildHtml(svgSource, size) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
html, body { margin: 0; padding: 0; width: ${size}px; height: ${size}px; overflow: hidden; background: transparent; }
svg { display: block; width: ${size}px; height: ${size}px; }
</style>
</head>
<body>${svgSource}</body>
</html>`;
}

export function checkIcons(targets = TARGETS) {
  const rows = [];
  const errors = [];
  for (const target of targets) {
    const rel = relative(REPO_ROOT, target.out);
    if (!existsSync(target.out)) {
      errors.push(`${rel}: file does not exist`);
      continue;
    }
    try {
      const buf = readFileSync(target.out);
      const info = validatePng(buf, target.size, { maxBytes: target.maxBytes });
      rows.push({ path: rel, size: `${info.width}x${info.height}`, bytes: info.bytes.toLocaleString('en-US') });
    } catch (err) {
      errors.push(`${rel}: ${err.message}`);
    }
  }
  return { ok: errors.length === 0, rows, errors };
}

export async function buildIcons(targets = TARGETS) {
  const { chromium } = await import('playwright');
  const rows = [];
  const browser = await chromium.launch();
  try {
    for (const target of targets) {
      const svgSource = readFileSync(target.src, 'utf8');
      const page = await browser.newPage({
        viewport: { width: target.size, height: target.size },
        deviceScaleFactor: 1,
      });
      try {
        await page.setContent(buildHtml(svgSource, target.size));
        const buf = await page.screenshot({ omitBackground: true, type: 'png' });
        const info = validatePng(buf, target.size, { maxBytes: target.maxBytes });
        writeAtomic(target.out, buf);
        rows.push({
          path: relative(REPO_ROOT, target.out),
          size: `${info.width}x${info.height}`,
          bytes: info.bytes.toLocaleString('en-US'),
        });
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  return rows;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--check') {
    const { ok, rows, errors } = checkIcons();
    if (rows.length > 0) console.log(formatSummary(rows));
    if (!ok) {
      for (const e of errors) console.error(`ERROR: ${e}`);
      process.exit(1);
    }
    return;
  }
  if (args.length > 0) {
    console.error('Usage: node scripts/icons.mjs [--check]');
    process.exit(1);
  }
  const rows = await buildIcons();
  console.log(formatSummary(rows));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
