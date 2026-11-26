import { realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeUsable } from './claude-bin.mjs';
import { loadConfig, NAME } from './config.mjs';
import { MOD_NAME, uninstallMod } from './install.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));

async function main() {
  // Read the claude path before config.json goes.
  const claude = loadConfig().bins.claude;
  const modRemoved = claudeUsable(claude) && (await uninstallMod({ claude }));
  rmSync(
    join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts', `${NAME}.json`),
    {
      force: true,
    },
  );
  rmSync(join(REPO, 'bridge', 'config.json'), { force: true });
  rmSync(join(REPO, 'bridge', 'host.sh'), { force: true });
  if (!modRemoved) {
    console.log(
      `Warning: the Claude Code mod was not removed. Run: claude plugin uninstall ${MOD_NAME}@${MOD_NAME} --scope user`,
    );
  }
  console.log(
    modRemoved
      ? 'Removed the native messaging host, bridge/config.json, bridge/host.sh and the Claude Code mod. Picks stay in ~/Library/Caches/pick-to-claude.'
      : 'Removed the native messaging host, bridge/config.json and bridge/host.sh. Picks stay in ~/Library/Caches/pick-to-claude.',
  );
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`Uninstall failed: ${err.message}`);
    process.exit(1);
  });
}
