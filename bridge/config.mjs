import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { extensionId } from './extension-id.mjs';

export const NAME = 'com.pick_to_claude.bridge';

const HERE = new URL('.', import.meta.url).pathname;

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return {};
  }
}

// One source for the version: the extension manifest.
export const VERSION = readJson(join(HERE, '..', 'extension', 'manifest.json')).version ?? '0.0.0';

// bridge/config.json (written by install) with env overrides; tests use the overrides.
export function loadConfig(env = process.env) {
  const file = readJson(join(HERE, 'config.json'));
  const manifest = readJson(join(HERE, '..', 'extension', 'manifest.json'));
  const bins = file.bins ?? {};
  return {
    extensionId: file.extensionId ?? (manifest.key ? extensionId(manifest.key) : ''),
    home: env.P2C_HOME ?? file.home ?? join(homedir(), 'Library', 'Caches', 'pick-to-claude'),
    retentionDays: file.retentionDays ?? 7,
    ackTimeoutMs: Number(env.P2C_ACK_TIMEOUT_MS) || 8000,
    bins: {
      rex: env.P2C_REX_BIN ?? bins.rex ?? 'rex',
      claude: env.P2C_CLAUDE_BIN ?? bins.claude ?? 'claude',
      osascript: env.P2C_OSASCRIPT_BIN ?? bins.osascript ?? '/usr/bin/osascript',
      open: env.P2C_OPEN_BIN ?? bins.open ?? '/usr/bin/open',
    },
  };
}
