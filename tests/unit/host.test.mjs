import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../../bridge/config.mjs';
import { handle } from '../../bridge/host.mjs';
import { installHost } from '../../bridge/install.mjs';
import { log } from '../../bridge/log.mjs';
import { encode, readOne } from '../../bridge/protocol.mjs';
import { scenarioState } from '../fixtures/fake-rex-setup.mjs';

const HOST = new URL('../../bridge/host.mjs', import.meta.url).pathname;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]).toString(
  'base64',
);

function callHost(origin, req, home, env = {}) {
  const child = spawn(process.execPath, [HOST, origin], {
    env: { ...process.env, PAP_HOME: home, ...env },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  child.stdin.end(encode(req));
  const exited = new Promise((resolve) => child.on('exit', resolve));
  return Promise.all([readOne(child.stdout), exited]);
}

test('the host answers a framed ping for the pinned extension id and exits 0', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-host-'));
  const id = loadConfig().extensionId;
  assert.match(id, /^[a-p]{32}$/);
  const [reply, code] = await callHost(`chrome-extension://${id}/`, { op: 'ping' }, home);
  assert.equal(code, 0);
  assert.equal(reply.ok, true);
  assert.equal(reply.home, home);
  assert.equal(reply.version, '0.1.0');
});

test('a wrong caller is rejected', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-host-'));
  const [reply] = await callHost('chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/', { op: 'ping' }, home);
  assert.deepEqual(reply, { ok: false, error: 'unknown caller' });
});

const stagePick = () => ({
  url: 'https://example.com/a',
  selector: '#a',
  tag: 'div',
  rect: { x: 0, y: 0, width: 10, height: 10 },
  viewport: { width: 100, height: 100 },
  scale: 1,
  clipped: false,
  region: false,
  shotPng: PNG,
});

function ctxWith(home) {
  const state = scenarioState();
  const calls = [];
  const run = async (_file, args, opts = {}) => {
    calls.push({ args, input: opts.input });
    const flag = (n) => args[args.indexOf(n) + 1];
    const out = (o) => ({ code: 0, stdout: JSON.stringify(o), stderr: '' });
    if (args[1] === 'call') {
      const bid = flag('-b');
      const method = args[args.indexOf(bid) + 1];
      return out(method === 'write' ? { ok: true } : state.replies[bid][method]);
    }
    return out({ ok: true });
  };
  const config = { home, retentionDays: 7, extensionId: 'x', bins: { rex: '/no/rex', claude: '/no/claude' } };
  return {
    ctx: { config, run, log, now: () => new Date('2026-11-26T10:15:00Z'), sleep: async () => {} },
    calls,
    state,
  };
}

test('stage then send: the paste holds the prompt once, with no escape characters inside', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-host-'));
  const { ctx, calls, state } = ctxWith(home);
  const evil = 'x\x1b[201~y';
  const staged = await handle(
    {
      op: 'stage',
      pick: {
        url: `https://example.com/secret/path?token=1&${evil}`,
        selector: `#a${evil}`,
        tag: 'div',
        rect: { x: 0, y: 0, width: 10, height: 10 },
        viewport: { width: 100, height: 100 },
        scale: 1,
        clipped: false,
        region: false,
        shotPng: PNG,
      },
    },
    ctx,
  );
  assert.equal(staged.ok, true, staged.error);
  const reply = await handle(
    {
      op: 'send',
      pickId: staged.pickId,
      prompt: `make this blue ${evil}`,
      target: { kind: 'rex-pane', blockId: state.ids.A, sessionId: state.ids.S1, label: 'Plan tool' },
      submit: true,
    },
    ctx,
  );
  assert.deepEqual(reply, { ok: true, detail: 'Sent to Plan tool', queued: false });
  const { data } = JSON.parse(calls.find((c) => c.args.includes('write')).input);
  assert.equal(data.split('\x1b[201~').length, 2);
  assert.ok(data.startsWith('\x1b[200~make this blue x[201~y\n\n<picked-element'));
  assert.ok(data.includes(`screenshot: ${staged.dir}/shot.png`));
  const logText = readFileSync(join(home, 'bridge.log'), 'utf8');
  assert.ok(logText.includes('"origin":"https://example.com"'));
  for (const secret of ['secret/path', 'token=1', 'make this blue', '#a']) assert.ok(!logText.includes(secret), secret);
});

