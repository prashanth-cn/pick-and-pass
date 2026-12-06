import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allHostDirs } from './browsers.mjs';
import { claudeUsable } from './claude-bin.mjs';
import { APP_DIR, loadConfig } from './config.mjs';
import {
  modNotRemovedText,
  removeLegacy,
  uninstallHost,
  uninstallLegacyRename,
  uninstallMod,
  uninstallSummary,
  unregisterWin,
} from './install.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));

export async function runUninstall() {
  // Read the claude path before the installed config.json goes.
  const claude = loadConfig(process.env, join(APP_DIR, 'bridge')).bins.claude;
  const modRemoved = claudeUsable(claude) && (await uninstallMod({ claude }));
  const nmhs = process.platform === 'win32' ? [] : allHostDirs().map((t) => t.dir);
  if (process.platform === 'win32') {
    await unregisterWin();
    uninstallHost({ base: APP_DIR });
  } else uninstallHost({ base: APP_DIR, nmhs });
  await uninstallLegacyRename({ base: APP_DIR, nmhs, claude: claudeUsable(claude) ? claude : null });
  removeLegacy(REPO);
  if (!modRemoved) {
    console.log(modNotRemovedText());
  }
  console.log(uninstallSummary(modRemoved));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runUninstall().catch((err) => {
    console.error(`Uninstall failed: ${err.message}`);
    process.exit(1);
  });
}
