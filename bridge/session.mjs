import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { stripControl } from './message.mjs';
import { EFFORTS, MODELS } from './validate.mjs';

// --model and --effort for claude, only from the fixed lists: a free string never reaches argv (the bridge checks again).
export function sessionFlags(target) {
  const { model, effort } = target;
  if (model && !MODELS.includes(model)) throw new Error('target.model is not supported');
  if (effort && !EFFORTS.includes(effort)) throw new Error('target.effort is not supported');
  return [...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])];
}

// The folder of a new session: ~ expanded, symlinks resolved, must be a folder. cwd for messages, realCwd for claude.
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

// claude's last argv element: control characters stripped; a leading space keeps a prompt that starts with - from reading as a flag.
export function promptArg(text) {
  const stripped = stripControl(text);
  return stripped.startsWith('-') ? ` ${stripped}` : stripped;
}
