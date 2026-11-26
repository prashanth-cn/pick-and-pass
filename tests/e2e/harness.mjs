import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { extensionId as idFromKey } from '../../bridge/extension-id.mjs';

const SRC = new URL('../../extension/', import.meta.url).pathname;

// Loads a temp copy of extension/ with host_permissions added (automation cannot press the shortcut
// that grants activeTab). The shipped manifest stays untouched.
export async function launchWithExtension({ env = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'p2c-e2e-'));
  const extDir = join(root, 'extension');
  const userDataDir = join(root, 'profile');
  cpSync(SRC, extDir, { recursive: true });
  const manifestPath = join(extDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.host_permissions = ['<all_urls>'];
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    deviceScaleFactor: 2,
    env: { ...process.env, ...env },
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
  });
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  return {
    context,
    sw,
    extensionId: idFromKey(manifest.key),
    userDataDir,
    close: async () => {
      await context.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
