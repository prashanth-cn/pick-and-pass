// Builds dist/pick-to-claude-<version>.zip from extension/ for the Chrome Web Store and Edge Add-ons (no manifest key).
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipFiles } from './zip.mjs';

// Every regular file under dir as {name, data}: relative POSIX names. Dotfiles and dot folders (.DS_Store) and
// symlinks are skipped; a symlink is never followed, so nothing outside dir can get in.
export function readTree(dir, prefix = '') {
  const out = [];
  for (const entry of readdirSync(dir).sort()) {
    if (entry.startsWith('.')) continue;
    const path = join(dir, entry);
    const st = lstatSync(path);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) out.push(...readTree(path, `${prefix}${entry}/`));
    else if (st.isFile()) out.push({ name: `${prefix}${entry}`, data: readFileSync(path) });
  }
  return out;
}

// The store zip for the extension under root: { file: 'dist/pick-to-claude-<version>.zip', zip, count }.
export function buildPackage(root) {
  const files = readTree(join(root, 'extension'));
  const entry = files.find((f) => f.name === 'manifest.json');
  if (!entry) throw new Error('extension/manifest.json is missing');
  const manifest = JSON.parse(entry.data.toString('utf8'));
  if (!/^\d+\.\d+\.\d+$/.test(String(manifest.version))) throw new Error('the manifest version is not x.y.z');
  delete manifest.key; // the store assigns its own ID and rejects an uploaded key
  entry.data = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  return { file: `dist/pick-to-claude-${manifest.version}.zip`, zip: zipFiles(files), count: files.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const root = join(import.meta.dirname, '..');
    const { file, zip, count } = buildPackage(root);
    mkdirSync(join(root, 'dist'), { recursive: true });
    writeFileSync(join(root, file), zip);
    console.log(
      `Wrote ${file} (${count} files, ${(zip.length / 1024).toFixed(1)} KB). Upload it to the Chrome Web Store and Edge Add-ons.`,
    );
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
