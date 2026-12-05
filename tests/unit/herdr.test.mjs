import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { takeLaunch } from '../../bridge/launch-file.mjs';
import {
  herdrAgent,
  herdrInfoAgent,
  herdrInfoState,
  herdrState,
  list,
  newSession,
  send,
} from '../../bridge/targets/herdr.mjs';
import { listTargets, sendTo } from '../../bridge/targets/index.mjs';
import { validateRequest } from '../../bridge/validate.mjs';

const require = createRequire(import.meta.url);
const { optionText, targetKey } = require('../../extension/lib/targets.js');

const PICK_ID = '20261205-195400-abcdef';

function makeBin(dir, name) {
  const f = join(dir, name);
  writeFileSync(f, '#!/bin/sh\nexit 0\n');
  chmodSync(f, 0o755);
  return f;
}

test('herdr-a: herdrAgent and herdrState map live agent and status values', () => {
  assert.equal(herdrAgent('claude'), 'claude');
  assert.equal(herdrAgent('claude-code'), 'claude');
  assert.equal(herdrAgent('codex'), 'codex');
  assert.equal(herdrAgent('antigravity'), 'agy');
  assert.equal(herdrAgent('agy'), 'agy');
  assert.equal(herdrAgent('bash'), null);
  assert.equal(herdrAgent(null), null);

  assert.equal(herdrState('idle'), 'idle');
  assert.equal(herdrState('working'), 'working');
  assert.equal(herdrState('blocked'), 'blocked');
  assert.equal(herdrState(undefined), 'unknown');

  assert.equal(herdrInfoAgent({ status: { app: 'antigravity', state: 'idle' }, foreground: { name: 'agy' } }), 'agy');
  assert.equal(herdrInfoAgent({ status: null, foreground: { name: 'claude', argv: ['claude'] } }), 'claude');
  assert.equal(herdrInfoAgent({ status: null, foreground: { name: 'bash', argv: ['/bin/bash'] } }), null);
  assert.equal(herdrInfoState({ status: { app: 'antigravity', state: 'working' } }), 'working');
  assert.equal(herdrInfoState({ status: 'blocked' }), 'blocked');
  assert.equal(herdrInfoState({ status: null }), 'unknown');
});

test('herdr-b: list filters live coding agents, skips bash/finished, and listTargets adds Herdr panes + terminal', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'p2c-herdr-'));
  const herdrBin = makeBin(tmp, 'herdr-core');
  const calls = [];
  const sample = {
    terminals: [
      { address: 't1h', agent: 'bash', cwd: '/work/ico', state: 'live', where: 'ico / 1' },
      { address: 't1j', agent: 'antigravity', cwd: '/work/studio', state: 'live', status: 'idle', where: 'ico / 2' },
      { address: 't1k', agent: 'claude', cwd: '/work/app', state: 'live', status: 'blocked', where: 'app / 1' },
      { address: 't1x', agent: 'codex', cwd: '/work/old', state: 'finished', status: 'idle', where: 'old / 1' },
    ],
  };
  const ctx = {
    platform: 'linux',
    config: { home: join(tmp, 'home'), bins: { herdr: herdrBin, rex: '/nonexistent/rex' } },
    run: async (file, args) => {
      calls.push({ file, args });
      if (file === herdrBin && args[0] === 'ls') return { code: 0, stdout: JSON.stringify(sample), stderr: '' };
      throw Object.assign(new Error('not found'), { code: 'ENOENT' });
    },
  };
  const { panes } = await list(ctx);
  assert.deepEqual(panes, [
    {
      kind: 'herdr-pane',
      agent: 'agy',
      herdrId: 't1j',
      title: 'studio',
      session: 'ico / 2',
      cwd: '/work/studio',
      state: 'idle',
    },
    {
      kind: 'herdr-pane',
      agent: 'claude',
      herdrId: 't1k',
      title: 'app',
      session: 'app / 1',
      cwd: '/work/app',
      state: 'blocked',
    },
  ]);

  const res = await listTargets(ctx);
  assert.equal(res.panes.length, 2);
  assert.equal(res.panes[0].kind, 'herdr-pane');
  assert.deepEqual(res.terminals, [{ id: 'herdr', name: 'Herdr' }]);
  assert.equal(targetKey(res.panes[0]), 'herdr:t1j');
  assert.equal(optionText(res.panes[0], '/work'), 'Antigravity · studio — ~/studio · ico / 2');
  assert.equal(optionText(res.panes[1], '/work'), 'Claude · app — ~/app · app / 1 · waiting for you');
});