test('handle never throws and the log holds no prompt text or URL path', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-host-'));
  const { ctx } = ctxWith(home);
  assert.deepEqual(
    await handle({ op: 'send', pickId: 'bad', prompt: 'TOPSECRET', target: { kind: 'desktop' }, submit: true }, ctx),
    {
      ok: false,
      error: 'pickId is invalid',
    },
  );
  assert.deepEqual(await handle(null, ctx), { ok: false, error: 'request must be an object' });
  const logText = readFileSync(join(home, 'bridge.log'), 'utf8');
  assert.ok(!logText.includes('TOPSECRET'));
  assert.ok(logText.includes('"op":"send"'));
});

test('targets with rex missing answers empty lists, no Rex terminal', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-host-'));
  const { ctx } = ctxWith(home);
  ctx.run = async (file) => {
    throw Object.assign(new Error(`${file} could not run: spawn ${file} ENOENT`), { code: 'ENOENT' });
  };
  assert.deepEqual(await handle({ op: 'targets' }, ctx), {
    ok: true,
    mods: [],
    panes: [],
    sessions: [],
    desktop: false,
    terminals: [],
    agents: [],
    home: homedir(),
  });
});

test('td-l: ping carries terminals', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-host-'));
  const { ctx } = ctxWith(home);
  const apps = mkdtempSync(join(tmpdir(), 'p2c-apps-'));
  mkdirSync(join(apps, 'Terminal.app'));
  ctx.platform = 'darwin';
  ctx.config.appDirs = [apps];
  const r = await handle({ op: 'ping' }, ctx);
  assert.equal(r.ok, true);
  assert.deepEqual(r.terminals, [{ id: 'terminal', name: 'Terminal' }]);
});

test('a request cannot switch off the Claude check (requireClaude is ignored)', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-host-'));
  const { ctx, calls, state } = ctxWith(home);
  const staged = await handle(
    {
      op: 'stage',
      pick: {
        url: 'https://example.com/',
        selector: '#a',
        tag: 'div',
        rect: { x: 0, y: 0, width: 10, height: 10 },
        viewport: { width: 100, height: 100 },
        scale: 1,
        clipped: false,
        region: false,
        shotPng: PNG,
      },
    },
    ctx,
  );
  assert.equal(staged.ok, true, staged.error);
  const reply = await handle(
    {
      op: 'send',
      pickId: staged.pickId,
      prompt: 'hello',
      requireClaude: false,
      target: { kind: 'rex-pane', blockId: state.ids.B, sessionId: state.ids.S1, requireClaude: false },
      submit: true,
    },
    ctx,
  );
  assert.deepEqual(reply, { ok: false, error: 'That pane is no longer running Claude Code (now: zsh)' });
  assert.ok(!calls.some((c) => c.args.includes('write')));
});

test('sweep uses the request retentionDays, else the config default', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-host-'));
  const { ctx } = ctxWith(home);
  ctx.config.retentionDays = 30;
  const old = join(home, 'picks', '20260101-000000-abcdef');
  const age = () => {
    mkdirSync(old, { recursive: true });
    const t = new Date(ctx.now().getTime() - 3 * 86_400_000);
    utimesSync(old, t, t);
  };
  age();
  assert.equal((await handle({ op: 'ping' }, ctx)).ok, true);
  assert.ok(existsSync(old), 'config default of 30 days keeps a 3-day-old pick');
  assert.equal((await handle({ op: 'ping', retentionDays: 1 }, ctx)).ok, true);
  assert.ok(!existsSync(old), 'the request value of 1 day removes it');
  age();
  assert.equal((await handle({ op: 'ping', retentionDays: 7 }, ctx)).ok, true);
  assert.ok(existsSync(old));
  assert.deepEqual(await handle({ op: 'ping', retentionDays: 0 }, ctx), {
    ok: false,
    error: 'retentionDays must be a whole number from 1 to 30',
  });
});

test('ping version matches the extension manifest', async () => {
  const { ctx } = ctxWith(mkdtempSync(join(tmpdir(), 'p2c-host-')));
  const manifest = JSON.parse(readFileSync(new URL('../../extension/manifest.json', import.meta.url), 'utf8'));
  assert.equal((await handle({ op: 'ping' }, ctx)).version, manifest.version);
});

test('ping says claude is usable only for an absolute, executable path', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-host-'));
  const id = loadConfig().extensionId;
  const [bare] = await callHost(`chrome-extension://${id}/`, { op: 'ping' }, home, { PAP_CLAUDE_BIN: 'claude' });
  assert.equal(bare.claude, false);
  const [real] = await callHost(`chrome-extension://${id}/`, { op: 'ping' }, home, {
    PAP_CLAUDE_BIN: process.execPath,
  });
  assert.equal(real.claude, true);
});

