import * as rex from './rex.mjs';

export async function listTargets(ctx) {
  const { panes, sessions } = await rex.list(ctx);
  return { panes, sessions, desktop: false };
}

export function sendTo(ctx, target, input) {
  if (target.kind === 'rex-pane') return rex.send(ctx, target, input);
  if (target.kind === 'new-session') return rex.newSession(ctx, target, input);
  throw new Error(`Target kind ${target.kind} is not available yet`);
}
