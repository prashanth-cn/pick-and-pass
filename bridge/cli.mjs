#!/usr/bin/env node
// CLI entry point for `npx pick-and-pass <install|uninstall>` (zero dependencies).
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInstall } from './install.mjs';
import { runUninstall } from './uninstall.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');

export function packageVersion(repo = REPO) {
  return JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version;
}

export function helpText(version = packageVersion()) {
  return [
    `pick-and-pass ${version} — local native messaging bridge installer`,
    '',
    'Usage:',
    '  npx pick-and-pass install [options]',
    '  npx pick-and-pass uninstall',
    '',
    'Install options:',
    '  --browser <list>       Register specific browsers (e.g. chrome,brave,edge)',
    '  --configure-claude     Add the cache Read(...) permission to ~/.claude/settings.json',
    '  --extension-id <id>    Include an extra 32-character Chrome extension ID',
    '  -h, --help             Show this help text',
    '  -v, --version          Print version',
  ].join('\n');
}

export function parseCli(argv) {
  const [first, ...rest] = argv;
  if (!first || first === '-h' || first === '--help' || first === 'help') return { cmd: 'help', args: [] };
  if (first === '-v' || first === '--version' || first === 'version') return { cmd: 'version', args: [] };
  if (first === 'install') {
    if (rest.includes('-h') || rest.includes('--help')) return { cmd: 'help', args: [] };
    return { cmd: 'install', args: rest };
  }
  if (first === 'uninstall') {
    if (rest.includes('-h') || rest.includes('--help')) return { cmd: 'help', args: [] };
    return { cmd: 'uninstall', args: rest };
  }
  throw new Error(`Unknown command "${first}". Run "pick-and-pass --help" for usage.`);
}

async function main() {
  const { cmd, args } = parseCli(process.argv.slice(2));
  if (cmd === 'help') return console.log(helpText());
  if (cmd === 'version') return console.log(packageVersion());
  if (cmd === 'install') return runInstall(args);
  if (cmd === 'uninstall') return runUninstall(args);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
