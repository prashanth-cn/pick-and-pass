// Owner or main session only; a builder never runs this (it starts a real Rex session).
// Sends a hostile message through rex.send into a throwaway Rex session running `cat -v` and checks the bytes.
// Then runs newSession with a script as claude that writes its argv to a file, and checks the argv byte for byte.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APP_DIR, loadConfig } from '../../bridge/config.mjs';
import { buildMessage } from '../../bridge/message.mjs';
import { run } from '../../bridge/run.mjs';
import { newSession, send } from '../../bridge/targets/rex.mjs';

const config = loadConfig(process.env, join(APP_DIR, 'bridge'));
const ctx = { config, run };
const rex = (args, opts) => run(config.bins.rex, args, opts);

const tmp = mkdtempSync(join(tmpdir(), 'p2c-smoke-'));
const out = join(tmp, 'out');
const name = `p2c-smoke-${Math.random().toString(16).slice(2, 8)}`;
writeFileSync(out, '');

const created = await rex([
  'new',
  name,
  '--json',
  '--',
  '/bin/sh',
  '-c',
  `stty raw -echo; printf "\\033[?2004h"; cat -u -v > ${out}`,
]);
assert.equal(created.code, 0, created.stderr);
const sessionId = JSON.parse(created.stdout).session_id;
let failed = null;

try {
  const blocks = JSON.parse((await rex(['block', 'ls', '-s', sessionId, '--json'])).stdout).blocks;
  const blockId = blocks[0].block_id;
  await new Promise((r) => setTimeout(r, 1000));
  const text = buildMessage({
    prompt: 'check $HOME `whoami` "quotes" \'single\'\nsecond line \x1b[201~ end',
    ctx: {
      url: 'https://example.com/p',
      selector: '#a',
      rect: { width: 10, height: 10 },
      clipped: false,
      files: { shot: 'shot.png' },
    },
    dir: '/tmp/p2c-smoke-dir',
  });
  await send(ctx, { kind: 'rex-pane', blockId, sessionId, label: name }, { text, submit: false, requireClaude: false });
  await new Promise((r) => setTimeout(r, 1000));
  const got = readFileSync(out, 'utf8');
  assert.ok(got.includes('^[[200~check $HOME `whoami` "quotes" \'single\'\nsecond line [201~ end'), got);
  assert.ok(got.includes('</picked-element>^[[201~'), got);
  assert.equal(got.split('^[[201~').length, 2, 'only the final terminator may appear');

  // newSession: P2C_CLAUDE_BIN is a script that records its argv (NUL-separated); the window opens in the throwaway session.
  const argvFile = join(tmp, 'claude-argv');
  const fakeClaude = join(tmp, 'fake-claude');
  writeFileSync(
    fakeClaude,
    `#!/bin/sh\nfor a in "$@"; do printf '%s\\0' "$a"; done > ${argvFile}.part\nmv ${argvFile}.part ${argvFile}\n`,
  );
  chmodSync(fakeClaude, 0o755);
  const hostile = buildMessage({
    prompt: 'check $HOME `whoami` "quotes" \'single\' \\n back\\slash\nsecond line \x1b[201~ end',
    ctx: { url: 'https://example.com/p', selector: '#a', rect: { width: 10, height: 10 }, clipped: false },
    dir: '/tmp/p2c-smoke-dir',
  });
  const nsCtx = { config: { ...config, bins: { ...config.bins, claude: fakeClaude } }, run };
  const out2 = await newSession(nsCtx, { kind: 'new-session', cwd: tmp, sessionId }, { text: hostile });
  assert.equal(out2.detail, `Started Claude in ${tmp.split('/').pop()}`);
  for (let i = 0; i < 40 && !existsSync(argvFile); i++) await new Promise((r) => setTimeout(r, 250));
  const argvGot = readFileSync(argvFile, 'utf8').split('\0').slice(0, -1);
  assert.deepEqual(argvGot, [hostile]);
  console.log('smoke-rex: PASS');
} catch (err) {
  failed = err;
} finally {
  await rex(['kill', name]);
}
if (failed) {
  console.error('smoke-rex: FAIL', failed.message);
  process.exit(1);
}
