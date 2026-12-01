import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { listTargets, sendTo } from '../../bridge/targets/index.mjs';
import { scenarioState } from '../fixtures/fake-rex-setup.mjs';

const MOD = '1bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48';

// A fake run() that answers like rex, from the scenario state, and records every call.
function fakeRun(state = scenarioState()) {
  const calls = [];
  const run = async (file, args, opts = {}) => {
    calls.push({ file, args, input: opts.input });
    const out = (o) => ({ code: 0, stdout: JSON.stringify(o), stderr: '' });
    const flag = (n) => args[args.indexOf(n) + 1];
    if (args[0] === 'ls') return out({ sessions: state.sessions });
    if (args[0] === 'block' && args[1] === 'ls') return out({ blocks: state.blocks[flag('-s')] });
    if (args[0] === 'block' && args[1] === 'call') {
      const bid = flag('-b');
      const method = args[args.indexOf(bid) + 1];
      if (method === 'write') return out({ ok: true });
      return out(state.replies[bid][method]);
    }
    if (args[0] === 'send-key' || args[0] === 'window' || args[0] === 'new') return out({ ok: true });
    return { code: 1, stdout: '', stderr: `unsupported ${args.join(' ')}` };
  };
  return { run, calls, state };
}

function setup(f, beat) {
  const home = mkdtempSync(join(tmpdir(), 'p2c-index-'));
  mkdirSync(join(home, 'mod', 'sessions'), { recursive: true });
  mkdirSync(join(home, 'mod', 'inbox'), { recursive: true });
  if (beat) {
    writeFileSync(
      join(home, 'mod', 'sessions', `${MOD}.json`),
      JSON.stringify({ v: 1, id: MOD, cwd: '/work/app', state: 'idle', ...beat }),
    );
  }
  const ctx = {
    config: { home, bins: { rex: '/bin/rex' } },
    run: f.run,
    now: () => new Date(),
    sleep: async () => {},
  };
  return ctx;
}

test('a mod session inside a Rex pane is one entry with the pane title, and the pane is not listed twice', async () => {
  const f = fakeRun();
  const { mods, panes, sessions, desktop } = await listTargets(setup(f, { rexBlock: f.state.ids.A }));
  assert.equal(mods.length, 1);
  assert.equal(mods[0].kind, 'mod');
  assert.equal(mods[0].modId, MOD);
  assert.equal(mods[0].title, 'Plan tool');
  assert.equal(mods[0].session, 'work');
  assert.equal(mods[0].rexSessionId, f.state.ids.S1);
  assert.equal(mods[0].state, 'idle');
  assert.deepEqual(
    panes.map((p) => p.blockId),
    [f.state.ids.C, f.state.ids.D],
  );
  assert.equal(sessions.length, 2);
  assert.equal(desktop, false);
});

test('a mod session in a blocked pane is blocked', async () => {
  const f = fakeRun();
  const { mods } = await listTargets(setup(f, { rexBlock: f.state.ids.D }));
  assert.equal(mods[0].state, 'blocked');
});

test('with no heartbeat, mods is empty and the panes are exactly the Rex panes', async () => {
  const f = fakeRun();
  const { mods, panes, rexError } = await listTargets(setup(f));
  assert.deepEqual(mods, []);
  assert.deepEqual(
    panes.map((p) => p.blockId),
    [f.state.ids.A, f.state.ids.C, f.state.ids.D],
  );
  assert.equal(rexError, undefined);
});

test('a missing rex is not an error: no rexError, no Rex terminal, and no throw without a mod', async () => {
  const run = async () => {
    throw Object.assign(new Error('spawn rex ENOENT'), { code: 'ENOENT' });
  };
  const f = { run };
  const live = await listTargets(setup(f, { cwd: '/work/app' }));
  assert.equal(live.mods.length, 1);
  assert.deepEqual(live.panes, []);
  assert.deepEqual(live.sessions, []);
  assert.equal(live.desktop, false);
  assert.equal(live.rexError, undefined);
  assert.deepEqual(live.terminals, []);
  const none = await listTargets(setup(f));
  assert.deepEqual([none.mods, none.panes, none.terminals], [[], [], []]);
});

test('td-j: with rex working, terminals starts with Rex', async () => {
  const f = fakeRun();
  const { terminals } = await listTargets(setup(f));
  assert.deepEqual(terminals, [{ id: 'rex', name: 'Rex' }]);
});

test('td-k: a rex failure other than not found sets rexError and never throws', async () => {
  const run = async () => ({ code: 1, stdout: '', stderr: 'daemon down' });
  const r = await listTargets(setup({ run }));
  assert.match(r.rexError, /rex ls failed: daemon down/);
  assert.deepEqual(r.terminals, []);
});

test('an unwritable home does not hide the Rex panes', async () => {
  const f = fakeRun();
  const ctx = setup(f);
  const blocker = join(ctx.config.home, 'blocker');
  writeFileSync(blocker, 'x');
  ctx.config.home = join(blocker, 'home'); // mkdir under a file fails with ENOTDIR
  const { mods, panes } = await listTargets(ctx);
  assert.deepEqual(mods, []);
  assert.equal(panes.length, 3);
});

test('sendTo routes a mod target to the mod mailbox, not to rex', async () => {
  const f = fakeRun();
  const ctx = setup(f); // no heartbeat: the mod adapter refuses, and rex is never called
  await assert.rejects(sendTo(ctx, { kind: 'mod', modId: MOD }, { text: 't', submit: true }), /no longer running/);
  assert.equal(f.calls.length, 0);
});

test('ts-i: sendTo sends terminal iterm2 to start, and no terminal or rex to rex.newSession; on win32 terminal wt goes to start and rex is refused', async () => {
  const f = fakeRun();
  const ctx = setup(f);
  const home = ctx.config.home;
  // iterm2 routes to terminals.start (fails with iTerm2 not available, never calls rex)
  await assert.rejects(
    sendTo(
      ctx,
      { kind: 'new-session', terminal: 'iterm2', cwd: home },
      { text: 't', dir: home, pickId: '20261127-120000-abcdef' },
    ),
    /iTerm2 is not available on this computer\./,
  );
  assert.equal(f.calls.length, 0);
  // no terminal or rex routes to rex.newSession (fails on claude not found before rex)
  await assert.rejects(sendTo(ctx, { kind: 'new-session', cwd: home }, { text: 't', dir: home }), /claude not found/);
  await assert.rejects(
    sendTo(ctx, { kind: 'new-session', terminal: 'rex', cwd: home }, { text: 't', dir: home }),
    /claude not found/,
  );
  // win32: terminal wt routes to terminals.start, while rex (or omitted) is refused on Windows
  const winCtx = { ...ctx, platform: 'win32' };
  await assert.rejects(
    sendTo(
      winCtx,
      { kind: 'new-session', terminal: 'wt', cwd: home },
      { text: 't', dir: home, pickId: '20261127-120000-abcdef' },
    ),
    /Windows Terminal is not available on this computer\./,
  );
  await assert.rejects(
    sendTo(winCtx, { kind: 'new-session', terminal: 'rex', cwd: home }, { text: 't', dir: home }),
    /not available on Windows/,
  );
});
