// Sets one version in the extension manifest, the plugin, the marketplace and package.json.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSION_FILES = [
  'extension/manifest.json',
  'mod/.claude-plugin/plugin.json',
  '.claude-plugin/marketplace.json',
  'package.json',
];

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const KEY = /^(\s*"version"\s*:\s*")[^"]*(")/m;

// Writes version into every file under root; throws before writing anything when it is not x.y.z or a file has no version line.
export function bump(root, version) {
  if (!SEMVER.test(String(version))) throw new Error(`"${version}" is not a version like 1.2.3`);
  const next = VERSION_FILES.map((f) => {
    const text = readFileSync(join(root, f), 'utf8');
    if (!KEY.test(text)) throw new Error(`${f} has no "version" line`);
    return [f, text.replace(KEY, `$1${version}$2`)];
  });
  for (const [f, text] of next) writeFileSync(join(root, f), text);
  return VERSION_FILES;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const root = join(import.meta.dirname, '..');
    const [version] = process.argv.slice(2);
    for (const f of bump(root, version)) console.log(`${f}: ${version}`);
  } catch (err) {
    console.error(`bump: ${err.message}`);
    process.exit(1);
  }
}