test('herdr-c: send verifies live agent, refuses blocked, strips control chars, and never passes --force', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'p2c-herdr-send-'));
  const herdrBin = makeBin(tmp, 'herdr-core');
  let getReply = {
    address: 't1j',
    state: 'live',
    status: { app: 'antigravity', state: 'idle' },
    foreground: { name: 'agy', argv: ['agy'] },
  };
  const calls = [];
  const ctx = {
    platform: 'linux',
    config: { bins: { herdr: herdrBin } },
    run: async (file, args) => {
      calls.push({ file, args });
      if (args[0] === 'get') return { code: 0, stdout: JSON.stringify(getReply), stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    },
  };

  const r1 = await sendTo(ctx, { kind: 'herdr-pane', herdrId: 't1j', label: 'studio' }, { text: 'fix \x1b[201~ it' });
  assert.deepEqual(r1, { detail: 'Sent to studio', queued: false });
  assert.deepEqual(calls[0], { file: herdrBin, args: ['get', '--json', '--', 't1j'] });
  assert.deepEqual(calls[1], { file: herdrBin, args: ['send', '--', 't1j', 'fix [201~ it'] });
  assert.ok(!calls[1].args.includes('--force'));

  getReply = {
    address: 't1j',
    state: 'live',
    status: { app: 'antigravity', state: 'working' },
    foreground: { name: 'agy', argv: ['agy'] },
  };
  const r2 = await send(ctx, { kind: 'herdr-pane', herdrId: 't1j', label: 'studio' }, { text: 'next' });
  assert.deepEqual(r2, { detail: 'Queued in studio (Antigravity is working)', queued: true });

  getReply = {
    address: 't1k',
    state: 'live',
    status: { app: 'antigravity', state: 'blocked' },
    foreground: { name: 'agy', argv: ['agy'] },
  };
  await assert.rejects(send(ctx, { kind: 'herdr-pane', herdrId: 't1k', label: 'studio' }, { text: 'no' }), {
    message:
      'The agent in that Herdr terminal is waiting for your answer (permission or question). Answer it, then send again.',
  });

  getReply = { address: 't1h', state: 'live', status: null, foreground: { name: 'bash', argv: ['/bin/bash'] } };
  await assert.rejects(send(ctx, { kind: 'herdr-pane', herdrId: 't1h', label: 'ico' }, { text: 'no' }), {
    message: 'That Herdr terminal is no longer running a coding agent.',
  });
});

test('herdr-d: newSession uses 0600 launch file with herdr-app tab.new and falls back to herdr-core run --bg', async () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'p2c-herdr-new-')));
  const herdrBin = makeBin(tmp, 'herdr-core');
  const herdrApp = makeBin(tmp, 'herdr-app');
  const agyBin = makeBin(tmp, 'agy');
  const cwd = join(tmp, 'proj');
  const dir = join(tmp, 'pick');
  mkdirSync(cwd);
  mkdirSync(dir, { mode: 0o700 });

  // 1. Opens via herdr-app do tab.new when available
  const calls1 = [];
  let taken1;
  const ctx1 = {
    platform: 'linux',
    node: '/usr/local/bin/node',
    launch: '/opt/pap/launch.mjs',
    config: { launchWaitMs: 2000, bins: { herdr: herdrBin, herdrApp, agy: agyBin } },
    run: async (file, args) => {
      calls1.push({ file, args });
      if (file === herdrApp) {
        const argv = JSON.parse(args[args.indexOf('--argv') + 1]);
        assert.equal(argv[0], '/usr/local/bin/node');
        assert.equal(argv[1], '/opt/pap/launch.mjs');
        assert.equal(argv[2], PICK_ID);
        taken1 = takeLaunch(dir, argv[3], 10000);
      }
      return { code: 0, stdout: '', stderr: '' };
    },
  };
  const r1 = await sendTo(
    ctx1,
    { kind: 'new-session', terminal: 'herdr', agent: 'agy', cwd },
    { text: 'fix hero', dir, pickId: PICK_ID },
  );
  assert.deepEqual(r1, { detail: 'Started Antigravity in proj (Herdr)' });
  assert.equal(calls1.length, 1);
  assert.equal(calls1[0].file, herdrApp);
  assert.equal(calls1[0].args[0], 'do');
  assert.equal(calls1[0].args[1], 'tab.new');
  assert.equal(taken1.agent, 'agy');
  assert.equal(taken1.cwd, cwd);
  assert.equal(taken1.text, 'fix hero');
  assert.ok(!JSON.stringify(calls1).includes('fix hero'));

  // 2. Falls back to herdr-core run --bg when herdr-app is not open
  const calls2 = [];
  let taken2;
  const ctx2 = {
    platform: 'linux',
    node: '/usr/local/bin/node',
    launch: '/opt/pap/launch.mjs',
    config: { launchWaitMs: 2000, bins: { herdr: herdrBin, herdrApp, agy: agyBin } },
    run: async (file, args) => {
      calls2.push({ file, args });
      if (file === herdrApp) return { code: 1, stdout: '', stderr: 'no window' };
      const sep = args.indexOf('--');
      const argv = args.slice(sep + 1);
      taken2 = takeLaunch(dir, argv[3], 10000);
      return { code: 0, stdout: '', stderr: '' };
    },
  };
  const r2 = await newSession(
    ctx2,
    { kind: 'new-session', terminal: 'herdr', agent: 'agy', cwd },
    { text: 'fallback prompt', dir, pickId: PICK_ID },
  );
  assert.deepEqual(r2, { detail: 'Started Antigravity in proj (Herdr)' });
  assert.equal(calls2.length, 2);
  assert.equal(calls2[1].file, herdrBin);
  assert.deepEqual(calls2[1].args.slice(0, 7), ['run', '--bg', '--no-parent', '--no-notify', '--cwd', cwd, '--']);
  assert.equal(taken2.text, 'fallback prompt');
  assert.equal(existsSync(join(dir, 'launch-')), false);
  assert.deepEqual(readdirSync(dir), []);
});

test('herdr-e: validateRequest accepts valid herdr-pane and refuses invalid herdrId', () => {
  const valid = {
    op: 'send',
    pickId: PICK_ID,
    prompt: 'hi',
    submit: true,
    target: { kind: 'herdr-pane', herdrId: 't1j', label: 'studio' },
  };
  assert.equal(validateRequest(valid), valid);
  assert.throws(
    () =>
      validateRequest({
        ...valid,
        target: { kind: 'herdr-pane', herdrId: '--evil' },
      }),
    /target\.herdrId is invalid/,
  );
  assert.throws(
    () =>
      validateRequest({
        ...valid,
        target: { kind: 'herdr-pane', herdrId: 'bad id with space' },
      }),
    /target\.herdrId is invalid/,
  );
});
