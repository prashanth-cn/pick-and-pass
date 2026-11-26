import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allHostDirs } from './browsers.mjs';
import { claudeUsable } from './claude-bin.mjs';
import { APP_DIR, loadConfig } from './config.mjs';
import { MOD_NAME, removeLegacy, uninstallHost, uninstallMod, uninstallSummary, unregisterWin } from './install.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));

async function main() {
  // Read the claude path before the installed config.json goes.
  const claude = loadConfig(process.env, join(APP_DIR, 'bridge')).bins.claude;
  const modRemoved = claudeUsable(claude) && (await uninstallMod({ claude }));
  if (process.platform === 'win32') {
    await unregisterWin();
    uninstallHost({ base: APP_DIR });
  } else uninstallHost({ base: APP_DIR, nmhs: allHostDirs().map((t) => t.dir) });
  removeLegacy(REPO);
  if (!modRemoved) {
    console.log(
      `Warning: the Claude Code mod was not removed. Run: claude plugin uninstall ${MOD_NAME}@${MOD_NAME} --scope user`,
    );
  }
  console.log(uninstallSummary(modRemoved));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`Uninstall failed: ${err.message}`);
    process.exit(1);
  });
}
