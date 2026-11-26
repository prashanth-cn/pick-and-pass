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

// The Claude Code mod: a folder marketplace (mod/) holding one plugin, both named like MOD_NAME.
export const MOD_NAME = 'pick-to-claude';

export const modInstallArgs = (repo) => [
  'plugin',
  'install',
  MOD_NAME,
  '--marketplace',
  `${repo}/mod`,
  '--scope',
  'user',
];

export const modUninstallArgs = () => [
  ['plugin', 'uninstall', `${MOD_NAME}@${MOD_NAME}`, '--scope', 'user'],
  ['plugin', 'marketplace', 'remove', MOD_NAME],
];

// Installs the mod at user scope through the injected run(); returns the lines to print.
export async function installMod({ claude, repo, runCmd = run }) {
  let r;
  try {
    r = await runCmd(claude, modInstallArgs(repo), { timeoutMs: 120000 });
  } catch (err) {
    r = { code: 1, stderr: err.message };
  }
  if (r.code === 0) {
    return [
      `Installed the Claude Code mod "${MOD_NAME}". New Claude Code sessions load it; in an open one run /reload-plugins.`,
      'Picks reach Claude Code as a message from the pick-to-claude plugin.',
    ];
  }
  const why = String(r.stderr ?? '')
    .trim()
    .slice(0, 300);
  return [
    `Warning: the Claude Code mod was not installed (${why}). To install it yourself: claude plugin install ${MOD_NAME} --marketplace ${repo}/mod --scope user`,
  ];
}

// Removes the mod and its marketplace through the injected run(); true when every command exited 0.
export async function uninstallMod({ claude, runCmd = run }) {
  let ok = true;
  for (const args of modUninstallArgs()) {
    try {
      ok = (await runCmd(claude, args, { timeoutMs: 60000 })).code === 0 && ok;
    } catch {
      ok = false;
    }
  }
  return ok;
}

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
  if (!claude) console.log('Warning: claude not found. New sessions and the Claude Code mod will not work.');
  const home = join(homedir(), 'Library', 'Caches', 'pick-to-claude');
  const config = { extensionId: id, home, retentionDays: 7, bins: { ...(rex && { rex }), ...(claude && { claude }) } };
  writeFileSync(join(REPO, 'bridge', 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  const hostSh = join(REPO, 'bridge', 'host.sh');
  writeFileSync(hostSh, hostScript(process.execPath, REPO));
  chmodSync(hostSh, 0o755);
  mkdirSync(nmhDir(), { recursive: true });
  writeFileSync(join(nmhDir(), `${NAME}.json`), `${JSON.stringify(hostManifest({ repo: REPO, id }), null, 2)}\n`);
  mkdirSync(join(home, 'picks'), { recursive: true, mode: 0o700 });
  mkdirSync(join(home, 'mod', 'sessions'), { recursive: true, mode: 0o700 });
  mkdirSync(join(home, 'mod', 'inbox'), { recursive: true, mode: 0o700 });
  console.log(`Installed the native messaging host for extension ${id}.`);
  if (claude) for (const line of await installMod({ claude, repo: REPO })) console.log(line);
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
