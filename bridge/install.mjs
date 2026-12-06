import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentById, agentsLine, extraAgentBins } from './agent-list.mjs';
import { BROWSERS, hostDirs, onlyFromArgv, registeredLine } from './browsers.mjs';
import { APP_DIR, DEFAULT_APP_DIRS, MIN_CLAUDE, NAME } from './config.mjs';
import { allowedIds, extensionId, ID_RE, STORE_IDS } from './extension-id.mjs';
import { platformPaths } from './platform.mjs';
import { run } from './run.mjs';
import { findTerminals } from './targets/terminals.mjs';
import { terminalBins } from './terminal-list.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');

// Chrome's NativeMessagingHosts folder on this OS (undefined on win32, which uses the registry).
export const nmhDir = (opts = {}) => hostDirs({ ...opts, only: ['chrome'] })[0]?.dir;

export function hostManifest({ hostSh, id, storeIds = [] }) {
  return {
    name: NAME,
    description: 'pick-and-pass bridge',
    path: hostSh,
    type: 'stdio',
    allowed_origins: allowedIds(id, storeIds).map((i) => `chrome-extension://${i}/`),
  };
}

const sq = (s) => `'${s.replaceAll("'", "'\\''")}'`;

export const hostScript = (node, bridgeDir) => `#!/bin/sh\nexec ${sq(node)} ${sq(`${bridgeDir}/host.mjs`)} "$@"\n`;

// Characters cmd.exe treats as special even inside quotes ("), or expands (%), or chains and redirects.
const CMD_META = /["%^&|<>\r\n!]/;

// host.cmd: runs host.mjs with node and passes every argument on. Only the installer's own paths go in, and
// a path with a cmd metacharacter is refused because quoting cannot make it safe.
export function hostCmd(node, bridgeDir) {
  for (const p of [node, bridgeDir]) {
    if (CMD_META.test(p)) {
      throw new Error(
        `refusing to use ${JSON.stringify(p)}: a path with any of " % ^ & | < > ! or a line break cannot go into host.cmd`,
      );
    }
  }
  return `@echo off\r\n"${node}" "${bridgeDir}\\host.mjs" %*\r\n`;
}

// The files the host needs at run time: the static relative imports reachable from entry, relative to src.
export function runtimeFiles(src, entry = 'host.mjs') {
  const seen = new Set();
  const todo = [entry];
  while (todo.length) {
    const rel = todo.pop();
    if (seen.has(rel)) continue;
    seen.add(rel);
    const text = readFileSync(join(src, rel), 'utf8');
    for (const m of text.matchAll(/\bfrom\s+'(\.\.?\/[^']+)'/g)) {
      const next = posix.normalize(posix.join(posix.dirname(rel), m[1]));
      if (next.startsWith('..')) throw new Error(`${rel} imports ${m[1]}, outside bridge/`);
      todo.push(next);
    }
  }
  return [...seen].sort();
}

const ownDir = (base) => {
  if (basename(base) !== basename(APP_DIR)) throw new Error(`refusing to use ${base}: not a pick-and-pass folder`);
};

