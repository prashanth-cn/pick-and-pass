import { agentList, detectAgents } from '../agent-list.mjs';
import * as clipboard from './clipboard.mjs';
import * as desktop from './desktop.mjs';
import * as herdr from './herdr.mjs';
import * as mod from './mod.mjs';
import * as rex from './rex.mjs';
import { detectTerminals, start as startTerminal, terminalList } from './terminals.mjs';

// Rex is optional; only Rex and Claude desktop are macOS/Linux-only here.
const isWin = (ctx) => (ctx.platform ?? process.platform) === 'win32';

export async function listTargets(ctx) {
  let mods = [];
  try {
    ({ mods } = mod.list(ctx)); // a broken mod folder must not hide the Rex panes
  } catch {}
  let panes = [];
  let herdrPanes = [];
  let sessions = [];
  let rexOk = false;
  let herdrOk = false;
  let rexError;
  const rexPart = async () => {
    if (isWin(ctx)) return;
    try {
      ({ panes, sessions } = await rex.list(ctx));
      rexOk = true;
    } catch (err) {
      if (err.message !== 'rex not found') rexError = err.message;
    }
  };
  const herdrPart = async () => {
    if (isWin(ctx)) return;
    try {
      ({ panes: herdrPanes } = await herdr.list(ctx));
      herdrOk = true;
    } catch {}
  };
  const [, , others] = await Promise.all([rexPart(), herdrPart(), detectTerminals(ctx)]);
  // One entry per Claude: a mod session inside a Rex pane takes the pane's title and session, and the pane is dropped.
  const byBlock = new Map(mods.filter((m) => m.rexBlock).map((m) => [m.rexBlock, m]));
  for (const p of panes) {
    const m = byBlock.get(p.blockId);
    if (!m) continue;
    Object.assign(m, { title: p.title, session: p.session, rexSessionId: p.sessionId });
    if (p.state === 'blocked') m.state = 'blocked';
  }
  return {
    mods,
    panes: [...panes.filter((p) => !byBlock.has(p.blockId)), ...herdrPanes],
    sessions,
    desktop: desktop.available(ctx),
    terminals: [
      ...(rexOk ? [{ id: 'rex', name: 'Rex' }] : []),
      ...(herdrOk ? [{ id: 'herdr', name: 'Herdr' }] : []),
      ...terminalList(others),
    ],
    agents: agentList(detectAgents(ctx.config.bins)),
    ...(rexError && { rexError }),
  };
}

export function sendTo(ctx, target, input) {
  if (target.kind === 'mod') return mod.send(ctx, target, input);
  if (target.kind === 'clipboard') return clipboard.send(ctx, target, input);
  if (target.kind === 'herdr-pane') return herdr.send(ctx, target, input);
  if (target.kind === 'new-session' && target.terminal === 'herdr') return herdr.newSession(ctx, target, input);
  if (target.kind === 'new-session' && (target.terminal ?? 'rex') !== 'rex') return startTerminal(ctx, target, input);
  if (isWin(ctx)) return Promise.reject(new Error(`Target kind ${target.kind} is not available on Windows`));
  if (target.kind === 'rex-pane') return rex.send(ctx, target, input);
  if (target.kind === 'new-session') return rex.newSession(ctx, target, input);
  if (target.kind === 'desktop') return desktop.send(ctx, target, input);
  throw new Error(`Target kind ${target.kind} is not available yet`);
}
