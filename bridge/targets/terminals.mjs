// Detecting terminals that can start a new Claude session (D6). No PATH search at run time: macOS apps are found
// as bundles in config.appDirs, and CLIs only as absolute executable paths in config.bins (written by install or env).
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentById } from '../agent-list.mjs';
import { binUsable } from '../claude-bin.mjs';
import { cancelLaunch, LAUNCH_TOKEN, LAUNCH_TTL_MS, launchPending, newToken, writeLaunch } from '../launch-file.mjs';
import { field } from '../message.mjs';
import { agentArgv, promptArg, resolveCwd } from '../session.mjs';
import { TERMINALS } from '../terminal-list.mjs';
import { isPickId } from '../validate.mjs';

const LAUNCH = fileURLToPath(new URL('../launch.mjs', import.meta.url));
const POLL_MS = 100;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const LINUX_GUI = new Set(['ghostty', 'kitty', 'wezterm', 'alacritty', 'rio', 'gnome-terminal', 'konsole']);

const SAFE_POSIX = /^\/[\p{L}\p{M}\p{N} _./@+,=-]*$/u;
const SAFE_WIN = /^[A-Za-z]:\\[\p{L}\p{M}\p{N} _.\\()@+,=-]*$/u;
export const UNSAFE_PATH =
  'Cannot start a terminal: the node or bridge path holds a character a terminal command cannot carry (a quote, $, `, \\, ;, a line break or similar). Install Node.js and pick-and-pass under plain folder names, then run "just install" again.';
export const SPACE_PATH =
  'Cannot start a terminal: x-terminal-emulator splits its command at spaces, and the node or bridge path has one. Choose another terminal.';

export function checkPaths(platform, paths) {
  const re = platform === 'win32' ? SAFE_WIN : SAFE_POSIX;
  for (const p of paths) if (typeof p !== 'string' || !re.test(p)) throw new Error(UNSAFE_PATH);
}

// The one command string a terminal runs through a shell (Terminal's do script, iTerm2's command, tmux new-window):
// two single-quoted SAFE_POSIX paths (no quote, backslash, $, ` or line break, so sh, bash, zsh and fish read it
// alike), then the pick id and the token, which match fixed patterns. No prompt, folder or model text, ever.
export function shellCommand({ node, launch, pickId, token }) {
  checkPaths('posix', [node, launch]);
  if (!isPickId(pickId) || !LAUNCH_TOKEN.test(token)) throw new Error('launch id is invalid');
  return `'${node}' '${launch}' ${pickId} ${token}`;
}

export const TERMINAL_JXA =
  "function run(argv){const t=Application('Terminal');t.activate();t.doScript(argv[0]);return 'ok'}";
export const ITERM_JXA =
  "function run(argv){const i=Application('iTerm');i.activate();i.createWindowWithDefaultProfile({command:argv[0]});return 'ok'}";

export function commandFor(found, { platform, bins, node, launch, pickId, token }) {
  if (found.id === 'rex') throw new Error('Rex starts through rex.newSession');
  checkPaths(platform, [node, launch]);
  if (!isPickId(pickId) || !LAUNCH_TOKEN.test(token)) throw new Error('launch id is invalid');
  const argv = [node, launch, pickId, token];
  if (found.id === 'terminal' && platform === 'darwin') {
    return {
      via: 'run',
      file: bins.osascript,
      args: ['-l', 'JavaScript', '-e', TERMINAL_JXA, shellCommand({ node, launch, pickId, token })],
    };
  }
  if (found.id === 'iterm2' && platform === 'darwin') {
    return {
      via: 'run',
      file: bins.osascript,
      args: ['-l', 'JavaScript', '-e', ITERM_JXA, shellCommand({ node, launch, pickId, token })],
    };
  }
  if (found.id === 'ghostty' && platform === 'darwin') {
    return { via: 'run', file: bins.open, args: ['-na', found.app, '--args', '-e', ...argv] };
  }
  if (found.id === 'kitty' && platform === 'darwin') {
    return { via: 'run', file: bins.open, args: ['-na', found.app, '--args', ...argv] };
  }
  if (found.id === 'wezterm' && platform === 'darwin') {
    return { via: 'run', file: bins.open, args: ['-na', found.app, '--args', 'start', '--', ...argv] };
  }
  if ((found.id === 'alacritty' || found.id === 'rio') && platform === 'darwin') {
    return { via: 'run', file: bins.open, args: ['-na', found.app, '--args', '-e', ...argv] };
  }
  if (found.id === 'tmux' && (platform === 'darwin' || platform === 'linux')) {
    return { via: 'run', file: found.bin, args: ['new-window', shellCommand({ node, launch, pickId, token })] };
  }
  if (found.id === 'zellij' && (platform === 'darwin' || platform === 'linux')) {
    if (!found.session || found.session.startsWith('-')) throw new Error('No live Zellij session');
    return { via: 'run', file: found.bin, args: ['--session', found.session, 'action', 'new-pane', '--', ...argv] };
  }
  if (found.id === 'ghostty' && platform === 'linux') return { via: 'detach', file: found.bin, args: ['-e', ...argv] };
  if (found.id === 'kitty' && platform === 'linux') return { via: 'detach', file: found.bin, args: argv };
  if (found.id === 'wezterm' && (platform === 'linux' || platform === 'win32')) {
    return { via: 'detach', file: found.bin, args: ['start', '--', ...argv] };
  }
  if ((found.id === 'alacritty' || found.id === 'rio') && (platform === 'linux' || platform === 'win32')) {
    return { via: 'detach', file: found.bin, args: ['-e', ...argv] };
  }
  if (found.id === 'gnome-terminal' && platform === 'linux') {
    return { via: 'detach', file: found.bin, args: ['--', ...argv] };
  }
  if (found.id === 'konsole' && platform === 'linux') return { via: 'detach', file: found.bin, args: ['-e', ...argv] };
  if (found.id === 'x-terminal-emulator' && platform === 'linux') {
    if (node.includes(' ') || launch.includes(' ')) throw new Error(SPACE_PATH);
    return { via: 'detach', file: found.bin, args: ['-e', ...argv] };
  }
  if (found.id === 'wt' && platform === 'win32') {
    return { via: 'detach', file: found.bin, args: ['-w', 'new', 'new-tab', ...argv] };
  }
  throw new Error(`Unsupported terminal ${found.id} on ${platform}`);
}

