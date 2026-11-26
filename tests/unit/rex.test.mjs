import assert from 'node:assert/strict';
import { test } from 'node:test';
import { list, send } from '../../bridge/targets/rex.mjs';
import { scenarioState } from '../fixtures/fake-rex-setup.mjs';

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
    if (args[0] === 'send-key') return out({ ok: true });
    return { code: 1, stdout: '', stderr: `unsupported ${args.join(' ')}` };
  };
  return { run, calls, state };
}
const ctxFor = (f) => ({ config: { bins: { rex: '/bin/rex' } }, run: f.run, sleep: async () => {} });
const target = (f, key) => ({
  kind: 'rex-pane',
  blockId: f.state.ids[key],
  sessionId: f.state.ids.S1,
  label: 'Plan tool',
});

test('list keeps only Claude panes and fills the pane fields', async () => {
  const f = fakeRun();
  const { panes, sessions } = await list(ctxFor(f));
  assert.deepEqual(
    panes.map((p) => [p.blockId, p.title, p.cwd, p.state, p.session]),
    [
      [f.state.ids.A, 'Plan tool', '/tmp/p2c-a', 'idle', 'work'],
      [f.state.ids.C, 'Busy one', '/tmp/p2c-c', 'working', 'work'],
      [f.state.ids.D, 'Needs answer', '/tmp/p2c-d', 'blocked', 'other'],
    ],
  );
  assert.ok(panes.every((p) => p.kind === 'rex-pane'));
  assert.deepEqual(sessions, [
    { sessionId: f.state.ids.S1, label: 'work' },
    { sessionId: f.state.ids.S2, label: 'other' },
  ]);
  assert.ok(f.calls.every((c) => c.file === '/bin/rex'));
});

test('list skips a pane whose calls fail', async () => {
  const f = fakeRun();
  delete f.state.replies[f.state.ids.C].title;
  const { panes } = await list(ctxFor(f));
  assert.deepEqual(
    panes.map((p) => p.blockId),
    [f.state.ids.A, f.state.ids.D],
  );
});

test('list shows the rex error when rex itself fails', async () => {
  const run = async () => ({ code: 3, stdout: '', stderr: ` no server running ${'x'.repeat(400)}` });
  await assert.rejects(
    list({ config: { bins: { rex: 'rex' } }, run }),
    (e) => /^rex ls failed: no server running/.test(e.message) && e.message.length < 330,
  );
});

test('send checks process, program_status and modes, then writes one bracketed paste and presses enter', async () => {
  const f = fakeRun();
  const out = await send(ctxFor(f), target(f, 'A'), { text: 'hello\nworld', submit: true });
  assert.deepEqual(out, { detail: 'Sent to Plan tool', queued: false });
  const { S1, A } = f.state.ids;
  const base = ['block', 'call', '-s', S1, '-b', A];
  assert.deepEqual(
    f.calls.map((c) => c.args),
    [
      [...base, 'process'],
      [...base, 'program_status'],
      [...base, 'modes'],
      [...base, 'write', '-'],
      ['send-key', '-s', S1, '-b', A, 'enter'],
    ],
  );
  assert.deepEqual(JSON.parse(f.calls[3].input), { data: '\x1b[200~hello\nworld\x1b[201~' });
});

test('submit:false sends no enter', async () => {
  const f = fakeRun();
  await send(ctxFor(f), target(f, 'A'), { text: 't', submit: false });
  assert.ok(!f.calls.some((c) => c.args[0] === 'send-key'));
});

test('a working Claude gets the text queued', async () => {
  const f = fakeRun();
  const out = await send(ctxFor(f), target(f, 'C'), { text: 't', submit: true });
  assert.deepEqual(out, { detail: 'Queued in Plan tool (Claude is working)', queued: true });
});

test('a blocked pane is refused and nothing is written', async () => {
  const f = fakeRun();
  await assert.rejects(send(ctxFor(f), target(f, 'D'), { text: 't', submit: true }), {
    message: 'Claude in that pane is waiting for your answer (permission or question). Answer it, then send again.',
  });
  assert.ok(!f.calls.some((c) => c.args.includes('write')));
});

test('a pane that is not running Claude is refused', async () => {
  const f = fakeRun();
  await assert.rejects(send(ctxFor(f), target(f, 'B'), { text: 't', submit: true }), {
    message: 'That pane is no longer running Claude Code (now: zsh)',
  });
  assert.ok(!f.calls.some((c) => c.args.includes('write')));
});

test('a pane without bracketed paste is refused', async () => {
  const f = fakeRun();
  f.state.replies[f.state.ids.A].modes = { modes: [{ name: 'bracketed_paste', number: 2004, set: false }] };
  await assert.rejects(send(ctxFor(f), target(f, 'A'), { text: 't', submit: true }), {
    message: 'That pane is not accepting pastes right now.',
  });
  assert.ok(!f.calls.some((c) => c.args.includes('write')));
});

test('requireClaude:false skips the pane checks', async () => {
  const f = fakeRun();
  await send(ctxFor(f), target(f, 'B'), { text: 't', submit: true, requireClaude: false });
  assert.deepEqual(
    f.calls.map((c) => c.args[0]),
    ['block', 'send-key'],
  );
});

test('the label is stripped before it reaches the status text', async () => {
  const f = fakeRun();
  const t = { ...target(f, 'A'), label: 'x\x1b[201~<b>y' };
  const out = await send(ctxFor(f), t, { text: 't', submit: true });
  assert.equal(out.detail, 'Sent to x[201~by');
});

// A run() that rejects the way bridge/run.mjs does when the binary is missing.
const missingRun = async (file) => {
  throw Object.assign(new Error(`${file} could not run: spawn ${file} ENOENT`), { code: 'ENOENT' });
};
const missingCtx = { config: { bins: { rex: '/bin/rex' } }, run: missingRun, sleep: async () => {} };

test('a missing rex binary reads "rex not found" from list and from send', async () => {
  await assert.rejects(list(missingCtx), { message: 'rex not found' });
  const t = { kind: 'rex-pane', blockId: 'b', sessionId: 's' };
  await assert.rejects(send(missingCtx, t, { text: 'hi', submit: false }), { message: 'rex not found' });
  await assert.rejects(send(missingCtx, t, { text: 'hi', submit: false, requireClaude: false }), {
    message: 'rex not found',
  });
});
