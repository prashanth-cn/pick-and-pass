import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launch } from '../../bridge/launch.mjs';
import { launchPending, newToken, writeLaunch } from '../../bridge/launch-file.mjs';
import { makeFakeClaude } from '../fixtures/fake-term-setup.mjs';

const PICK_ID = '20261127-120000-abcdef';
const LAUNCH_BIN = fileURLToPath(new URL('../../bridge/launch.mjs', import.meta.url));

function setup({ claudeUsableBin = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'p2c-ln-'));
  const dir = join(home, 'picks', PICK_ID);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'p2c-ln-cwd-')));
  const claude = join(home, 'claude');
  if (claudeUsableBin) {
    writeFileSync(claude, '#!/bin/sh\nexit 0\n');
    chmodSync(claude, 0o755);
  }
  const printed = [];
  const calls = [];
  let waited = 0;
  const deps = {
    config: { home, bins: { claude: claudeUsableBin ? claude : '' } },
    runAttached: async (file, args, opts) => {
      calls.push({ file, args, opts });
      return { code: 0 };
    },
    now: () => 1000,
    print: (s) => printed.push(s),
    waitEnter: async () => {
      waited++;
    },
  };
  return { home, dir, cwd, claude, printed, calls, deps, waited: () => waited };
}

test("ln-a: claude gets [--model, sonnet, --effort, low, prompt] in the real folder, the file is gone, and the exit code is claude's", async () => {
  const s = setup();
  const tok = newToken();
  writeLaunch(s.dir, tok, { v: 1, cwd: s.cwd, model: 'sonnet', effort: 'low', text: 'hello', expiresAt: 5000 });
  s.deps.runAttached = async (file, args, opts) => {
    s.calls.push({ file, args, opts });
    return { code: 42 };
  };
  const code = await launch([PICK_ID, tok], s.deps);
  assert.equal(code, 42);
  assert.deepEqual(s.calls, [
    { file: s.claude, args: ['--model', 'sonnet', '--effort', 'low', 'hello'], opts: { cwd: s.cwd } },
  ]);
  assert.equal(launchPending(s.dir, tok), false);
  assert.equal(s.printed.length, 0);
});

test('ln-b: a prompt starting with - gets a space', async () => {
  const s = setup();
  const tok = newToken();
  writeLaunch(s.dir, tok, { v: 1, cwd: s.cwd, text: '--dangerously-skip-permissions', expiresAt: 5000 });
  assert.equal(await launch([PICK_ID, tok], s.deps), 0);
  assert.deepEqual(s.calls[0].args, [' --dangerously-skip-permissions']);
});

test('ln-c: an unknown model in the file is refused with the exact text and claude never runs', async () => {
  const s = setup();
  const tok = newToken();
  writeLaunch(s.dir, tok, { v: 1, cwd: s.cwd, model: 'evil', text: 'hi', expiresAt: 5000 });
  assert.equal(await launch([PICK_ID, tok], s.deps), 1);
  assert.deepEqual(s.printed, ['pick-to-claude: the launch file is not valid. Send the pick again from Chrome.']);
  assert.equal(s.calls.length, 0);
  assert.equal(s.waited(), 1);
});

test('ln-d: bad argv prints the exact usage text and returns 2', async () => {
  const want = 'pick-to-claude: the browser extension starts this command; it takes a pick id and a launch token.';
  for (const argv of [[], [PICK_ID], [PICK_ID, 'bad'], ['bad', newToken()], [PICK_ID, newToken(), 'extra']]) {
    const s = setup();
    assert.equal(await launch(argv, s.deps), 2);
    assert.deepEqual(s.printed, [want]);
    assert.equal(s.calls.length, 0);
    assert.equal(s.waited(), 0);
  }
});

test('ln-e: a missing or expired file prints the exact nothing-to-start text, returns 1, and claude never runs', async () => {
  const want =
    'pick-to-claude: nothing to start. The bridge stopped waiting for this window, or the launch is more than a minute old. Send the pick again from Chrome.';
  const s1 = setup();
  assert.equal(await launch([PICK_ID, newToken()], s1.deps), 1);
  assert.deepEqual(s1.printed, [want]);
  assert.equal(s1.calls.length, 0);

  const s2 = setup();
  const tok = newToken();
  writeLaunch(s2.dir, tok, { v: 1, cwd: s2.cwd, text: 'hi', expiresAt: 999 });
  assert.equal(await launch([PICK_ID, tok], s2.deps), 1);
  assert.deepEqual(s2.printed, [want]);
  assert.equal(s2.calls.length, 0);
  assert.equal(existsSync(join(s2.dir, `launch-${tok}.json`)), false);
});

test('ln-f: claude not usable gives the exact text', async () => {
  const s = setup({ claudeUsableBin: false });
  const tok = newToken();
  writeLaunch(s.dir, tok, { v: 1, cwd: s.cwd, text: 'hi', expiresAt: 5000 });
  assert.equal(await launch([PICK_ID, tok], s.deps), 1);
  assert.deepEqual(s.printed, [
    'pick-to-claude: claude not found. Install Claude Code, then run "just install" again.',
  ]);
  assert.equal(s.calls.length, 0);
});

test('ln-g: a missing folder gives the exact text with control characters stripped', async () => {
  const s = setup();
  const tok = newToken();
  writeLaunch(s.dir, tok, { v: 1, cwd: '/no/such\x1b[201~folder', text: 'hi', expiresAt: 5000 });
  assert.equal(await launch([PICK_ID, tok], s.deps), 1);
  assert.deepEqual(s.printed, ['pick-to-claude: folder not found: /no/such[201~folder']);
  assert.equal(s.calls.length, 0);
});

test("ln-h: \\x1b[201~ in the file's text never reaches claude's argv", async () => {
  const s = setup();
  const tok = newToken();
  writeLaunch(s.dir, tok, { v: 1, cwd: s.cwd, text: 'one\x1b[201~two', expiresAt: 5000 });
  assert.equal(await launch([PICK_ID, tok], s.deps), 0);
  assert.deepEqual(s.calls[0].args, ['one[201~two']);
});

test('ln-i: node bridge/launch.mjs as a child process with P2C_HOME and P2C_CLAUDE_BIN = makeFakeClaude() logs argv and cwd', () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-lni-'));
  const dir = join(home, 'picks', PICK_ID);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'p2c-lni-cwd-')));
  const fake = makeFakeClaude();
  const tok = newToken();
  writeLaunch(dir, tok, {
    v: 1,
    cwd,
    model: 'sonnet',
    effort: 'low',
    text: 'hello child',
    expiresAt: Date.now() + 60000,
  });
  execFileSync(process.execPath, [LAUNCH_BIN, PICK_ID, tok], {
    env: { ...process.env, P2C_HOME: home, ...fake.env },
    stdio: 'pipe',
  });
  assert.deepEqual(fake.calls(), [{ argv: ['--model', 'sonnet', '--effort', 'low', 'hello child'], cwd }]);
  assert.equal(launchPending(dir, tok), false);
});
