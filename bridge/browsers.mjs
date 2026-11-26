import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

// The Chromium browsers the bridge registers with. darwin and linux are profile folders (under
// ~/Library/Application Support and ${XDG_CONFIG_HOME || ~/.config}); win is a registry key under HKCU\ (V22).
// A null means the browser has no known location on that OS.
export const BROWSERS = [
  {
    id: 'chrome',
    name: 'Google Chrome',
    darwin: 'Google/Chrome',
    linux: 'google-chrome',
    win: 'Software\\Google\\Chrome',
  },
  { id: 'chromium', name: 'Chromium', darwin: 'Chromium', linux: 'chromium', win: 'Software\\Chromium' },
  {
    id: 'edge',
    name: 'Microsoft Edge',
    darwin: 'Microsoft Edge',
    linux: 'microsoft-edge',
    win: 'Software\\Microsoft\\Edge',
  },
  {
    id: 'brave',
    name: 'Brave',
    darwin: 'BraveSoftware/Brave-Browser',
    linux: 'BraveSoftware/Brave-Browser',
    win: 'Software\\BraveSoftware\\Brave-Browser',
  },
  { id: 'vivaldi', name: 'Vivaldi', darwin: 'Vivaldi', linux: 'vivaldi', win: null },
  // Arc's profile folder is unverified (spec); check it on a machine with Arc before relying on it.
  { id: 'arc', name: 'Arc', darwin: 'Arc/User Data', linux: null, win: null },
];

// "a,b" from --browser → ['a', 'b']; throws on an unknown id.
export function parseOnly(value) {
  const ids = String(value)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!ids.length) throw new Error('--browser needs a list such as chrome,edge');
  for (const id of ids) {
    if (!BROWSERS.some((b) => b.id === id)) {
      throw new Error(`unknown browser "${id}"; known: ${BROWSERS.map((b) => b.id).join(', ')}`);
    }
  }
  return ids;
}

// The --browser list in argv, or undefined.
export function onlyFromArgv(argv) {
  const i = argv.findIndex((a) => a === '--browser' || a.startsWith('--browser='));
  if (i < 0) return undefined;
  return parseOnly(argv[i] === '--browser' ? (argv[i + 1] ?? '') : argv[i].slice('--browser='.length));
}

// The NativeMessagingHosts folder of each browser on darwin or linux: the ones in `only` (forced), else
// those whose profile folder exists, and Chrome always. win32 has no folders (it uses the registry).
export function hostDirs({
  platform = process.platform,
  env = process.env,
  home = homedir(),
  only,
  exists = existsSync,
} = {}) {
  if (platform !== 'darwin' && platform !== 'linux') return [];
  const p = path.posix;
  const root =
    platform === 'darwin'
      ? p.join(home, 'Library', 'Application Support')
      : env.XDG_CONFIG_HOME && p.isAbsolute(env.XDG_CONFIG_HOME)
        ? env.XDG_CONFIG_HOME
        : p.join(home, '.config');
  const out = [];
  for (const b of BROWSERS) {
    const rel = b[platform];
    if (only?.includes(b.id) && !rel) throw new Error(`${b.name} is not supported on ${platform}`);
    if (!rel) continue;
    const profile = p.join(root, rel);
    const wanted = only ? only.includes(b.id) : b.id === 'chrome' || exists(profile);
    if (wanted) out.push({ id: b.id, name: b.name, dir: p.join(profile, 'NativeMessagingHosts') });
  }
  return out;
}

// Every known folder, whether or not the browser is there: what uninstall clears.
export const allHostDirs = ({ platform, env, home } = {}) => hostDirs({ platform, env, home, exists: () => true });

export const registeredLine = (names) => {
  if (!names.length) throw new Error('no browser to register the bridge with');
  return `Registered the bridge for: ${names.join(', ')}.`;
};
