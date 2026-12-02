import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { agentById, detectPaneAgent } from '../agent-list.mjs';
import { binUsable } from '../claude-bin.mjs';
import { bracketed, field } from '../message.mjs';
import { agentArgv, resolveCwd, sessionFlags } from '../session.mjs';
import { ensureDir } from '../store.mjs';

export { sessionFlags };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const CALL_MS = 5000; // run's default per call
const NEW_TIMEOUT_MS = 10000; // starting a window and claude takes longer than a block call
const PREFLIGHT_MS = 10000; // the three checks before a paste, together
const RECHECK_MS = 3000; // inside-lock re-verification after waiting for another send (3 s + 10.15 s < 15 s stale)
const LOCK_WAIT_MS = 5000;
const LOCK_STALE_MS = 15000; // above the paste phase: PASTE_MS
const TAKE_STALE_MS = 5000;
const SETTLE_MS = 150;
const PASTE_MS = CALL_MS + SETTLE_MS + CALL_MS; // write, pause, Enter: the longest a held lock can last
const PASTE_NEED_MS = PASTE_MS + 50; // a send starts its paste only with this much of the host deadline left
const TIMEOUT_MSG = 'Rex did not answer in time; nothing was sent';

const nowMs = (ctx) => ctx.nowMs?.() ?? Date.now();
const remaining = (ctx) => (ctx.deadline === undefined ? Infinity : ctx.deadline - nowMs(ctx));

// A mkdir lock: true when this call made the folder.
function mkLock(dir) {
  try {
    mkdirSync(dir, { mode: 0o700 });
    return true;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    return false;
  }
}

const ageMs = (dir) => Date.now() - lstatSync(dir).mtimeMs;

