// Herdr target (herdr-core / hc + optional herdr-app): lists running coding-agent terminals, sends picks via
// `herdr-core send` (refusing blocked terminals, never passing --force), and starts new sessions in Herdr using a
// 0600 launch file + bridge/launch.mjs (L2, L3, L7).
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentById } from '../agent-list.mjs';
import { binUsable } from '../claude-bin.mjs';
import { cancelLaunch, LAUNCH_TOKEN, LAUNCH_TTL_MS, launchPending, newToken, writeLaunch } from '../launch-file.mjs';
import { field, stripControl } from '../message.mjs';
import { agentArgv, promptArg, resolveCwd } from '../session.mjs';

const LAUNCH = fileURLToPath(new URL('../launch.mjs', import.meta.url));
const CALL_MS = 5000;
const SEND_MS = 10000;
const POLL_MS = 100;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const HERDR_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;

const AGENT_MAP = {
  claude: 'claude',
  'claude-code': 'claude',
  codex: 'codex',
  antigravity: 'agy',
  agy: 'agy',
};

export function herdrAgent(name) {
  if (typeof name !== 'string') return null;
  return AGENT_MAP[name.toLowerCase()] ?? null;
}

export function herdrState(status) {
  return status === 'idle' || status === 'working' || status === 'blocked' ? status : 'unknown';
}

// `herdr-core ls --json` uses flat `agent`/`status` strings; `herdr-core get --json` uses
// `status: { app, state }` and `foreground: { name, argv }`.
export function herdrInfoAgent(info) {
  return (
    herdrAgent(info?.agent) ??
    herdrAgent(info?.status?.app) ??
    herdrAgent(info?.foreground?.name) ??
    herdrAgent(info?.foreground?.argv?.[0])
  );
}

export function herdrInfoState(info) {
  const s = typeof info?.status === 'object' && info.status !== null ? info.status.state : info?.status;
  return herdrState(s);
}

function herdrBin(ctx) {
  const bin = ctx.config.bins?.herdr;
  return binUsable(bin, ctx.platform ?? process.platform) ? bin : null;
}

async function herdrJson(ctx, args, timeoutMs = CALL_MS) {
  const bin = herdrBin(ctx);
  if (!bin) throw new Error('herdr not found');
  let r;
  try {
    r = await ctx.run(bin, args, { timeoutMs });
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error('herdr not found');
    throw err;
  }
  if (r.code !== 0)
    throw new Error(
      `herdr ${args[0]} failed: ${String(r.stderr ?? '')
        .trim()
        .slice(0, 300)}`,
    );
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new Error(`herdr ${args[0]} returned text that is not JSON`);
  }
}

export async function list(ctx) {
  const data = await herdrJson(ctx, ['ls', '--json']);
  const panes = [];
  for (const t of data?.terminals ?? []) {
    if (t?.state !== 'live') continue;
    const agent = herdrAgent(t.agent);
    if (!agent || typeof t.address !== 'string' || !HERDR_ID.test(t.address)) continue;
    const cwd = typeof t.cwd === 'string' ? t.cwd : '';
    const title = (typeof t.name === 'string' && t.name) || basename(cwd) || t.address;
    panes.push({
      kind: 'herdr-pane',
      agent,
      herdrId: t.address,
      title,
      session: typeof t.where === 'string' ? t.where : '',
      cwd,
      state: herdrState(t.status),
    });
  }
  return { panes };
}