test('att-h: attach then send gives one attachments block', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-host-'));
  const { ctx, calls, state } = ctxWith(home);
  const staged = await handle(
    {
      op: 'stage',
      pick: {
        url: 'https://example.com/',
        selector: '#a',
        tag: 'div',
        rect: { x: 0, y: 0, width: 10, height: 10 },
        viewport: { width: 100, height: 100 },
        scale: 1,
        clipped: false,
        region: false,
        shotPng: PNG,
      },
    },
    ctx,
  );
  const att = await handle(
    { op: 'attach', pickId: staged.pickId, name: 'notes.txt', base64: Buffer.from('hello').toString('base64') },
    ctx,
  );
  assert.deepEqual(att, { ok: true, file: '1-notes.txt', type: 'text/plain', bytes: 5 });
  const gone = await handle({ op: 'attach', pickId: staged.pickId, name: 'x.txt', base64: 'eA==' }, ctx);
  assert.equal(gone.file, '2-x.txt');
  assert.deepEqual(await handle({ op: 'detach', pickId: staged.pickId, file: '2-x.txt' }, ctx), { ok: true });
  const reply = await handle(
    {
      op: 'send',
      pickId: staged.pickId,
      prompt: 'look',
      target: { kind: 'rex-pane', blockId: state.ids.A, sessionId: state.ids.S1, label: 'Plan tool' },
      submit: true,
    },
    ctx,
  );
  assert.equal(reply.ok, true, reply.error);
  const { data } = JSON.parse(calls.find((c) => c.args.includes('write')).input);
  assert.equal(data.split('<attachments').length, 2);
  assert.ok(data.includes(`file: ${staged.dir}/attachments/1-notes.txt (text/plain, 1 KB)`));
  assert.ok(!data.includes('2-x.txt'));
  const logText = readFileSync(join(home, 'bridge.log'), 'utf8');
  assert.ok(!logText.includes('notes.txt') && !logText.includes('aGVsbG8'));
});

test('att-log: a refused attach logs a fixed error, never the file name (L6)', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-host-'));
  const { ctx } = ctxWith(home);
  const staged = await handle(
    {
      op: 'stage',
      pick: {
        url: 'https://example.com/',
        selector: '#a',
        tag: 'div',
        rect: { x: 0, y: 0, width: 10, height: 10 },
        viewport: { width: 100, height: 100 },
        scale: 1,
        clipped: false,
        region: false,
        shotPng: PNG,
      },
    },
    ctx,
  );
  const reply = await handle({ op: 'attach', pickId: staged.pickId, name: 'evil<name>.exe', base64: 'eA==' }, ctx);
  assert.equal(reply.ok, false);
  assert.ok(reply.error.includes('evil<name>.exe'));
  const lines = readFileSync(join(home, 'bridge.log'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(lines.at(-1).error, 'attach refused');
  const text = readFileSync(join(home, 'bridge.log'), 'utf8');
  assert.ok(!text.includes('evil') && !text.includes('exe'));
});

// An installed copy of the bridge (so config.json is read) with the given config; returns its host.mjs path.
function installedHost(config) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'p2c ids-')));
  const base = join(root, 'pick-and-pass');
  const { dest } = installHost({
    src: fileURLToPath(new URL('../../bridge/', import.meta.url)),
    base,
    nmh: join(root, 'nmh'),
    node: process.execPath,
    config: { version: '1.0.0', home: join(root, 'home'), retentionDays: 7, bins: {}, ...config },
  });
  return join(dest, 'host.mjs');
}

