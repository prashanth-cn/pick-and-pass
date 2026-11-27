// A Node fake of the Claude Code mod API `$`. Runs the real mod/hooks/register.mjs. Test-only.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { register } from '../../mod/hooks/register.mjs';

const kindOf = (st) => (st.isSymbolicLink() ? 'other' : st.isFile() ? 'file' : st.isDirectory() ? 'dir' : 'other');

export function fakeSession({
  home,
  sessionId,
  cwd,
  rexBlock,
  submit = 'ok',
  fill = { isFilled: true },
  draft = '',
  read = 'ok',
  auto = false,
  scale = 0.01,
  p2cHome,
  localAppData,
  xdgCache,
  macCache = true,
}) {
  const hooks = {};
  const on = (event, hook) => {
    hooks[event] = hook;
    return { catch() {} };
  };
  register(on, {});
  if (macCache && home) mkdirSync(join(home, 'Library', 'Caches', 'pick-to-claude'), { recursive: true });

  let id = sessionId;
  let every; // { fn, interval }
  const submitted = [];
  const filled = [];
  const timer = { cancelled: 0 };

  const $ = {
    env: {
      get: async (name) =>
        ({ HOME: home, REX_BLOCK: rexBlock, P2C_HOME: p2cHome, LOCALAPPDATA: localAppData, XDG_CACHE_HOME: xdgCache })[
          name
        ],
    },
    session: { id: async () => id, cwd: async () => cwd },
    clock: {
      now: async () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms * scale)),
      every(ms, fn) {
        every = { fn, interval: auto ? setInterval(fn, ms * scale) : undefined };
        return {
          cancel() {
            timer.cancelled += 1;
            clearInterval(every?.interval);
            every = undefined;
          },
        };
      },
    },
    fs: {
      exists: async (path) => existsSync(path),
      read: async (path) => readFileSync(path, 'utf8'),
      write: async (path, text) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
      },
      list: async (dir) =>
        readdirSync(dir).map((name) => {
          const st = lstatSync(join(dir, name));
          return { name, kind: kindOf(st), size: st.size, mtimeMs: st.mtimeMs, isLink: st.isSymbolicLink() };
        }),
    },
    prompt: {
      submit: async (args) => {
        submitted.push(args);
        if (submit === 'drop') return { drop: 'held by a hook' };
        if (submit === 'hang') return new Promise(() => {});
        if (submit === 'throw') throw new Error('engine said no');
        return { text: args.text };
      },
      read: async () => {
        if (read === 'throw') throw new Error('box gone');
        return { text: draft, cursor: draft.length };
      },
      fill: async (args) => {
        filled.push(args);
        return fill;
      },
    },
  };

  return {
    $,
    submitted,
    filled,
    timer,
    start: ({ isInteractive = true } = {}) =>
      hooks['session.start']($, { cwd, surface: 'cli', isInteractive }, (e) => ({ cwd: e.cwd })),
    fire: async () => {
      await every?.fn();
    },
    end: (reason) => hooks['session.end']($, { reason, sessionId: id }, (e) => e),
    turnStart: (agentId) => hooks['turn.start']($, { agentId }, (e) => e),
    turnComplete: (agentId) => hooks['turn.complete']($, { agentId }, (e) => e),
    setSessionId: (next) => {
      id = next;
    },
    pause: () => {
      clearInterval(every?.interval);
    },
    stop: () => {
      clearInterval(every?.interval);
      every = undefined;
    },
  };
}
