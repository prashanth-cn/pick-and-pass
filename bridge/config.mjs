import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENTS, agentBinEnv } from './agent-list.mjs';
import { allowedIds, extensionId, STORE_IDS } from './extension-id.mjs';
import { platformPaths } from './platform.mjs';
import { binEnv, TERMINALS } from './terminal-list.mjs';

export const NAME = 'com.pick_and_pass.bridge';

// The oldest Claude Code the mod and its install command work with.
export const MIN_CLAUDE = '2.1.292';

export const DEFAULT_APP_DIRS = ['/Applications', '/System/Applications/Utilities', join(homedir(), 'Applications')];

const HERE = dirname(fileURLToPath(import.meta.url));

const PATHS = platformPaths();

export const APP_DIR = PATHS.appDir;

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return {};
  }
}

// The version: config.json's (install copies it from the extension manifest), else the repo's manifest.
export const VERSION =
  readJson(join(HERE, 'config.json')).version ??
  readJson(join(HERE, '..', 'extension', 'manifest.json')).version ??
  '0.0.0';

// <dir>/config.json (written by install into APP_DIR/bridge) with env overrides; tests use the overrides.
export function loadConfig(env = process.env, dir = HERE) {
  const file = readJson(join(dir, 'config.json'));
  const manifest = readJson(join(dir, '..', 'extension', 'manifest.json'));
  const bins = file.bins ?? {};
  const pinned = file.extensionId ?? (manifest.key ? extensionId(manifest.key) : '');
  return {
    extensionId: pinned,
    // The pinned dev ID plus the store IDs (config.json's storeIds, else the built-in ones); each must match [a-p]{32}.
    // An old config.json has no storeIds key: the built-in STORE_IDS apply; the host manifest is rewritten on the next install.
    extensionIds: allowedIds(pinned, file.storeIds ?? Object.values(STORE_IDS)),
    home: env.PAP_HOME || file.home || PATHS.cacheDir,
    retentionDays: file.retentionDays ?? 7,
    desktopApp: env.PAP_DESKTOP_APP ?? '/Applications/Claude.app',
    appDirs:
      env.PAP_APP_DIRS !== undefined ? env.PAP_APP_DIRS.split(':').filter(Boolean) : (file.appDirs ?? DEFAULT_APP_DIRS),
    ackTimeoutMs: Number(env.PAP_ACK_TIMEOUT_MS) || 8000,
    launchWaitMs: Number(env.PAP_LAUNCH_WAIT_MS) || 20000,
    bins: {
      ...Object.fromEntries(
        TERMINALS.filter((t) => t.bin).map((t) => [t.id, env[binEnv(t.id)] ?? bins[t.id] ?? bins[t.bin]]),
      ),
      ...Object.fromEntries(
        AGENTS.filter((a) => a.id !== 'claude').map((a) => [a.id, env[agentBinEnv(a.id)] ?? bins[a.id]]),
      ),
      rex: env.PAP_REX_BIN ?? bins.rex ?? 'rex',
      herdr: env.PAP_HERDR_BIN ?? bins.herdr,
      herdrApp: env.PAP_HERDR_APP_BIN ?? bins.herdrApp,
      claude: env.PAP_CLAUDE_BIN ?? bins.claude ?? 'claude',
      osascript: env.PAP_OSASCRIPT_BIN ?? bins.osascript ?? '/usr/bin/osascript',
      open: env.PAP_OPEN_BIN ?? bins.open ?? '/usr/bin/open',
    },
  };
}
