import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { agentById } from './agent-list.mjs';
import { stripControl } from './message.mjs';
import { EFFORTS, MODELS } from './validate.mjs';

// --model and --effort for claude, only from the fixed lists: a free string never reaches argv (the bridge checks again).
export function sessionFlags(target) {
  const { model, effort } = target;
  if (model && !MODELS.includes(model)) throw new Error('target.model is not supported');
  if (effort && !EFFORTS.includes(effort)) throw new Error('target.effort is not supported');
  return [...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])];
}

// Validates agent/model/effort against the agent registry and builds the CLI argv for a new session (L2, L3).
export function agentArgv(target, { prompt, dir, hasShot = false } = {}) {
  const agent = agentById(target.agent ?? 'claude');
  if (!agent) throw new Error('target.agent is not supported');
  const { model, effort } = target;
  if (model && !agent.models.includes(model)) throw new Error('target.model is not supported');
  if (effort && !agent.efforts.includes(effort)) throw new Error('target.effort is not supported');
  return {
    agent,
    argv: agent.buildArgv({ model, effort, prompt: promptArg(prompt ?? ''), dir, hasShot }),
  };
}

// The folder of a new session: ~ expanded, symlinks resolved, must be a folder. cwd for messages, realCwd for the agent.
export async function resolveCwd(target) {
  const cwd = target === '~' || target.startsWith('~/') ? homedir() + target.slice(1) : target;
  let realCwd;
  try {
    realCwd = await realpath(cwd);
    if (!(await stat(realCwd)).isDirectory()) throw new Error('not a directory');
  } catch {
    throw new Error(`Folder not found: ${target}`);
  }
  return { cwd, realCwd };
}

// Last prompt argv element: control characters stripped; a leading space keeps a prompt that starts with - from reading as a flag.
export function promptArg(text) {
  const stripped = stripControl(text);
  return stripped.startsWith('-') ? ` ${stripped}` : stripped;
}
