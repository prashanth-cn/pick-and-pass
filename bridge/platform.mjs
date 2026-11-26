import { homedir } from 'node:os';
import path from 'node:path';

// A relative or empty env value counts as unset (XDG spec; LOCALAPPDATA is always absolute).
const abs = (p, v) => (v && p.isAbsolute(v) ? v : undefined);

// Where the bridge keeps its files on each OS. Pure: platform, env and home are parameters so tests cover all three.
// appDir holds the bridge copy; cacheDir is <home> in CLAUDE.md L7 (picks and the mod mailbox).
export function platformPaths({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform === 'win32') {
    const base = abs(path.win32, env.LOCALAPPDATA);
    if (!base) throw new Error('LOCALAPPDATA is not set');
    const p = path.win32;
    return {
      appDir: p.join(base, 'pick-to-claude'),
      cacheDir: p.join(base, 'pick-to-claude-cache'),
      hostFile: 'host.cmd',
      sep: p.sep,
    };
  }
  const p = path.posix;
  if (platform === 'darwin') {
    return {
      appDir: p.join(home, 'Library', 'Application Support', 'pick-to-claude'),
      cacheDir: p.join(home, 'Library', 'Caches', 'pick-to-claude'),
      hostFile: 'host.sh',
      sep: p.sep,
    };
  }
  return {
    appDir: p.join(abs(p, env.XDG_DATA_HOME) || p.join(home, '.local', 'share'), 'pick-to-claude'),
    cacheDir: p.join(abs(p, env.XDG_CACHE_HOME) || p.join(home, '.cache'), 'pick-to-claude'),
    hostFile: 'host.sh',
    sep: p.sep,
  };
}
