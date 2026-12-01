// Detecting terminals that can start a new Claude session (D6). No PATH search at run time: macOS apps are found
// as bundles in config.appDirs, and CLIs only as absolute executable paths in config.bins (written by install or env).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { binUsable } from '../claude-bin.mjs';
import { TERMINALS } from '../terminal-list.mjs';

const LINUX_GUI = new Set(['ghostty', 'kitty', 'wezterm', 'gnome-terminal', 'konsole']);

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

export async function detectTerminals(ctx) {
  const found = findTerminals(ctx.platform ?? process.platform, ctx.config);
  const tmux = found.find((t) => t.id === 'tmux');
  if (!tmux) return found;
  let live = false;
  try {
    const r = await ctx.run(tmux.bin, ['list-sessions', '-F', '#{session_id}'], { timeoutMs: 1000 });
    live = r.code === 0 && r.stdout.trim().length > 0;
  } catch {}
  return live ? found : found.filter((t) => t.id !== 'tmux');
}

export const terminalList = (found) => found.map(({ id, name }) => ({ id, name }));
