import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildMessage } from '../../bridge/message.mjs';
import { list, newSession, send, sessionFlags } from '../../bridge/targets/rex.mjs';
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
    if (args[0] === 'send-key' || args[0] === 'window' || args[0] === 'new') return out({ ok: true });
    return { code: 1, stdout: '', stderr: `unsupported ${args.join(' ')}` };
  };
  return { run, calls, state };
}
const ctxFor = (f) => ({
  config: { bins: { rex: '/bin/rex' }, home: mkdtempSync(join(tmpdir(), 'p2c-rex-')) },
  run: f.run,
  sleep: async () => {},
});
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
const missingCtx = {
  config: { bins: { rex: '/bin/rex' }, home: mkdtempSync(join(tmpdir(), 'p2c-rex-')) },
  run: missingRun,
  sleep: async () => {},
};

test('a missing rex binary reads "rex not found" from list and from send', async () => {
  await assert.rejects(list(missingCtx), { message: 'rex not found' });
  const t = { kind: 'rex-pane', blockId: 'b', sessionId: 's' };
  await assert.rejects(send(missingCtx, t, { text: 'hi', submit: false }), { message: 'rex not found' });
  await assert.rejects(send(missingCtx, t, { text: 'hi', submit: false, requireClaude: false }), {
    message: 'rex not found',
  });
});

// New session (F4).
// An executable stand-in: newSession refuses a claude that is missing, not absolute or not executable.
const CLAUDE = join(mkdtempSync(join(tmpdir(), 'p2c-claude-')), 'claude');
writeFileSync(CLAUDE, '#!/bin/sh\n');
chmodSync(CLAUDE, 0o755);
const nsCtx = (f, bins = { rex: '/bin/rex', claude: CLAUDE }) => ({
  config: { bins },
  run: f.run,
  sleep: async () => {},
});
// A real folder reached through a symlink, so realpath is visible in the argv.
function folder(name = 'proj') {
  const root = mkdtempSync(join(tmpdir(), 'p2c-ns-'));
  const real = realpathSync(root);
  mkdirSync(join(real, name));
  symlinkSync(join(real, name), join(real, 'link'));
  return { real, dir: join(real, name), link: join(real, 'link') };
}
const mutating = (f) => f.calls.filter((c) => c.args[0] === 'window' || c.args[0] === 'new');

test('newSession opens a window in the session the target names, with the exact argv', async () => {
  const f = fakeRun();
  const { dir, link } = folder();
  const out = await newSession(
    nsCtx(f),
    { kind: 'new-session', cwd: link, sessionId: f.state.ids.S2 },
    { text: 'hi there' },
  );
  assert.deepEqual(out, { detail: 'Started Claude in link' });
  assert.deepEqual(
    mutating(f).map((c) => c.args),
    [['window', 'new', '-s', f.state.ids.S2, '-c', dir, '--json', 'claude-proj', '--', CLAUDE, 'hi there']],
  );
  assert.ok(f.calls.every((c) => c.file === '/bin/rex'));
});

test('newSession uses the first session when the named one is not listed', async () => {
  const f = fakeRun();
  const { dir } = folder();
  const gone = 'session:00000000-0000-0000-0000-0000000000ff';
  await newSession(nsCtx(f), { kind: 'new-session', cwd: dir, sessionId: gone }, { text: 't' });
  await newSession(nsCtx(f), { kind: 'new-session', cwd: dir }, { text: 't' });
  assert.deepEqual(
    mutating(f).map((c) => c.args.slice(0, 4)),
    [
      ['window', 'new', '-s', f.state.ids.S1],
      ['window', 'new', '-s', f.state.ids.S1],
    ],
  );
});

test('newSession with no Rex session starts a new session', async () => {
  const f = fakeRun();
  f.state.sessions = [];
  const { dir } = folder();
  const out = await newSession(nsCtx(f), { kind: 'new-session', cwd: dir }, { text: 'go' });
  assert.equal(out.detail, 'Started Claude in proj');
  assert.deepEqual(
    mutating(f).map((c) => c.args),
    [['new', 'claude', '-c', dir, '--json', '--', CLAUDE, 'go']],
  );
});

test('opt-a: argv with model opus and effort high is exactly [...,--,claudeBin,--model,opus,--effort,high,text]', async () => {
  const f = fakeRun();
  const { dir } = folder();
  await newSession(
    nsCtx(f),
    { kind: 'new-session', cwd: dir, sessionId: f.state.ids.S2, model: 'opus', effort: 'high' },
    { text: 'hi' },
  );
  await newSession(
    nsCtx(f),
    { kind: 'new-session', cwd: dir, sessionId: f.state.ids.S2, model: 'opusplan' },
    { text: '-x' },
  );
  assert.deepEqual(
    mutating(f).map((c) => c.args.slice(8)),
    [
      ['--', CLAUDE, '--model', 'opus', '--effort', 'high', 'hi'],
      ['--', CLAUDE, '--model', 'opusplan', ' -x'],
    ],
  );
  assert.deepEqual(sessionFlags({ model: '', effort: '' }), []);
  assert.deepEqual(sessionFlags({ effort: 'max' }), ['--effort', 'max']);
});