export async function send(ctx, target, { text }) {
  const id = target?.herdrId;
  if (typeof id !== 'string' || !HERDR_ID.test(id)) throw new Error('That Herdr terminal id is not valid.');
  const bin = herdrBin(ctx);
  if (!bin) throw new Error('herdr not found');
  const info = await herdrJson(ctx, ['get', '--json', '--', id]);
  const agentId = herdrInfoAgent(info);
  if (info?.state !== 'live' || !agentId) {
    throw new Error('That Herdr terminal is no longer running a coding agent.');
  }
  const state = herdrInfoState(info);
  if (state === 'blocked') {
    throw new Error(
      'The agent in that Herdr terminal is waiting for your answer (permission or question). Answer it, then send again.',
    );
  }
  const clean = stripControl(text);
  let r;
  try {
    r = await ctx.run(bin, ['send', '--', id, clean], { timeoutMs: SEND_MS });
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error('herdr not found');
    throw err;
  }
  if (r.code !== 0) {
    throw new Error(
      `herdr send failed: ${
        String(r.stderr ?? '')
          .trim()
          .slice(0, 300) || `exit code ${r.code}`
      }`,
    );
  }
  const agent = agentById(agentId);
  const agentName = agent?.id === 'claude' ? 'Claude' : (agent?.name ?? 'Agent');
  const label = field(target.label || basename(target.cwd ?? '') || id, 200);
  const queued = state === 'working';
  return { detail: queued ? `Queued in ${label} (${agentName} is working)` : `Sent to ${label}`, queued };
}

export async function newSession(ctx, target, { text, dir, pickId } = {}) {
  const platform = ctx.platform ?? process.platform;
  const bin = herdrBin(ctx);
  if (!bin) throw new Error('Herdr is not available on this computer.');
  const agent = agentById(target.agent ?? 'claude');
  if (!agent) throw new Error('target.agent is not supported');
  if (!binUsable(ctx.config.bins?.[agent.id], platform)) throw new Error(`${agent.bin} not found`);
  const { cwd, realCwd } = await resolveCwd(target.cwd);
  const hasShot = Boolean(dir && existsSync(join(dir, 'shot.png')));
  agentArgv(target, { prompt: text, dir, hasShot });
  const token = newToken();
  if (!LAUNCH_TOKEN.test(token)) throw new Error('launch id is invalid');
  const launchArgv = [ctx.node ?? process.execPath, ctx.launch ?? LAUNCH, pickId, token];
  const label = agent.id === 'claude' ? 'Claude' : agent.name;
  const detail = `Started ${label} in ${field(basename(cwd) || cwd, 200)} (Herdr)`;
  writeLaunch(dir, token, {
    v: 1,
    agent: agent.id,
    cwd: realCwd,
    hasShot,
    ...(target.model && { model: target.model }),
    ...(target.effort && { effort: target.effort }),
    text: promptArg(text),
    expiresAt: (ctx.now ? ctx.now().getTime() : Date.now()) + LAUNCH_TTL_MS,
  });
  const wait = ctx.config.launchWaitMs ?? 20000;
  try {
    let opened = false;
    const appBin = ctx.config.bins?.herdrApp;
    if (binUsable(appBin, platform)) {
      try {
        const appRes = await ctx.run(
          appBin,
          ['do', 'tab.new', '--folder', realCwd, '--argv', JSON.stringify(launchArgv)],
          { timeoutMs: CALL_MS },
        );
        if (appRes.code === 0) opened = true;
      } catch {}
    }
    if (!opened) {
      const r = await ctx.run(
        bin,
        ['run', '--bg', '--no-parent', '--no-notify', '--cwd', realCwd, '--', ...launchArgv],
        { timeoutMs: wait },
      );
      if (r.code !== 0 && launchPending(dir, token)) {
        throw new Error(
          `Could not open Herdr: ${
            String(r.stderr ?? '')
              .trim()
              .slice(0, 300) || `exit code ${r.code}`
          }`,
        );
      }
    }
    for (let waited = 0; waited < wait; waited += POLL_MS) {
      if (!launchPending(dir, token)) return { detail };
      await (ctx.sleep ?? sleep)(POLL_MS);
    }
    if (!launchPending(dir, token)) return { detail };
    if (cancelLaunch(dir, token)) {
      throw new Error(
        `Herdr did not start ${label} within ${Math.ceil(wait / 1000)} s, so the launch was cancelled. Check Herdr, then send again.`,
      );
    }
    return { detail };
  } finally {
    cancelLaunch(dir, token);
  }
}
