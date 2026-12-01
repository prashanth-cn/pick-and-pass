// Owner only; builders never run this.
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeUsable } from '../../bridge/claude-bin.mjs';
import { APP_DIR, loadConfig } from '../../bridge/config.mjs';
import { cancelLaunch, launchPending, newToken, writeLaunch } from '../../bridge/launch-file.mjs';
import { ensureDir, newPickId, pickDir } from '../../bridge/store.mjs';

const sq = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
const LAUNCH = fileURLToPath(new URL('../../bridge/launch.mjs', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const config = loadConfig(process.env, join(APP_DIR, 'bridge'));
if (!claudeUsable(config.bins.claude)) {
  console.error('claude not found in the installed config; run "just install" first.');
  process.exit(1);
}

const now = new Date();
const pickId = newPickId(now);
ensureDir(config.home);
ensureDir(join(config.home, 'picks'));
const dir = pickDir(config.home, pickId);
mkdirSync(dir, { mode: 0o700 });
const token = newToken();
const cwd = mkdtempSync(join(tmpdir(), 'p2c-smoke-launch-'));
writeLaunch(dir, token, {
  v: 1,
  cwd,
  text: 'pick-to-claude smoke: reply with the word pong.',
  expiresAt: now.getTime() + 600000,
});

console.log('Paste this into a terminal:');
console.log(
  `P2C_HOME=${sq(config.home)} P2C_CLAUDE_BIN=${sq(config.bins.claude)} ${sq(process.execPath)} ${sq(LAUNCH)} ${pickId} ${token}`,
);

const deadline = Date.now() + 600000;
while (Date.now() < deadline) {
  if (!launchPending(dir, token)) {
    console.log('Taken: the launch file is gone.');
    process.exit(0);
  }
  await sleep(500);
}
cancelLaunch(dir, token);
console.log('Not taken within 10 minutes; removed the launch file.');