function callInstalled(hostMjs, origin, home) {
  const child = spawn(process.execPath, [hostMjs, origin], {
    env: { ...process.env, PAP_HOME: home },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  child.stdin.end(encode({ op: 'ping' }));
  return readOne(child.stdout);
}

const PINNED = 'abcdefghijklmnopabcdefghijklmnop';
const STORE = 'ponmlkjihgfedcbaponmlkjihgfedcba';

test('ids-a: a configured store ID is accepted, an unknown one gets "unknown caller"', async () => {
  const host = installedHost({ extensionId: PINNED, storeIds: [STORE] });
  const home = mkdtempSync(join(tmpdir(), 'p2c-host-'));
  assert.equal((await callInstalled(host, `chrome-extension://${STORE}/`, home)).ok, true);
  assert.equal((await callInstalled(host, `chrome-extension://${PINNED}/`, home)).ok, true);
  const unknown = await callInstalled(host, `chrome-extension://${'a'.repeat(32)}/`, home);
  assert.deepEqual(unknown, { ok: false, error: 'unknown caller' });
});

test('ids-d: a path after the ID, a near-miss ID and a missing argument are refused', async () => {
  const host = installedHost({ extensionId: PINNED, storeIds: [STORE] });
  const home = mkdtempSync(join(tmpdir(), 'p2c-host-'));
  const bad = [
    `chrome-extension://${STORE}/x`,
    `chrome-extension://${STORE}`,
    ` chrome-extension://${STORE}/`,
    `chrome-extension://${STORE.slice(1)}/`,
    `chrome-extension://${STORE.slice(0, 31)}q/`,
    `chrome-extension://${STORE}a/`,
    `chrome-extension://${PINNED}/x`,
    '',
  ];
  for (const origin of bad) {
    assert.deepEqual(await callInstalled(host, origin, home), { ok: false, error: 'unknown caller' }, origin);
  }
});

test('log-a: a failed send logs a fixed class, never the folder path or rex stderr', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-host-'));
  const { ctx, state } = ctxWith(home);
  const claude = join(home, 'claude');
  writeFileSync(claude, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  ctx.config.bins.claude = claude;
  const staged = await handle({ op: 'stage', pick: stagePick() }, ctx);
  assert.equal(staged.ok, true, staged.error);
  const folder = await handle(
    {
      op: 'send',
      pickId: staged.pickId,
      prompt: 'p',
      target: { kind: 'new-session', cwd: '/tmp/p2c-SECRET-folder-xyz' },
      submit: true,
    },
    ctx,
  );
  assert.equal(folder.ok, false);
  ctx.run = async () => ({ code: 1, stdout: '', stderr: 'SECRET-STDERR' });
  const rexFail = await handle(
    {
      op: 'send',
      pickId: staged.pickId,
      prompt: 'p',
      target: { kind: 'rex-pane', blockId: state.ids.A, sessionId: state.ids.S1 },
      submit: true,
    },
    ctx,
  );
  assert.equal(rexFail.ok, false);
  const logText = readFileSync(join(home, 'bridge.log'), 'utf8');
  assert.ok(logText.includes('"error":"folder not found"'), logText);
  assert.ok(logText.includes('"error":"rex failed"'), logText);
  assert.ok(!logText.includes('SECRET'), logText);
});

test('log-b: a validation error is still logged as is', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-host-'));
  const { ctx } = ctxWith(home);
  await handle({ op: 'send', pickId: 'bad', prompt: 'p', target: { kind: 'desktop' }, submit: true }, ctx);
  assert.ok(readFileSync(join(home, 'bridge.log'), 'utf8').includes('"error":"pickId is invalid"'));
});

test('ts-k: a timed-out terminal send logs "terminal did not start claude", never the folder or stderr', async () => {
  const { chmodSync } = await import('node:fs');
  const home = mkdtempSync(join(tmpdir(), 'p2c-host-'));
  const { ctx } = ctxWith(home);
  const apps = mkdtempSync(join(tmpdir(), 'p2c-apps-'));
  mkdirSync(join(apps, 'Terminal.app'));
  const claude = join(home, 'claude');
  writeFileSync(claude, '#!/bin/sh\nexit 0\n');
  chmodSync(claude, 0o755);
  const secretCwd = join(home, 'SECRET_FOLDER');
  mkdirSync(secretCwd);
  ctx.platform = 'darwin';
  ctx.config.appDirs = [apps];
  ctx.config.launchWaitMs = 200;
  ctx.config.bins = { ...ctx.config.bins, claude, osascript: '/usr/bin/osascript', open: '/usr/bin/open' };
  ctx.run = async () => ({ code: 0, stdout: 'ok', stderr: 'SECRET_STDERR' });
  const staged = await handle({ op: 'stage', pick: stagePick() }, ctx);
  const reply = await handle(
    {
      op: 'send',
      pickId: staged.pickId,
      prompt: 'hi',
      target: { kind: 'new-session', terminal: 'terminal', cwd: secretCwd },
      submit: true,
    },
    ctx,
  );
  assert.equal(reply.ok, false);
  assert.match(reply.error, /Terminal did not start Claude within 1 s/);
  const logText = readFileSync(join(home, 'bridge.log'), 'utf8');
  assert.ok(logText.includes('"error":"terminal did not start claude"'), logText);
  assert.ok(!logText.includes('SECRET_FOLDER'));
  assert.ok(!logText.includes('SECRET_STDERR'));
});