function writeLockToken(dir) {
  const token = randomUUID();
  try {
    writeFileSync(join(dir, 'token'), token, { mode: 0o600 });
    return token;
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

function releaseLock(dir, token) {
  try {
    if (readFileSync(join(dir, 'token'), 'utf8') === token) rmSync(dir, { recursive: true, force: true });
  } catch {}
}

// Serializes pane-lock release with tryLock's stale takeover via <dir>.take so a token check and rmSync cannot
// straddle a takeover. If <dir>.take stays held past the brief wait, a takeover is already replacing <dir>.
async function releasePaneLock(dir, token) {
  const takeDir = `${dir}.take`;
  for (let i = 0; i < 20; i++) {
    if (mkLock(takeDir)) {
      let takeToken;
      try {
        takeToken = writeLockToken(takeDir);
        releaseLock(dir, token);
      } catch {
      } finally {
        if (takeToken) releaseLock(takeDir, takeToken);
      }
      return;
    }
    try {
      if (ageMs(takeDir) > TAKE_STALE_MS) rmSync(takeDir, { recursive: true, force: true });
    } catch {}
    await sleep(10);
  }
}

// Takes the lock folder; returns the token written in it, or null when someone else holds it. A stale lock is removed
// only while holding a second lock (<dir>.take), so two senders cannot both remove it and both win.
function tryLock(dir) {
  if (mkLock(dir)) return writeLockToken(dir);
  try {
    if (ageMs(dir) <= LOCK_STALE_MS) return null;
    const takeDir = `${dir}.take`;
    if (!mkLock(takeDir)) {
      if (ageMs(takeDir) > TAKE_STALE_MS) rmSync(takeDir, { recursive: true, force: true });
      return null;
    }
    const takeToken = writeLockToken(takeDir);
    try {
      if (ageMs(dir) > LOCK_STALE_MS) rmSync(dir, { recursive: true, force: true });
      return mkLock(dir) ? writeLockToken(dir) : null;
    } finally {
      releaseLock(takeDir, takeToken);
    }
  } catch {
    return null; // a folder vanished while looking: look again
  }
}

// One send per pane at a time (each send is its own host process): a mkdir lock, so a second paste cannot land
// between the first one's paste and its Enter. The wait uses a real timer, never ctx.sleep. The wait leaves the paste
// phase its time before the host deadline; a lock taken over by another sender is not removed by the old holder.
async function withPaneLock(ctx, blockId, fn) {
  if (!/^block:[0-9a-f-]{36}$/.test(blockId)) throw new Error('That pane id is not valid.');
  ensureDir(ctx.config.home);
  const root = join(ctx.config.home, 'picks');
  ensureDir(root);
  const dir = join(root, `.lock-rex-${blockId.slice('block:'.length)}`);
  const waitMs = Math.min(LOCK_WAIT_MS, remaining(ctx) - PASTE_NEED_MS);
  if (waitMs < 0) throw new Error(TIMEOUT_MSG);
  let token = null;
  let waited = false;
  for (const t0 = Date.now(); ; ) {
    token = tryLock(dir);
    if (token) break;
    if (Date.now() - t0 > waitMs) throw new Error('Another send to that pane is still running. Try again in a moment.');
    waited = true;
    await sleep(50);
  }
  try {
    if (remaining(ctx) < PASTE_NEED_MS) throw new Error(TIMEOUT_MSG);
    return await fn(waited);
  } finally {
    await releasePaneLock(dir, token);
  }
}

// Calls that must still run once a paste has begun: their own time limit, not the host deadline.
async function rexRaw(ctx, args, input, timeoutMs) {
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

// A call before any paste: its time limit never passes the host deadline (ctx.deadline).
function rex(ctx, args, input, timeoutMs = CALL_MS) {
  const left = remaining(ctx);
  if (left <= 0) throw new Error(TIMEOUT_MSG);
  return rexRaw(ctx, args, input, Math.max(1, Math.min(timeoutMs, Math.floor(left))));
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
      const agent = detectPaneAgent(proc.foreground);
      if (!agent) return null;
      const [title, status] = await Promise.all([
        call(ctx, s.sessionId, b.block_id, 'title'),
        call(ctx, s.sessionId, b.block_id, 'program_status'),
      ]);
      return {
        kind: 'rex-pane',
        agent,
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

async function checkPane(ctx, sid, bid) {
  const proc = await call(ctx, sid, bid, 'process');
  if (!detectPaneAgent(proc.foreground)) {
    throw new Error(`That pane is no longer running Claude Code (now: ${proc.foreground?.name ?? 'nothing'})`);
  }
  const status = await call(ctx, sid, bid, 'program_status');
  const state = rootState(status.records);
  if (state === 'blocked') {
    throw new Error(
      'Claude in that pane is waiting for your answer (permission or question). Answer it, then send again.',
    );
  }
  const modes = await call(ctx, sid, bid, 'modes');
  if (!(modes.modes ?? []).some((m) => m.name === 'bracketed_paste' && m.set)) {
    throw new Error('That pane is not accepting pastes right now.');
  }
  return state;
}

export async function send(ctx, target, { text, submit, requireClaude = true }) {
  const { sessionId: sid, blockId: bid } = target;
  let state = 'unknown';
  if (requireClaude) {
    const pre = { ...ctx, deadline: Math.min(ctx.deadline ?? Infinity, nowMs(ctx) + PREFLIGHT_MS) };
    state = await checkPane(pre, sid, bid);
  }
  await withPaneLock(ctx, bid, async (waited) => {
    // Another send held the pane while we waited: re-verify Claude is still running, unblocked and accepting pastes.
    if (requireClaude && waited) {
      const budget = Math.min(RECHECK_MS, remaining(ctx) - PASTE_NEED_MS);
      if (budget <= 0) throw new Error(TIMEOUT_MSG);
      state = await checkPane({ ...ctx, deadline: nowMs(ctx) + budget }, sid, bid);
      if (remaining(ctx) < PASTE_NEED_MS) throw new Error(TIMEOUT_MSG);
    }
    // Once the paste has begun it finishes (at most PASTE_MS), whatever the host deadline says.
    await rexRaw(
      ctx,
      ['block', 'call', '-s', sid, '-b', bid, 'write', '-'],
      JSON.stringify({ data: bracketed(text) }),
      CALL_MS,
    );
    await (ctx.sleep ?? sleep)(SETTLE_MS);
    if (submit) await rexRaw(ctx, ['send-key', '-s', sid, '-b', bid, 'enter'], undefined, CALL_MS);
  });
  const label = field(target.label || basename(target.cwd ?? '') || 'Claude', 200);
  const queued = state === 'working';
  return { detail: queued ? `Queued in ${label} (Claude is working)` : `Sent to ${label}`, queued };
}

// A new agent session in the target's folder: a window in an existing session, or a new session when Rex has none.
// text goes to the agent CLI as argv (no terminal paste); it is stripped again so no control byte survives.
export async function newSession(ctx, target, { text, dir } = {}) {
  const agent = agentById(target.agent ?? 'claude');
  if (!agent) throw new Error('target.agent is not supported');
  const agentBin = ctx.config.bins[agent.id];
  if (!binUsable(agentBin)) throw new Error(`${agent.bin} not found`);
  const { cwd, realCwd } = await resolveCwd(target.cwd);
  const hasShot = Boolean(dir && existsSync(join(dir, 'shot.png')));
  const { argv } = agentArgv(target, { prompt: text, dir, hasShot });
  const { sessions = [] } = await rexJson(ctx, ['ls', '--json']);
  const sid = sessions.find((s) => s.session_id === target.sessionId)?.session_id ?? sessions[0]?.session_id;
  if (sid === undefined) {
    await rex(ctx, ['new', agent.bin, '-c', realCwd, '--json', '--', agentBin, ...argv], undefined, NEW_TIMEOUT_MS);
  } else {
    const label = `${agent.bin}-${field(basename(realCwd) || realCwd, 100)}`;
    await rex(
      ctx,
      ['window', 'new', '-s', sid, '-c', realCwd, '--json', label, '--', agentBin, ...argv],
      undefined,
      NEW_TIMEOUT_MS,
    );
  }
  const name = agent.id === 'claude' ? 'Claude' : agent.name;
  return { detail: `Started ${name} in ${field(basename(cwd) || cwd, 200)}` };
}