// Copies the host and its imports into base/bridge, writes config.json and host.sh there, and registers the host.
export function installHost({
  src,
  base,
  nmh,
  nmhs = nmh ? [nmh] : [],
  node,
  config,
  platform = process.platform,
  hostFile = platform === 'win32' ? 'host.cmd' : platformPaths().hostFile,
  rename = renameSync, // injectable so a test can fail the swap
}) {
  const win = platform === 'win32';
  ownDir(base);
  const files = [...new Set([...runtimeFiles(src), ...runtimeFiles(src, 'launch.mjs')])].sort(); // launch.mjs is the second entry point (a terminal runs it)
  const dest = join(base, 'bridge');
  const next = join(base, 'bridge.new');
  const old = join(base, 'bridge.old');
  const hostSh = join(dest, hostFile);
  rmSync(next, { recursive: true, force: true });
  try {
    mkdirSync(next, { recursive: true, mode: 0o700 });
    for (const f of files) {
      const target = join(next, f);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(src, f), target);
      if (!win) chmodSync(target, 0o644);
    }
    // config.json is private to this user (L7): mode 0600 at creation, then chmod because the creation mode is masked by umask.
    const configFile = join(next, 'config.json');
    writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    if (!win) {
      chmodSync(configFile, 0o600);
      chmodSync(next, 0o700);
    }
    writeFileSync(join(next, hostFile), win ? hostCmd(node, dest) : hostScript(node, dest));
    if (!win) chmodSync(join(next, hostFile), 0o700);
  } catch (err) {
    rmSync(next, { recursive: true, force: true });
    throw err;
  }
  // Copy, then rename: a failed install leaves the working bridge in place (Chrome points at dest).
  rmSync(old, { recursive: true, force: true });
  const hadOld = existsSync(dest);
  if (hadOld) rename(dest, old);
  try {
    rename(next, dest);
  } catch (err) {
    // Put the old bridge back so Chrome still finds a working host.
    if (hadOld) rename(old, dest);
    rmSync(next, { recursive: true, force: true });
    throw err;
  }
  rmSync(old, { recursive: true, force: true });
  // win32 keeps the manifest next to the bridge copy; the registry points each browser at it.
  const text = `${JSON.stringify(hostManifest({ hostSh, id: config.extensionId, storeIds: config.storeIds }), null, 2)}\n`;
  const manifestFiles = (win ? [base] : nmhs).map((dir) => {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${NAME}.json`);
    writeFileSync(file, text, { mode: 0o644 });
    if (!win) chmodSync(file, 0o644);
    return file;
  });
  return { dest, hostSh, manifestFile: manifestFiles[0], manifestFiles };
}

// Windows: one HKCU key per browser with a known key, whose default value is the manifest path.
export const WIN_HOST_KEY = `NativeMessagingHosts\\${NAME}`;

export function winRegKeys(only) {
  const out = [];
  for (const b of BROWSERS) {
    if (only?.includes(b.id) && !b.win) throw new Error(`${b.name} is not supported on win32`);
    if (b.win && (!only || only.includes(b.id)))
      out.push({ id: b.id, name: b.name, key: `HKCU\\${b.win}\\${WIN_HOST_KEY}` });
  }
  return out;
}

// SystemRoot only when it is a drive path: a relative or UNC value could run a planted reg.exe
export const winRegExe = (env = process.env) =>
  `${/^[A-Za-z]:\\/.test(env.SystemRoot || '') ? env.SystemRoot : 'C:\\Windows'}\\System32\\reg.exe`;

export const winRegArgs = (key, manifestFile) => ['add', key, '/ve', '/t', 'REG_SZ', '/d', manifestFile, '/f'];

export const winRegDeleteArgs = (key) => ['delete', key, '/f'];

// Writes the keys through the injected run(); throws on the first failure.
export async function registerWin({ manifestFile, only, env = process.env, runCmd = run }) {
  const keys = winRegKeys(only);
  for (const { name, key } of keys) {
    const r = await runCmd(winRegExe(env), winRegArgs(key, manifestFile));
    if (r.code !== 0)
      throw new Error(
        `could not register ${name}: ${String(r.stderr ?? '')
          .trim()
          .slice(0, 300)}`,
      );
  }
  return keys;
}

// Deletes exactly the keys registerWin writes; a missing key or a failure is ignored.
export async function unregisterWin({ env = process.env, runCmd = run } = {}) {
  for (const { key } of winRegKeys()) {
    try {
      await runCmd(winRegExe(env), winRegDeleteArgs(key));
    } catch {}
  }
}

// The install warning when claude resolves to a script, or null.
export const claudeScriptWarning = (path) =>
  /\.(cmd|bat)$/i.test(path ?? '')
    ? `Warning: claude at ${path} is a script; pick-and-pass needs the native claude.exe because it never runs commands through a shell.`
    : null;

export function uninstallHost({ base, nmh, nmhs = nmh ? [nmh] : [] }) {
  ownDir(base);
  for (const dir of nmhs) rmSync(join(dir, `${NAME}.json`), { force: true });
  rmSync(base, { recursive: true, force: true });
}

// Removes pre-v4 pick-to-claude host manifests, app folder and mod when present (best effort).
export async function uninstallLegacyRename({ base, nmhs = [], claude, runCmd = run } = {}) {
  for (const dir of nmhs) rmSync(join(dir, 'com.pick_to_claude.bridge.json'), { force: true });
  if (base && basename(base) === 'pick-and-pass') {
    rmSync(join(dirname(base), 'pick-to-claude'), { recursive: true, force: true });
  }
  if (claude) {
    for (const args of [
      ['plugin', 'uninstall', 'pick-to-claude@pick-to-claude', '--scope', 'user'],
      ['plugin', 'marketplace', 'remove', 'pick-to-claude'],
    ]) {
      try {
        await runCmd(claude, args, { timeoutMs: 60000 });
      } catch {}
    }
  }
}

// The repo's old bridge/config.json and bridge/host.sh, from before the bridge ran from APP_DIR.
export function removeLegacy(repo) {
  rmSync(join(repo, 'bridge', 'config.json'), { force: true });
  rmSync(join(repo, 'bridge', 'host.sh'), { force: true });
}

// The first install line: the pinned ID, plus how many store IDs the host also accepts.
export const installedLine = (id, storeIds = []) =>
  `Installed the native messaging host for extension ${id}${
    storeIds.length ? ` and ${storeIds.length} store ID${storeIds.length === 1 ? '' : 's'}` : ''
  }.`;

export const installNote = (dir) =>
  `The bridge runs from a copy in ${dir}. After changing bridge code, run "just install" again.`;

export const protectedNode = (node, home) =>
  [`${home}/Documents/`, `${home}/Desktop/`, `${home}/Downloads/`].some((p) => node.startsWith(p));

// The same binary as the one running install, reached through a link that package managers update.
export function stableNode(execPath, candidates, real = realpathSync) {
  let target;
  try {
    target = real(execPath);
  } catch {
    return execPath;
  }
  for (const c of candidates) {
    if (!c.startsWith('/')) continue;
    try {
      if (real(c) === target) return c;
    } catch {}
  }
  return execPath;
}

export const nodeWarning = (node) =>
  `Warning: node is at ${node}, in a folder macOS keeps from Chrome. Install node elsewhere (for example with Homebrew) and run "just install" again.`;

// ~ for the home folder, but only at a folder boundary.
const tilde = (p, home) => (p === home || /^[\\/]/.test(p.slice(home.length)) ? `~${p.slice(home.length)}` : p);

export const modNotRemovedText = () =>
  `Note: the Claude Code mod was not removed; it may not have been installed. To remove it by hand, run: claude plugin uninstall ${MOD_NAME}@${MOD_NAME} --scope user`;

export const uninstallSummary = (modRemoved, paths = platformPaths(), home = homedir()) => {
  const app = tilde(paths.appDir, home);
  const mod = modRemoved ? `, the bridge copy in ${app} and the Claude Code mod` : ` and the bridge copy in ${app}`;
  return `Removed the native messaging host${mod}. Picks stay in ${tilde(paths.cacheDir, home)}.`;
};

// The Claude Code mod: the repository root is a marketplace (.claude-plugin/marketplace.json) whose one plugin is mod/, both named like MOD_NAME.
export const MOD_NAME = 'pick-and-pass';

export const modInstallArgs = (repo) => ['plugin', 'install', MOD_NAME, '--marketplace', repo, '--scope', 'user'];

export const modUninstallArgs = () => [
  ['plugin', 'uninstall', `${MOD_NAME}@${MOD_NAME}`, '--scope', 'user'],
  ['plugin', 'marketplace', 'remove', MOD_NAME],
];

// Installs the mod at user scope through the injected run(); returns the lines to print.
export async function installMod({ claude, repo, runCmd = run }) {
  let r;
  try {
    r = await runCmd(claude, modInstallArgs(repo), { timeoutMs: 120000 });
  } catch (err) {
    r = { code: 1, stderr: err.message };
  }
  if (r.code === 0) {
    return [
      `Installed the Claude Code mod "${MOD_NAME}". New Claude Code sessions load it; in an open one run /reload-plugins.`,
      'Picks reach Claude Code as a message from the pick-and-pass plugin.',
    ];
  }
  const why = String(r.stderr ?? '')
    .trim()
    .slice(0, 300);
  return [
    `Warning: the Claude Code mod was not installed (${why}). To install it yourself: claude plugin install ${MOD_NAME} --marketplace ${repo} --scope user`,
  ];
}

// Removes the mod and its marketplace through the injected run(); true when every command exited 0.
export async function uninstallMod({ claude, runCmd = run }) {
  let ok = true;
  for (const args of modUninstallArgs()) {
    try {
      ok = (await runCmd(claude, args, { timeoutMs: 60000 })).code === 0 && ok;
    } catch {
      ok = false;
    }
  }
  return ok;
}

// True when the x.y.z in v is at least the x.y.z in min; false when v does not parse.
export function versionAtLeast(v, min) {
  const parse = (s) =>
    String(s)
      .match(/^(\d+)\.(\d+)\.(\d+)$/)
      ?.slice(1)
      .map(Number);
  const a = parse(v);
  const b = parse(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

// Absolute path of a program as the login shell sees it, or null.
// darwin keeps zsh; linux uses the user's shell; win32 uses where.exe. Returns [file, args].
export function whichArgs(platform, shell, name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9._-]+$/.test(name)) throw new Error('program name is invalid');
  if (platform === 'win32') return ['where.exe', [name]];
  if (platform === 'darwin') return ['/bin/zsh', ['-lc', `command -v ${name}`]];
  return [shell || '/bin/sh', ['-lc', `command -v ${name}`]];
}

// names come only from terminalBins(); nothing else enters this string.
export function whichAllArgs(platform, shell, names) {
  for (const name of names) {
    if (typeof name !== 'string' || !/^[A-Za-z0-9._-]+$/.test(name)) throw new Error('program name is invalid');
  }
  if (platform === 'win32') return ['where.exe', names];
  if (platform === 'darwin') return ['/bin/zsh', ['-lc', `command -v ${names.join(' ')}`]];
  return [shell || '/bin/sh', ['-lc', `command -v ${names.join(' ')}`]];
}

export function parseWhichAll(stdout, names, platform = process.platform) {
  const allow = new Set(names);
  const out = {};
  const win = platform === 'win32';
  for (const raw of String(stdout ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (win ? !/^[A-Za-z]:[\\/]/.test(line) : !line.startsWith('/')) continue;
    const name = win
      ? win32
          .basename(line)
          .toLowerCase()
          .replace(/\.exe$/, '')
      : posix.basename(line);
    if (allow.has(name) && !(name in out)) out[name] = line;
  }
  return out;
}

async function whichAll(names) {
  if (!names.length) return {};
  try {
    const [file, args] = whichAllArgs(process.platform, process.env.SHELL, names);
    const r = await run(file, args);
    return parseWhichAll(r.stdout, names, process.platform);
  } catch {
    return {};
  }
}

export function terminalsLine(names) {
  if (!names.length) return 'Warning: no terminal found for new sessions. Install one, then run "just install" again.';
  return `New sessions can start in: ${names.join(', ')}.`;
}

async function which(name) {
  const win = process.platform === 'win32';
  const [file, args] = whichArgs(process.platform, process.env.SHELL, name);
  const r = await run(file, args);
  const lines = r.stdout.trim().split(/\r?\n/);
  const path = win ? lines[0] : lines.pop();
  return r.code === 0 && (win ? /^[A-Za-z]:[\\/]/.test(path) : path.startsWith('/')) ? path : null;
}

// The Read rule for the picks folder, with ~ for the home folder; always forward slashes.
export function readRule(cacheDir, home) {
  const shown = tilde(cacheDir, home);
  return `Read(${shown.replaceAll('\\', '/')}/**)`;
}

// Safely adds `rule` to ~/.claude/settings.json permissions.allow (atomic write, idempotent, refuses corrupt JSON).
export function configureClaudeSettings(settingsPath, rule) {
  let data = {};
  const existed = existsSync(settingsPath);
  if (existed) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(settingsPath, 'utf8'));
    } catch {
      throw new Error(`Could not parse ${settingsPath} as JSON; add ${rule} by hand.`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${settingsPath} must hold a JSON object; add ${rule} by hand.`);
    }
    data = parsed;
  }
  const perms = data.permissions ?? {};
  if (!perms || typeof perms !== 'object' || Array.isArray(perms)) {
    throw new Error(`${settingsPath} permissions is not an object; add ${rule} by hand.`);
  }
  const allow = perms.allow ?? [];
  if (!Array.isArray(allow)) {
    throw new Error(`${settingsPath} permissions.allow is not an array; add ${rule} by hand.`);
  }
  if (allow.includes(rule)) return { changed: false, path: settingsPath, rule };
  const next = { ...data, permissions: { ...perms, allow: [...allow, rule] } };
  mkdirSync(dirname(settingsPath), { recursive: true, mode: 0o700 });
  const tmp = `${settingsPath}.pap-tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, settingsPath);
  return { changed: true, path: settingsPath, rule };
}

// Optional --extension-id <32-char a-p ID> override for installs outside a full checkout.
export function extensionIdFromArgv(argv) {
  const i = argv.findIndex((a) => a === '--extension-id' || a.startsWith('--extension-id='));
  if (i < 0) return undefined;
  const val = (argv[i] === '--extension-id' ? (argv[i + 1] ?? '') : argv[i].slice('--extension-id='.length)).trim();
  if (!ID_RE.test(val)) throw new Error('--extension-id must be a 32-character Chrome extension ID (a-p)');
  return val;
}

// Reads extension ID and version from extension/manifest.json when present, else package.json + STORE_IDS.chrome / --extension-id.
export function readPackageInfo(repo, { extraId, storeIds = STORE_IDS } = {}) {
  const manifestPath = join(repo, 'extension', 'manifest.json');
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    return { id: extensionId(manifest.key), version: manifest.version, hasExtension: true };
  }
  const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  const id = [extraId, storeIds?.chrome].find((v) => typeof v === 'string' && ID_RE.test(v)) ?? '';
  if (!id) {
    throw new Error(
      'No extension ID configured. Pass --extension-id <32-char Chrome extension ID> or set STORE_IDS.chrome in bridge/extension-id.mjs.',
    );
  }
  return { id, version: pkg.version, hasExtension: false };
}

// The install warning for the output of `claude --version`, or null when it is new enough.
export function claudeVersionWarning(stdout) {
  const v = String(stdout ?? '').match(/(\d+\.\d+\.\d+)/)?.[1];
  if (!v) return `Warning: could not read the Claude Code version; the Claude Code mod needs ${MIN_CLAUDE} or newer.`;
  if (versionAtLeast(v, MIN_CLAUDE)) return null;
  return `Warning: Claude Code ${v} is older than ${MIN_CLAUDE}; the Claude Code mod needs ${MIN_CLAUDE} or newer.`;
}

export async function runInstall(argv = process.argv.slice(2)) {
  const only = onlyFromArgv(argv);
  const extraId = extensionIdFromArgv(argv);
  const configureClaude = argv.includes('--configure-claude');
  const win = process.platform === 'win32';
  const targets = win ? winRegKeys(only) : hostDirs({ only });
  const registered = registeredLine(targets.map((t) => t.name)); // throws before any write when empty
  const { id, version, hasExtension } = readPackageInfo(REPO, { extraId });
  const rex = win ? null : await which('rex'); // Rex is macOS-only
  const herdr = win ? null : ((await which('herdr-core')) ?? (await which('hc')));
  const herdrApp = win ? null : await which('herdr-app');
  const terms = await whichAll(terminalBins(process.platform));
  const extraAgents = await whichAll(extraAgentBins());
  let claude = await which('claude');
  const scriptWarning = claudeScriptWarning(claude);
  if (scriptWarning) claude = null;
  const whichNode = await which('node');
  const node = stableNode(
    process.execPath,
    [whichNode, '/opt/homebrew/bin/node', '/usr/local/bin/node'].filter(Boolean),
  );
  if (!win && !rex) console.log('Warning: rex not found. The Rex targets will report "rex not found".');
  if (scriptWarning) console.log(scriptWarning);
  else if (!claude) console.log('Warning: claude not found. New sessions and the Claude Code mod will not work.');
  if (claude) {
    const warning = claudeVersionWarning((await run(claude, ['--version'])).stdout);
    if (warning) console.log(warning);
  }
  const home = platformPaths().cacheDir;
  const config = {
    extensionId: id,
    storeIds: allowedIds(id, [...Object.values(STORE_IDS), ...(extraId ? [extraId] : [])]).slice(1),
    version,
    home,
    retentionDays: 7,
    bins: {
      ...terms,
      ...extraAgents,
      ...(rex && { rex }),
      ...(herdr && { herdr }),
      ...(herdrApp && { herdrApp }),
      ...(claude && { claude }),
    },
  };
  const { dest, manifestFile } = installHost({
    src: join(REPO, 'bridge'),
    base: APP_DIR,
    nmhs: win ? [] : targets.map((t) => t.dir),
    node,
    config,
  });
  if (win) await registerWin({ manifestFile, only });
  removeLegacy(REPO);
  mkdirSync(join(home, 'picks'), { recursive: true, mode: 0o700 });
  mkdirSync(join(home, 'mod', 'sessions'), { recursive: true, mode: 0o700 });
  mkdirSync(join(home, 'mod', 'inbox'), { recursive: true, mode: 0o700 });
  console.log(installedLine(id, config.storeIds));
  console.log(registered);
  console.log(
    terminalsLine([
      ...(rex ? ['Rex'] : []),
      ...(herdr ? ['Herdr'] : []),
      ...findTerminals(process.platform, { appDirs: DEFAULT_APP_DIRS, bins: terms }).map((t) => t.name),
    ]),
  );
  console.log(
    agentsLine([
      ...(claude ? [agentById('claude').name] : []),
      ...Object.keys(extraAgents)
        .map((id) => agentById(id)?.name)
        .filter(Boolean),
    ]),
  );
  console.log(installNote(dest));
  if (protectedNode(node, homedir())) console.log(nodeWarning(node));
  if (claude) for (const line of await installMod({ claude, repo: REPO })) console.log(line);
  const rule = readRule(home, homedir());
  let claudeConfigured = false;
  if (configureClaude) {
    const settingsPath = join(homedir(), '.claude', 'settings.json');
    const res = configureClaudeSettings(settingsPath, rule);
    claudeConfigured = true;
    console.log(
      res.changed
        ? `Added ${rule} to ~/.claude/settings.json.`
        : `Already configured: ${rule} in ~/.claude/settings.json.`,
    );
  }
  console.log('Next steps:');
  let step = 1;
  if (hasExtension) {
    console.log(
      `${step++}. Open chrome://extensions, turn on Developer mode, choose "Load unpacked" and pick ${REPO}/extension`,
    );
  } else {
    console.log(`${step++}. Install or reload the Pick and Pass extension in Chrome`);
  }
  console.log(`${step++}. Check the shortcut at chrome://extensions/shortcuts (default Alt+Shift+C)`);
  if (!claudeConfigured) {
    console.log(
      `${step++}. Add this rule to ~/.claude/settings.json so Claude can read the picks (or re-run with --configure-claude):`,
    );
    console.log(`   ${rule}`);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runInstall().catch((err) => {
    console.error(`Install failed: ${err.message}`);
    process.exit(1);
  });
}
