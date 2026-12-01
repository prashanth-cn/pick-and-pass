import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { extensionId as idFromKey } from '../../bridge/extension-id.mjs';

const NAME = 'com.pick_to_claude.bridge';
const BRIDGE = new URL('../../bridge/host.mjs', import.meta.url).pathname;
const SRC = new URL('../../extension/', import.meta.url).pathname;

// Loads a temp copy of extension/ with host_permissions added (automation cannot press the shortcut
// that grants activeTab). The shipped manifest stays untouched.
export async function launchWithExtension({ env: extraEnv = {}, headless = true, nmhDir } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'p2c-e2e-'));
  // A Mac with Claude desktop installed must not add the desktop entry to the other tests.
  // A Mac's own Terminal and iTerm2 must not show up in tests.
  const env = { P2C_DESKTOP_APP: '/nonexistent/Claude.app', P2C_APP_DIRS: '', ...extraEnv };
  const extDir = join(root, 'extension');
  const userDataDir = join(root, 'profile');
  cpSync(SRC, extDir, { recursive: true });
  const manifestPath = join(extDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.host_permissions = ['<all_urls>'];
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  // Native host: a temp host.sh running bridge/host.mjs with `env` exported, and its manifest where Chromium reads
  // it (<userDataDir>/NativeMessagingHosts unless nmhDir says otherwise).
  const id = idFromKey(manifest.key);
  const hostSh = join(root, 'host.sh');
  const exports = Object.entries(env).map(([k, v]) => `export ${k}='${String(v).replaceAll("'", "'\\''")}'\n`);
  writeFileSync(hostSh, `#!/bin/sh\n${exports.join('')}exec "${process.execPath}" "${BRIDGE}" "$@"\n`, { mode: 0o700 });
  chmodSync(hostSh, 0o700);
  const hostDir = nmhDir ?? join(userDataDir, 'NativeMessagingHosts');
  mkdirSync(hostDir, { recursive: true });
  const hostManifest = join(hostDir, `${NAME}.json`);
  writeFileSync(
    hostManifest,
    JSON.stringify({
      name: NAME,
      description: 'test host',
      path: hostSh,
      type: 'stdio',
      allowed_origins: [`chrome-extension://${id}/`],
    }),
  );

  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless,
    deviceScaleFactor: 2,
    env: { ...process.env, ...env },
    args: ['--force-device-scale-factor=2', `--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
  });
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  return {
    context,
    sw,
    extensionId: id,
    userDataDir,
    close: async () => {
      await context.close();
      if (nmhDir) rmSync(hostManifest, { force: true });
      rmSync(root, { recursive: true, force: true });
    },
  };
}
