import { mkdirSync, rmdirSync, statSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { claudeUsable } from '../claude-bin.mjs';
import { bracketed, field, stripControl } from '../message.mjs';
import { EFFORTS, MODELS } from '../validate.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const NEW_TIMEOUT_MS = 10000; // starting a window and claude takes longer than a block call
const LOCK_WAIT_MS = 10000;
const LOCK_STALE_MS = 15000;

// One send per pane at a time (each send is its own host process): a mkdir lock, so a second paste cannot land
// between the first one's paste and its Enter. The wait uses a real timer, never ctx.sleep.
async function withPaneLock(ctx, blockId, fn) {
  const root = join(ctx.config.home, 'picks');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = join(root, `.lock-rex-${blockId.slice('block:'.length)}`);
  for (const t0 = Date.now(); ; ) {
    try {
      mkdirSync(dir, { mode: 0o700 });
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    try {
      if (Date.now() - statSync(dir).mtimeMs > LOCK_STALE_MS) {
        rmdirSync(dir);
        continue;
      }
    } catch {
      continue;
    }
    if (Date.now() - t0 > LOCK_WAIT_MS)
      throw new Error('Another send to that pane is still running. Try again in a moment.');
    await sleep(50);
  }
  try {
    return await fn();
  } finally {
    try {
      rmdirSync(dir);
    } catch {}
  }
}

async function rex(ctx, args, input, timeoutMs) {
  let r;
  try {
    r = await ctx.run(ctx.config.bins.rex, args, {
      ...(input !== undefined && { input }),
      ...(timeoutMs && { timeoutMs }),
    });
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error('rex not found');
    throw err;
  }
  if (r.code !== 0) throw new Error(`rex ${args[0]} failed: ${r.stderr.trim().slice(0, 300)}`);
  return r.stdout;
}

async function rexJson(ctx, args) {
  const out = await rex(ctx, args);
  try {
    return JSON.parse(out);
  } catch {
    throw new Error(`rex ${args[0]} returned text that is not JSON`);
  }
}

const call = (ctx, sid, bid, method) => rexJson(ctx, ['block', 'call', '-s', sid, '-b', bid, method]);

export const isClaude = (fg) =>
  !!fg &&
  (fg.argv0 === 'claude' || /\/claude$/.test(fg.invoked_path ?? '') || /\/claude\/versions\//.test(fg.path ?? ''));

export const rootState = (records) =>
  (records ?? []).find((r) => !r.id && r.effective_app === 'claude-code')?.state ?? 'unknown';

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export async function list(ctx) {
  const ls = await rexJson(ctx, ['ls', '--json']);
  const sessions = (ls.sessions ?? []).map((s) => ({ sessionId: s.session_id, label: s.label }));
  const blocks = (
    await mapLimit(sessions, 8, async (s) => {
      try {
        const bl = await rexJson(ctx, ['block', 'ls', '-s', s.sessionId, '--json']);
        return (bl.blocks ?? []).map((b) => ({ s, b }));
      } catch {
        return [];
      }
    })
  ).flat();
  const panes = await mapLimit(blocks, 8, async ({ s, b }) => {
    try {
      const proc = await call(ctx, s.sessionId, b.block_id, 'process');
      if (!isClaude(proc.foreground)) return null;
      const [title, status] = await Promise.all([
        call(ctx, s.sessionId, b.block_id, 'title'),
        call(ctx, s.sessionId, b.block_id, 'program_status'),
      ]);
      return {
        kind: 'rex-pane',
        blockId: b.block_id,
        sessionId: s.sessionId,
        session: s.label,
        title: title.title ?? '',
        cwd: proc.foreground.cwd ?? '',
        state: rootState(status.records),
      };
    } catch {
      return null;
    }
  });
  return { panes: panes.filter(Boolean), sessions };
}

export async function send(ctx, target, { text, submit, requireClaude = true }) {
  const { sessionId: sid, blockId: bid } = target;
  let state = 'unknown';
  if (requireClaude) {
    const proc = await call(ctx, sid, bid, 'process');
    if (!isClaude(proc.foreground)) {
      throw new Error(`That pane is no longer running Claude Code (now: ${proc.foreground?.name ?? 'nothing'})`);
    }
    const status = await call(ctx, sid, bid, 'program_status');
    state = rootState(status.records);
    if (state === 'blocked') {
      throw new Error(
        'Claude in that pane is waiting for your answer (permission or question). Answer it, then send again.',
      );
    }
    const modes = await call(ctx, sid, bid, 'modes');
    if (!(modes.modes ?? []).some((m) => m.name === 'bracketed_paste' && m.set)) {
      throw new Error('That pane is not accepting pastes right now.');
    }
  }
  await withPaneLock(ctx, bid, async () => {
    await rex(ctx, ['block', 'call', '-s', sid, '-b', bid, 'write', '-'], JSON.stringify({ data: bracketed(text) }));
    await (ctx.sleep ?? sleep)(150);
    if (submit) await rex(ctx, ['send-key', '-s', sid, '-b', bid, 'enter']);
  });
  const label = field(target.label || basename(target.cwd ?? '') || 'Claude', 200);
  const queued = state === 'working';
  return { detail: queued ? `Queued in ${label} (Claude is working)` : `Sent to ${label}`, queued };
}

// --model and --effort for claude, only from the fixed lists: a free string never reaches argv (the bridge checks again).
export function sessionFlags(target) {
  const { model, effort } = target;
  if (model && !MODELS.includes(model)) throw new Error('target.model is not supported');
  if (effort && !EFFORTS.includes(effort)) throw new Error('target.effort is not supported');
  return [...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])];
}

// A new Claude in the target's folder: a window in an existing session, or a new session when Rex has none.
// text goes to claude as one argv element (no terminal paste); it is stripped again so no control byte survives.
export async function newSession(ctx, target, { text }) {
  const claudeBin = ctx.config.bins.claude;
  if (!claudeUsable(claudeBin)) throw new Error('claude not found');
  const cwd = target.cwd === '~' || target.cwd.startsWith('~/') ? homedir() + target.cwd.slice(1) : target.cwd;
  let realCwd;
  try {
    realCwd = await realpath(cwd);
    if (!(await stat(realCwd)).isDirectory()) throw new Error('not a directory');
  } catch {
    throw new Error(`Folder not found: ${target.cwd}`);
  }
  // A leading space keeps claude from reading a prompt that starts with - as a flag.
  const stripped = stripControl(text);
  const prompt = stripped.startsWith('-') ? ` ${stripped}` : stripped;
  const flags = sessionFlags(target);
  const { sessions = [] } = await rexJson(ctx, ['ls', '--json']);
  const sid = sessions.find((s) => s.session_id === target.sessionId)?.session_id ?? sessions[0]?.session_id;
  if (sid === undefined) {
    await rex(
      ctx,
      ['new', 'claude', '-c', realCwd, '--json', '--', claudeBin, ...flags, prompt],
      undefined,
      NEW_TIMEOUT_MS,
    );
  } else {
    const label = `claude-${field(basename(realCwd) || realCwd, 100)}`;
    await rex(
      ctx,
      ['window', 'new', '-s', sid, '-c', realCwd, '--json', label, '--', claudeBin, ...flags, prompt],
      undefined,
      NEW_TIMEOUT_MS,
    );
  }
  return { detail: `Started Claude in ${field(basename(cwd) || cwd, 200)}` };
}
