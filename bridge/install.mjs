import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAME } from './config.mjs';
import { extensionId } from './extension-id.mjs';
import { run } from './run.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');

export const nmhDir = () =>
  join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts');

export function hostManifest({ repo, id }) {
  return {
    name: NAME,
    description: 'pick-to-claude bridge',
    path: `${repo}/bridge/host.sh`,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${id}/`],
  };
}

export const hostScript = (node, repo) => `#!/bin/sh\nexec "${node}" "${repo}/bridge/host.mjs" "$@"\n`;

// Absolute path of a program as the login shell sees it, or null.
async function which(name) {
  const r = await run('/bin/zsh', ['-lc', `command -v ${name}`]);
  const path = r.stdout.trim().split('\n').pop();
  return r.code === 0 && path.startsWith('/') ? path : null;
}

async function main() {
  const manifest = JSON.parse(readFileSync(join(REPO, 'extension', 'manifest.json'), 'utf8'));
  const id = extensionId(manifest.key);
  const rex = await which('rex');
  const claude = await which('claude');
  if (!rex) console.log('Warning: rex not found. The Rex targets will report "rex not found".');
  if (!claude) console.log('Warning: claude not found. New sessions will not work.');
  const home = join(homedir(), 'Library', 'Caches', 'pick-to-claude');
  const config = { extensionId: id, home, retentionDays: 7, bins: { ...(rex && { rex }), ...(claude && { claude }) } };
  writeFileSync(join(REPO, 'bridge', 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  const hostSh = join(REPO, 'bridge', 'host.sh');
  writeFileSync(hostSh, hostScript(process.execPath, REPO));
  chmodSync(hostSh, 0o755);
  mkdirSync(nmhDir(), { recursive: true });
  writeFileSync(join(nmhDir(), `${NAME}.json`), `${JSON.stringify(hostManifest({ repo: REPO, id }), null, 2)}\n`);
  mkdirSync(join(home, 'picks'), { recursive: true, mode: 0o700 });
  console.log(`Installed the native messaging host for extension ${id}.`);
  console.log('Next steps:');
  console.log(`1. Open chrome://extensions, turn on Developer mode, choose "Load unpacked" and pick ${REPO}/extension`);
  console.log('2. Check the shortcut at chrome://extensions/shortcuts (default Alt+Shift+C)');
  console.log('3. Add this rule to ~/.claude/settings.json so Claude can read the picks:');
  console.log('   Read(~/Library/Caches/pick-to-claude/**)');
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`Install failed: ${err.message}`);
    process.exit(1);
  });
}