export function findTerminals(platform, config) {
  const found = [];
  const appDirs = config.appDirs ?? [];
  for (const t of TERMINALS) {
    if (t.id === 'rex' || !t.os.includes(platform)) continue;
    if (platform === 'darwin' && t.app) {
      const app = appDirs.map((dir) => join(dir, t.app)).find((p) => existsSync(p));
      if (app) found.push({ id: t.id, name: t.name, app });
      continue;
    }
    const bin = config.bins?.[t.id];
    if (binUsable(bin, platform)) found.push({ id: t.id, name: t.name, bin });
  }
  const hasLinuxGui = found.some((t) => LINUX_GUI.has(t.id));
  return hasLinuxGui ? found.filter((t) => t.id !== 'x-terminal-emulator') : found;
}

// First active (non-exited) session name from `zellij list-sessions --no-formatting`, preferring `(current)`.
export function parseZellijSession(stdout) {
  const active = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.includes('(EXITED')) continue;
    const name = line.split(/\s+/)[0];
    if (!name || name.startsWith('-')) continue;
    if (line.includes('(current)')) return name;
    active.push(name);
  }
  return active[0] ?? null;
}

export async function detectTerminals(ctx) {
  let found = findTerminals(ctx.platform ?? process.platform, ctx.config);
  const tmux = found.find((t) => t.id === 'tmux');
  const zellij = found.find((t) => t.id === 'zellij');
  const checks = [];
  let tmuxLive = false;
  let zellijSession = null;
  if (tmux) {
    checks.push(
      ctx
        .run(tmux.bin, ['list-sessions', '-F', '#{session_id}'], { timeoutMs: 1000 })
        .then((r) => {
          tmuxLive = r.code === 0 && r.stdout.trim().length > 0;
        })
        .catch(() => {}),
    );
  }
  if (zellij) {
    checks.push(
      ctx
        .run(zellij.bin, ['list-sessions', '--no-formatting'], { timeoutMs: 1000 })
        .then((r) => {
          if (r.code === 0) zellijSession = parseZellijSession(r.stdout);
        })
        .catch(() => {}),
    );
  }
  if (checks.length) await Promise.all(checks);
  if (tmux && !tmuxLive) found = found.filter((t) => t.id !== 'tmux');
  if (zellij) {
    found = zellijSession
      ? found.map((t) => (t.id === 'zellij' ? { ...t, session: zellijSession } : t))
      : found.filter((t) => t.id !== 'zellij');
  }
  return found;
}

export const terminalList = (found) => found.map(({ id, name }) => ({ id, name }));

export async function start(ctx, target, { text, dir, pickId }) {
  const platform = ctx.platform ?? process.platform;
  const spec = TERMINALS.find((t) => t.id === target.terminal);
  const found = spec ? (await detectTerminals(ctx)).find((t) => t.id === spec.id) : undefined;
  if (!found) throw new Error(`${spec?.name ?? target.terminal} is not available on this computer.`);
  const agent = agentById(target.agent ?? 'claude');
  if (!agent) throw new Error('target.agent is not supported');
  if (!binUsable(ctx.config.bins?.[agent.id], platform)) throw new Error(`${agent.bin} not found`);
  const { cwd, realCwd } = await resolveCwd(target.cwd);
  const hasShot = existsSync(join(dir, 'shot.png'));
  agentArgv(target, { prompt: text, dir, hasShot });
  const token = newToken();
  const cmd = commandFor(found, {
    platform,
    bins: ctx.config.bins,
    node: ctx.node ?? process.execPath,
    launch: ctx.launch ?? LAUNCH,
    pickId,
    token,
  });
  const label = agent.id === 'claude' ? 'Claude' : agent.name;
  const detail = `Started ${label} in ${field(basename(cwd) || cwd, 200)} (${spec.name})`;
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
    if (cmd.via === 'run') {
      const r = await ctx.run(cmd.file, cmd.args, { timeoutMs: wait });
      if (r.code !== 0 && launchPending(dir, token)) {
        if (platform === 'darwin' && r.stderr.includes('-1743')) {
          throw new Error(
            `macOS did not allow your browser to control ${spec.name}. Allow it in System Settings > Privacy & Security > Automation, then send again.`,
          );
        }
        throw new Error(`Could not open ${spec.name}: ${r.stderr.trim().slice(0, 300) || `exit code ${r.code}`}`);
      }
    } else {
      await ctx.spawnDetached(cmd.file, cmd.args);
    }
    for (let waited = 0; waited < wait; waited += POLL_MS) {
      if (!launchPending(dir, token)) return { detail };
      await (ctx.sleep ?? sleep)(POLL_MS);
    }
    if (!launchPending(dir, token)) return { detail };
    if (cancelLaunch(dir, token)) {
      throw new Error(
        `${spec.name} did not start ${label} within ${Math.ceil(wait / 1000)} s, so the launch was cancelled. Check ${spec.name}, then send again.`,
      );
    }
    return { detail };
  } finally {
    cancelLaunch(dir, token);
  }
}