test('opt-a: a model or effort outside the lists never reaches argv', async () => {
  const hostile = ['opus; rm -rf ~', '--dangerously-skip-permissions', '\x1b[201~', 'OPUS', ' opus'];
  for (const bad of hostile) {
    const f = fakeRun();
    const { dir } = folder();
    await assert.rejects(
      newSession(nsCtx(f), { kind: 'new-session', cwd: dir, model: bad }, { text: 't' }),
      /target.model is not supported/,
    );
    await assert.rejects(
      newSession(nsCtx(f), { kind: 'new-session', cwd: dir, effort: bad }, { text: 't' }),
      /target.effort is not supported/,
    );
    assert.deepEqual(mutating(f), []);
  }
});

test('newSession expands ~ and reports the folder name', async () => {
  const f = fakeRun();
  const base = `p2c-ns-home-${process.pid}`;
  const dir = join(homedir(), '.cache', base);
  mkdirSync(dir, { recursive: true });
  try {
    const out = await newSession(nsCtx(f), { kind: 'new-session', cwd: `~/.cache/${base}` }, { text: 't' });
    assert.equal(out.detail, `Started Claude in ${base}`);
    assert.equal(mutating(f)[0].args[5], realpathSync(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('newSession refuses a missing folder and a file, and starts nothing', async () => {
  const f = fakeRun();
  const { real } = folder();
  writeFileSync(join(real, 'file.txt'), 'x');
  for (const cwd of [join(real, 'nope'), join(real, 'file.txt'), '~/p2c-no-such-folder-xyz']) {
    await assert.rejects(newSession(nsCtx(f), { kind: 'new-session', cwd }, { text: 't' }), {
      message: `Folder not found: ${cwd}`,
    });
  }
  assert.equal(mutating(f).length, 0);
});

test('newSession without a claude binary says so and runs nothing', async () => {
  const f = fakeRun();
  const { dir } = folder();
  const plain = join(dir, 'claude-plain');
  writeFileSync(plain, '#!/bin/sh\n');
  chmodSync(plain, 0o644);
  const bare = [undefined, '', 'claude', './claude', join(dir, 'no-such-claude'), plain];
  for (const bins of bare.map((claude) => ({ rex: '/bin/rex', claude }))) {
    await assert.rejects(newSession(nsCtx(f, bins), { kind: 'new-session', cwd: dir }, { text: 't' }), {
      message: 'claude not found',
    });
  }
  assert.equal(f.calls.length, 0);
});

test('newSession reads "rex not found" when rex is missing', async () => {
  const { dir } = folder();
  const ctx = { config: { bins: { rex: '/bin/rex', claude: CLAUDE } }, run: missingRun };
  await assert.rejects(newSession(ctx, { kind: 'new-session', cwd: dir }, { text: 't' }), { message: 'rex not found' });
});

test('newSession shows the rex error when window new fails', async () => {
  const f = fakeRun();
  const { dir } = folder();
  const run = async (file, args, opts) =>
    args[0] === 'window' ? { code: 2, stdout: '', stderr: 'no such session\n' } : f.run(file, args, opts);
  await assert.rejects(newSession({ ...nsCtx(f), run }, { kind: 'new-session', cwd: dir }, { text: 't' }), {
    message: 'rex window failed: no such session',
  });
});

test('newSession passes the hostile text as one argv element, control characters stripped', async () => {
  const f = fakeRun();
  const { dir } = folder();
  const prompt = 'use $HOME and `whoami` "q" \'s\'\nsecond \x1b[201~ end\r\nthird\x07 -';
  const text = buildMessage({
    prompt,
    ctx: { url: 'https://e.test/\x1b[201~', selector: '#a\x1b[201~', rect: { width: 1, height: 1 }, clipped: false },
    dir: '/tmp/p2c-x',
  });
  await newSession(nsCtx(f), { kind: 'new-session', cwd: dir }, { text });
  const args = mutating(f)[0].args;
  assert.equal(args.at(-1), text);
  assert.equal(args.length, 11);
  assert.ok(args.at(-1).startsWith('use $HOME and `whoami` "q" \'s\'\nsecond [201~ end\nthird -\n\n<picked-element'));
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the test looks for control characters
  assert.ok(!/[\x00-\x08\x0B-\x1F\x7F-\x9F]/.test(args.at(-1)));
  // newSession strips again, so a caller that skipped buildMessage cannot reach the terminal either.
  await newSession(nsCtx(f), { kind: 'new-session', cwd: dir }, { text: 'a\x1b[201~b' });
  assert.equal(mutating(f)[1].args.at(-1), 'a[201~b');
});

test('newSession puts a space before a prompt that starts with a dash, so claude cannot read it as a flag', async () => {
  const f = fakeRun();
  const { dir } = folder();
  const text = buildMessage({
    prompt: '--dangerously-skip-permissions do X',
    ctx: { url: 'https://e.test/', selector: '#a', rect: { width: 1, height: 1 }, clipped: false },
    dir: '/tmp/p2c-x',
  });
  await newSession(nsCtx(f), { kind: 'new-session', cwd: dir }, { text });
  await newSession(nsCtx(f), { kind: 'new-session', cwd: dir }, { text: 'plain -x' });
  const [dash, plain] = mutating(f).map((c) => c.args.at(-1));
  assert.ok(dash.startsWith(' --dangerously-skip-permissions do X\n\n<picked-element'), dash.slice(0, 50));
  assert.equal(plain, 'plain -x');
});

test('newSession names the folder for a root cwd', async () => {
  const f = fakeRun();
  const out = await newSession(nsCtx(f), { kind: 'new-session', cwd: '/' }, { text: 't' });
  assert.equal(out.detail, 'Started Claude in /');
  assert.equal(mutating(f)[0].args[mutating(f)[0].args.indexOf('--json') + 1], 'claude-/');
});

// SR fixes, feature 6.
const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lockDir = (ctx, id) => join(ctx.config.home, 'picks', `.lock-rex-${id.slice('block:'.length)}`);

test('lock-a: two sends to one pane paste and press Enter one after the other', async () => {
  const f = fakeRun();
  const inner = f.run;
  const mut = [];
  f.run = async (file, args, opts) => {
    const isWrite = args.includes('write');
    if (isWrite || args[0] === 'send-key') mut.push(isWrite ? 'write' : 'send-key');
    if (isWrite) await realSleep(30);
    return inner(file, args, opts);
  };
  const ctx = ctxFor(f);
  await Promise.all([
    send(ctx, target(f, 'A'), { text: 'one', submit: true }),
    send(ctx, target(f, 'A'), { text: 'two', submit: true }),
  ]);
  assert.deepEqual(mut, ['write', 'send-key', 'write', 'send-key']);
});

test('lock-b: a lock older than 15 s is taken over', async () => {
  const f = fakeRun();
  const ctx = ctxFor(f);
  const dir = lockDir(ctx, f.state.ids.A);
  mkdirSync(dir, { recursive: true });
  const old = new Date(Date.now() - 20000);
  utimesSync(dir, old, old);
  await send(ctx, target(f, 'A'), { text: 'hi', submit: true });
  assert.equal(existsSync(dir), false);
});

test('lock-c: a failed paste releases the lock', async () => {
  const f = fakeRun();
  const inner = f.run;
  f.run = async (file, args, opts) =>
    args.includes('write') ? { code: 1, stdout: '', stderr: 'no' } : inner(file, args, opts);
  const ctx = ctxFor(f);
  await assert.rejects(send(ctx, target(f, 'A'), { text: 'hi', submit: true }), /rex block failed/);
  assert.equal(existsSync(lockDir(ctx, f.state.ids.A)), false);
});

test('ls-a: list runs at most 8 block ls calls at once', async () => {
  const f = fakeRun();
  const N = 20;
  const id = (i) => `session:00000000-0000-0000-0000-${String(i).padStart(12, '0')}`;
  f.state.sessions = Array.from({ length: N }, (_, i) => ({ session_id: id(i), label: `s${i}` }));
  f.state.blocks = Object.fromEntries(f.state.sessions.map((s) => [s.session_id, []]));
  const inner = f.run;
  let now = 0;
  let peak = 0;
  f.run = async (file, args, opts) => {
    if (args[0] === 'block' && args[1] === 'ls') {
      peak = Math.max(peak, ++now);
      await realSleep(20);
      now--;
    }
    return inner(file, args, opts);
  };
  await list(ctxFor(f));
  assert.ok(peak > 1 && peak <= 8, `peak ${peak}`);
});

test('run-d: rex new and window new get 10 s', async () => {
  const f = fakeRun();
  const timeouts = [];
  const inner = f.run;
  f.run = async (file, args, opts = {}) => {
    if (args[0] === 'new' || args[0] === 'window') timeouts.push(opts.timeoutMs);
    return inner(file, args, opts);
  };
  const { dir } = folder();
  await newSession(nsCtx(f), { kind: 'new-session', cwd: dir, sessionId: f.state.ids.S1 }, { text: 't' });
  f.state.sessions = [];
  await newSession(nsCtx(f), { kind: 'new-session', cwd: dir }, { text: 't' });
  assert.deepEqual(timeouts, [10000, 10000]);
});
