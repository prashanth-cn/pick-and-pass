import * as desktop from './desktop.mjs';
import * as mod from './mod.mjs';
import * as rex from './rex.mjs';

// Rex, the new-session target and Claude desktop are macOS-only here; on Windows only the mod targets exist.
const isWin = (ctx) => (ctx.platform ?? process.platform) === 'win32';

export async function listTargets(ctx) {
  let mods = [];
  try {
    ({ mods } = mod.list(ctx)); // a broken mod folder must not hide the Rex panes
  } catch {}
  let panes = [];
  let sessions = [];
  let rexError;
  try {
    if (!isWin(ctx)) ({ panes, sessions } = await rex.list(ctx));
  } catch (err) {
    if (mods.length === 0) throw err;
    rexError = err.message;
  }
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
    panes: panes.filter((p) => !byBlock.has(p.blockId)),
    sessions,
    desktop: desktop.available(ctx),
    ...(rexError && { rexError }),
  };
}

export function sendTo(ctx, target, input) {
  if (target.kind === 'mod') return mod.send(ctx, target, input);
  if (isWin(ctx)) return Promise.reject(new Error(`Target kind ${target.kind} is not available on Windows`));
  if (target.kind === 'rex-pane') return rex.send(ctx, target, input);
  if (target.kind === 'new-session') return rex.newSession(ctx, target, input);
  if (target.kind === 'desktop') return desktop.send(ctx, target, input);
  throw new Error(`Target kind ${target.kind} is not available yet`);
}
