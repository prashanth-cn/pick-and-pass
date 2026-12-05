import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { allHostDirs, BROWSERS, hostDirs, onlyFromArgv, registeredLine } from '../../bridge/browsers.mjs';
import { MIN_CLAUDE } from '../../bridge/config.mjs';
import {
  claudeVersionWarning,
  hostManifest,
  hostScript,
  installedLine,
  installHost,
  installMod,
  installNote,
  MOD_NAME,
  modInstallArgs,
  modNotRemovedText,
  modUninstallArgs,
  nodeWarning,
  parseWhichAll,
  protectedNode,
  readRule,
  removeLegacy,
  runtimeFiles,
  stableNode,
  terminalsLine,
  uninstallHost,
  uninstallLegacyRename,
  uninstallMod,
  uninstallSummary,
  versionAtLeast,
  whichAllArgs,
  whichArgs,
} from '../../bridge/install.mjs';
import { platformPaths } from '../../bridge/platform.mjs';
import { encode, readOne } from '../../bridge/protocol.mjs';

const json = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`../../${name === 'marketplace' ? '' : 'mod/'}.claude-plugin/${name}.json`, import.meta.url),
      'utf8',
    ),
  );

test('the host manifest names the host, the script and only the extension origin', () => {
  assert.deepEqual(hostManifest({ hostSh: '/a b/pick-and-pass/bridge/host.sh', id: 'abc' }), {
    name: 'com.pick_and_pass.bridge',
    description: 'pick-and-pass bridge',
    path: '/a b/pick-and-pass/bridge/host.sh',
    type: 'stdio',
    allowed_origins: ['chrome-extension://abc/'],
  });
});

test('host.sh runs host.mjs with the absolute node and passes the arguments on', () => {
  assert.equal(hostScript('/n/node', '/a b/bridge'), "#!/bin/sh\nexec '/n/node' '/a b/bridge/host.mjs' \"$@\"\n");
  assert.equal(hostScript("/n/it's", '/b'), "#!/bin/sh\nexec '/n/it'\\''s' '/b/host.mjs' \"$@\"\n");
});

test('the mod install and uninstall argv are exact and use the names in mod/.claude-plugin', () => {
  assert.equal(MOD_NAME, json('plugin').name);
  assert.equal(MOD_NAME, json('marketplace').name);
  assert.equal(MOD_NAME, json('marketplace').plugins[0].name);
  assert.deepEqual(modInstallArgs('/r'), [
    'plugin',
    'install',
    'pick-and-pass',
    '--marketplace',
    '/r',
    '--scope',
    'user',
  ]);
  assert.deepEqual(modUninstallArgs(), [
    ['plugin', 'uninstall', 'pick-and-pass@pick-and-pass', '--scope', 'user'],
    ['plugin', 'marketplace', 'remove', 'pick-and-pass'],
  ]);
});

const recorder = (code, stderr = '') => {
  const calls = [];
  const runCmd = async (file, args, opts) => {
    calls.push({ file, args, opts });
    return { code, stdout: '', stderr };
  };
  return { calls, runCmd };
};

test('installMod runs claude once through run() and says picks come from the plugin', async () => {
  const r = recorder(0);
  const lines = await installMod({ claude: '/bin/claude', repo: '/r', runCmd: r.runCmd });
  assert.deepEqual(r.calls, [{ file: '/bin/claude', args: modInstallArgs('/r'), opts: { timeoutMs: 120000 } }]);
  assert.equal(
    lines[0],
    'Installed the Claude Code mod "pick-and-pass". New Claude Code sessions load it; in an open one run /reload-plugins.',
  );
  assert.equal(lines[1], 'Picks reach Claude Code as a message from the pick-and-pass plugin.');
  assert.doesNotMatch(lines.join('\n'), /typed|your own/i);
});

test('installMod warns with the first 300 characters of stderr and the manual command', async () => {
  const [line, ...more] = await installMod({
    claude: '/bin/claude',
    repo: '/r',
    runCmd: recorder(1, `  ${'e'.repeat(400)}  `).runCmd,
  });
  assert.equal(more.length, 0);
  assert.equal(
    line,
    `Warning: the Claude Code mod was not installed (${'e'.repeat(300)}). To install it yourself: claude plugin install pick-and-pass --marketplace /r --scope user`,
  );
  const thrown = await installMod({
    claude: '/bin/claude',
    repo: '/r',
    runCmd: async () => {
      throw new Error('boom');
    },
  });
  assert.match(thrown[0], /^Warning: the Claude Code mod was not installed \(boom\)/);
});

test('uninstallMod runs both removals with a 60 s timeout and is true only when both exit 0', async () => {
  const ok = recorder(0);
  assert.equal(await uninstallMod({ claude: '/bin/claude', runCmd: ok.runCmd }), true);
  assert.deepEqual(
    ok.calls.map((c) => [c.file, c.args, c.opts]),
    modUninstallArgs().map((a) => ['/bin/claude', a, { timeoutMs: 60000 }]),
  );
  assert.equal(await uninstallMod({ claude: '/bin/claude', runCmd: recorder(1).runCmd }), false);
});

const SRC = fileURLToPath(new URL('../../bridge/', import.meta.url));
const VERSION = JSON.parse(readFileSync(new URL('../../extension/manifest.json', import.meta.url), 'utf8')).version;
const ID = 'abcdefghijklmnopabcdefghijklmnop';
const RUNTIME = [
  'agent-list.mjs',
  'claude-bin.mjs',
  'config.mjs',
  'extension-id.mjs',
  'folder-picker.mjs',
  'host.mjs',
  'launch-file.mjs',
  'log.mjs',
  'message.mjs',
  'platform.mjs',
  'protocol.mjs',
  'run.mjs',
  'session.mjs',
  'store.mjs',
  'targets/clipboard.mjs',
  'targets/desktop.mjs',
  'targets/herdr.mjs',
  'targets/index.mjs',
  'targets/mod.mjs',
  'targets/rex.mjs',
  'targets/terminals.mjs',
  'terminal-list.mjs',
  'validate.mjs',
];

// A temp root whose name has a space, resolved so /var vs /private/var cannot upset host.mjs's main check.
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'p2c inst-')));
  const base = join(root, 'Application Support', 'pick-and-pass');
  const nmh = join(root, 'NativeMessagingHosts');
  const home = join(root, 'home');
  const config = { extensionId: ID, version: VERSION, home, retentionDays: 7, bins: {} };
  return { root, base, nmh, home, config, args: { src: SRC, base, nmh, node: process.execPath, config } };
}

const listing = (dir, rel = '') =>
  readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? listing(dir, join(rel, e.name)) : [join(rel, e.name)],
  );

test('runtimeFiles lists host.mjs and its imports only', () => {
  assert.deepEqual(runtimeFiles(SRC), RUNTIME);
});

test('installHost copies the runtime files, writes config.json, host.sh and the host manifest', () => {
  const f = fixture();
  const { dest, hostSh, manifestFile } = installHost(f.args);
  assert.deepEqual(listing(dest).sort(), [...RUNTIME, 'launch.mjs', 'config.json', 'host.sh'].sort());
  for (const file of RUNTIME) assert.deepEqual(readFileSync(join(dest, file)), readFileSync(join(SRC, file)));
  assert.deepEqual(JSON.parse(readFileSync(join(dest, 'config.json'), 'utf8')), f.config);
  assert.equal(readFileSync(hostSh, 'utf8'), hostScript(process.execPath, dest));
  assert.equal(statSync(hostSh).mode & 0o777, 0o700);
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  assert.deepEqual(manifest, hostManifest({ hostSh: join(dest, 'host.sh'), id: ID }));
  assert.match(manifest.path, /Application Support/);
});

function callSh(hostSh, origin, req, home) {
  const child = spawn(hostSh, [origin], {
    env: { ...process.env, PAP_HOME: home },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  child.stdin.end(encode(req));
  const exited = new Promise((resolve) => child.on('exit', resolve));
  return Promise.all([readOne(child.stdout), exited]);
}

test('the installed host.sh answers ping from a path with a space', async () => {
  const f = fixture();
  const { hostSh } = installHost(f.args);
  const [res, code] = await callSh(hostSh, `chrome-extension://${ID}/`, { op: 'ping' }, f.home);
  assert.equal(code, 0);
  assert.equal(res.ok, true);
  assert.equal(res.version, VERSION);
  const [bad] = await callSh(hostSh, `chrome-extension://${'a'.repeat(32)}/`, { op: 'ping' }, f.home);
  assert.deepEqual(bad, { ok: false, error: 'unknown caller' });
});

test('reinstall replaces the copy and touches nothing outside it', () => {
  const f = fixture();
  const { dest } = installHost(f.args);
  writeFileSync(join(dest, 'stale.mjs'), 'x');
  writeFileSync(join(f.base, 'keep.txt'), 'x');
  installHost(f.args);
  assert.equal(existsSync(join(dest, 'stale.mjs')), false);
  assert.equal(existsSync(join(f.base, 'keep.txt')), true);
});

test('installHost and uninstallHost refuse a base not named pick-and-pass', () => {
  const f = fixture();
  const other = join(f.root, 'other');
  assert.throws(() => installHost({ ...f.args, base: other }), /refusing to use/);
  assert.equal(existsSync(other), false);
  mkdirSync(other);
  assert.throws(() => uninstallHost({ base: other, nmh: f.nmh }), /refusing to use/);
  assert.equal(existsSync(other), true);
});

test('uninstallHost removes the manifest and the install dir only', () => {
  const f = fixture();
  const { manifestFile } = installHost(f.args);
  const otherManifest = join(f.nmh, 'other.json');
  const otherFile = join(f.root, 'Application Support', 'other.txt');
  writeFileSync(otherManifest, '{}');
  writeFileSync(otherFile, 'x');
  uninstallHost({ base: f.base, nmh: f.nmh });
  assert.equal(existsSync(f.base), false);
  assert.equal(existsSync(manifestFile), false);
  assert.equal(existsSync(otherManifest), true);
  assert.equal(existsSync(otherFile), true);
});

test('removeLegacy deletes only the old repo config.json and host.sh', () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'p2c inst-')));
  mkdirSync(join(repo, 'bridge'));
  for (const n of ['config.json', 'host.sh', 'host.mjs']) writeFileSync(join(repo, 'bridge', n), 'x');
  removeLegacy(repo);
  assert.deepEqual(readdirSync(join(repo, 'bridge')), ['host.mjs']);
});

test('install and uninstall text', () => {
  assert.equal(
    installNote('/A S/bridge'),
    'The bridge runs from a copy in /A S/bridge. After changing bridge code, run "just install" again.',
  );
  const mac = platformPaths({ platform: 'darwin', home: '/h' });
  assert.equal(
    uninstallSummary(true, mac, '/h'),
    'Removed the native messaging host, the bridge copy in ~/Library/Application Support/pick-and-pass and the Claude Code mod. Picks stay in ~/Library/Caches/pick-and-pass.',
  );
  assert.equal(
    uninstallSummary(false, mac, '/h'),
    'Removed the native messaging host and the bridge copy in ~/Library/Application Support/pick-and-pass. Picks stay in ~/Library/Caches/pick-and-pass.',
  );
  const linux = platformPaths({ platform: 'linux', env: {}, home: '/h' });
  assert.equal(
    uninstallSummary(true, linux, '/h'),
    'Removed the native messaging host, the bridge copy in ~/.local/share/pick-and-pass and the Claude Code mod. Picks stay in ~/.cache/pick-and-pass.',
  );
  for (const d of ['Documents', 'Desktop', 'Downloads']) assert.equal(protectedNode(`/h/${d}/n/node`, '/h'), true);
  assert.equal(protectedNode('/opt/homebrew/bin/node', '/h'), false);
  assert.equal(
    nodeWarning('/h/Documents/node'),
    'Warning: node is at /h/Documents/node, in a folder macOS keeps from Chrome. Install node elsewhere (for example with Homebrew) and run "just install" again.',
  );
});

test('stableNode picks the link that reaches the running binary', () => {
  const t = realpathSync(mkdtempSync(join(tmpdir(), 'ptc-node-')));
  mkdirSync(join(t, 'Cellar', '26', 'bin'), { recursive: true });
  mkdirSync(join(t, 'other'), { recursive: true });
  mkdirSync(join(t, 'bin'));
  const exec = join(t, 'Cellar', '26', 'bin', 'node');
  const otherBin = join(t, 'other', 'node');
  writeFileSync(exec, 'a');
  writeFileSync(otherBin, 'b');
  symlinkSync(exec, join(t, 'bin', 'node'));
  symlinkSync(exec, join(t, 'bin', 'node2'));
  symlinkSync(otherBin, join(t, 'bin', 'diff'));
  assert.equal(stableNode(exec, [join(t, 'bin', 'node')]), join(t, 'bin', 'node'));
  assert.equal(stableNode(exec, [join(t, 'bin', 'diff')]), exec);
  assert.equal(stableNode(exec, [join(t, 'bin', 'missing')]), exec);
  // A relative candidate is skipped even when it resolves to the running binary.
  assert.equal(
    stableNode(exec, ['bin/node'], (p) => (p === 'bin/node' ? exec : realpathSync(p))),
    exec,
  );
  assert.equal(stableNode(exec, []), exec);
  assert.equal(
    stableNode(exec, [join(t, 'bin', 'diff'), join(t, 'bin', 'node2'), join(t, 'bin', 'node')]),
    join(t, 'bin', 'node2'),
  );
});

test('install-v: versionAtLeast compares x.y.z numerically and rejects what does not parse', () => {
  assert.equal(versionAtLeast('2.1.292', '2.1.292'), true);
  assert.equal(versionAtLeast('2.1.300', '2.1.292'), true);
  assert.equal(versionAtLeast('3.0.0', '2.1.292'), true);
  assert.equal(versionAtLeast('2.1.99', '2.1.292'), false);
  assert.equal(versionAtLeast('abc', '2.1.292'), false);
  assert.equal(versionAtLeast(undefined, '2.1.292'), false);
});

test('install-w: claudeVersionWarning is null for a new enough version and never prints undefined', () => {
  assert.equal(claudeVersionWarning(`${MIN_CLAUDE} (Claude Code)\n`), null);
  assert.equal(claudeVersionWarning('99.0.0 (Claude Code)'), null);
  const old = claudeVersionWarning('1.0.0 (Claude Code)');
  assert.equal(
    old,
    `Warning: Claude Code 1.0.0 is older than ${MIN_CLAUDE}; the Claude Code mod needs ${MIN_CLAUDE} or newer.`,
  );
  const unreadable = `Warning: could not read the Claude Code version; the Claude Code mod needs ${MIN_CLAUDE} or newer.`;
  for (const out of ['', 'oops', undefined]) assert.equal(claudeVersionWarning(out), unreadable);
  for (const m of [old, unreadable, claudeVersionWarning(undefined)]) assert.ok(!m.includes('undefined'));
});

test('plat-d: whichArgs per platform', () => {
  assert.deepEqual(whichArgs('darwin', '/bin/fish', 'rex'), ['/bin/zsh', ['-lc', 'command -v rex']]);
  assert.deepEqual(whichArgs('linux', '/bin/bash', 'rex'), ['/bin/bash', ['-lc', 'command -v rex']]);
  assert.deepEqual(whichArgs('linux', undefined, 'rex'), ['/bin/sh', ['-lc', 'command -v rex']]);
  assert.deepEqual(whichArgs('win32', undefined, 'claude'), ['where.exe', ['claude']]);
});

test('the printed Read rule shows ~ for the home folder on every OS', () => {
  assert.equal(
    readRule('/Users/me/Library/Caches/pick-and-pass', '/Users/me'),
    'Read(~/Library/Caches/pick-and-pass/**)',
  );
  assert.equal(readRule('/home/me/.cache/pick-and-pass', '/home/me'), 'Read(~/.cache/pick-and-pass/**)');
  assert.equal(readRule('/c/pick-and-pass', '/home/me'), 'Read(/c/pick-and-pass/**)');
  assert.equal(
    readRule('C:\\Users\\me\\AppData\\Local\\pick-and-pass-cache', 'C:\\Users\\me'),
    'Read(~/AppData/Local/pick-and-pass-cache/**)',
  );
});

// A fake home with the given profile folders (relative to ~/Library/Application Support), darwin.
function brwHome(profiles) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'p2c brw-')));
  for (const rel of profiles) mkdirSync(join(home, 'Library', 'Application Support', rel), { recursive: true });
  return home;
}
const darwin = (home, only) => hostDirs({ platform: 'darwin', env: {}, home, only });

test('brw-a: with temp profile folders for Chrome and Brave, both get the manifest and the line names both', () => {
  const home = brwHome(['Google/Chrome', 'BraveSoftware/Brave-Browser']);
  const targets = darwin(home);
  assert.deepEqual(
    targets.map((t) => t.id),
    ['chrome', 'brave'],
  );
  const f = fixture();
  const { manifestFiles } = installHost({ ...f.args, nmh: undefined, nmhs: targets.map((t) => t.dir) });
  assert.equal(manifestFiles.length, 2);
  const texts = manifestFiles.map((m) => readFileSync(m, 'utf8'));
  assert.equal(texts[0], texts[1]);
  assert.deepEqual(JSON.parse(texts[0]).allowed_origins, [`chrome-extension://${ID}/`]);
  assert.equal(registeredLine(targets.map((t) => t.name)), 'Registered the bridge for: Google Chrome, Brave.');
  assert.ok(manifestFiles[1].includes('BraveSoftware/Brave-Browser/NativeMessagingHosts'));
});

test('brw-b: no browser folders -> Chrome only', () => {
  const home = brwHome([]);
  assert.deepEqual(darwin(home), [
    {
      id: 'chrome',
      name: 'Google Chrome',
      dir: join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts'),
    },
  ]);
  const lin = hostDirs({ platform: 'linux', env: { XDG_CONFIG_HOME: '/x/cfg' }, home, exists: () => false });
  assert.deepEqual(
    lin.map((t) => t.dir),
    ['/x/cfg/google-chrome/NativeMessagingHosts'],
  );
  assert.deepEqual(hostDirs({ platform: 'win32', env: {}, home }), []);
});

test('brw-c: --browser edge forces Edge', () => {
  const home = brwHome(['Google/Chrome']);
  const only = onlyFromArgv(['--browser', 'edge']);
  assert.deepEqual(
    darwin(home, only).map((t) => t.id),
    ['edge'],
  );
  assert.deepEqual(onlyFromArgv(['--browser=chrome,brave']), ['chrome', 'brave']);
  assert.equal(onlyFromArgv([]), undefined);
  assert.throws(() => onlyFromArgv(['--browser', 'netscape']), /unknown browser/);
  assert.throws(() => hostDirs({ platform: 'linux', env: {}, home, only: ['arc'] }), /not supported/);
  assert.deepEqual(
    BROWSERS.map((b) => b.id),
    ['chrome', 'chromium', 'edge', 'brave', 'vivaldi', 'arc'],
  );
});

test('brw-d: uninstall removes all', () => {
  const f = fixture();
  const home = brwHome([]);
  const dirs = allHostDirs({ platform: 'darwin', env: {}, home }).map((t) => t.dir);
  assert.equal(dirs.length, BROWSERS.length);
  const { manifestFiles } = installHost({ ...f.args, nmh: undefined, nmhs: dirs });
  const other = join(dirs[0], 'other.json');
  writeFileSync(other, '{}');
  uninstallHost({ base: f.base, nmhs: dirs });
  for (const m of manifestFiles) assert.equal(existsSync(m), false);
  assert.equal(existsSync(other), true);
});

test('v21-a: registeredLine refuses an empty list', () => {
  assert.throws(() => registeredLine([]), /no browser to register/);
});

test('v21-b: install with an unknown --browser prints the message, no stack trace, exit 1, writes nothing', () => {
  const r = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../../bridge/install.mjs', import.meta.url)), '--browser', 'netscape'],
    {
      encoding: 'utf8',
    },
  );
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^Install failed: unknown browser "netscape"; known: chrome,/);
  assert.doesNotMatch(r.stderr, /\n\s+at /);
  assert.equal(r.stdout, '');
});

const STORE_ID = 'ponmlkjihgfedcbaponmlkjihgfedcba';

test('ids-b: allowed_origins lists both IDs', () => {
  const f = fixture();
  const { manifestFile } = installHost({ ...f.args, config: { ...f.config, storeIds: [STORE_ID] } });
  assert.deepEqual(JSON.parse(readFileSync(manifestFile, 'utf8')).allowed_origins, [
    `chrome-extension://${ID}/`,
    `chrome-extension://${STORE_ID}/`,
  ]);
});

test('ids-c: an ID not matching [a-p]{32} is dropped, duplicates and the pinned ID again are removed', () => {
  const storeIds = [
    '',
    'abc',
    `${STORE_ID}\n`,
    ` ${STORE_ID}`,
    `${STORE_ID}a`,
    'Q'.repeat(32),
    'q'.repeat(32),
    5,
    STORE_ID,
    STORE_ID,
    ID,
  ];
  assert.deepEqual(hostManifest({ hostSh: '/h/host.sh', id: ID, storeIds }).allowed_origins, [
    `chrome-extension://${ID}/`,
    `chrome-extension://${STORE_ID}/`,
  ]);
  assert.deepEqual(hostManifest({ hostSh: '/h/host.sh', id: ID, storeIds: 'nope' }).allowed_origins, [
    `chrome-extension://${ID}/`,
  ]);
});

test('ids-d: config.json is 0600 and its folder 0700, even under a lax umask', {
  skip: process.platform === 'win32',
}, () => {
  const f = fixture();
  const old = process.umask(0o000);
  try {
    const { dest } = installHost(f.args);
    assert.equal(statSync(join(dest, 'config.json')).mode & 0o777, 0o600);
    assert.equal(statSync(dest).mode & 0o777, 0o700);
  } finally {
    process.umask(old);
  }
});

test('ids-e: the install line names store IDs only when there are some', () => {
  assert.equal(installedLine(ID, []), `Installed the native messaging host for extension ${ID}.`);
  assert.equal(installedLine(ID), `Installed the native messaging host for extension ${ID}.`);
  assert.equal(
    installedLine(ID, [STORE_ID]),
    `Installed the native messaging host for extension ${ID} and 1 store ID.`,
  );
  assert.equal(
    installedLine(ID, [STORE_ID, STORE_ID]),
    `Installed the native messaging host for extension ${ID} and 2 store IDs.`,
  );
});

test('inst-atomic: a failed install leaves the installed bridge as it was', () => {
  const f = fixture();
  mkdirSync(join(f.base, 'bridge'), { recursive: true });
  writeFileSync(join(f.base, 'bridge', 'host.mjs'), 'OLD');
  assert.throws(() => installHost({ ...f.args, config: { extensionId: 'x', bad: 1n } }));
  assert.equal(readFileSync(join(f.base, 'bridge', 'host.mjs'), 'utf8'), 'OLD');
  assert.equal(existsSync(join(f.base, 'bridge.new')), false);
});

test('uninst-a: the not-removed note does not claim the mod is installed', () => {
  assert.equal(
    modNotRemovedText(),
    `Note: the Claude Code mod was not removed; it may not have been installed. To remove it by hand, run: claude plugin uninstall ${MOD_NAME}@${MOD_NAME} --scope user`,
  );
});

test('inst-rollback: a failed swap puts the old bridge back', () => {
  const f = fixture();
  mkdirSync(join(f.base, 'bridge'), { recursive: true });
  writeFileSync(join(f.base, 'bridge', 'host.mjs'), 'OLD');
  let n = 0;
  const rename = (a, b) => {
    n += 1;
    if (n === 2) throw new Error('rename failed');
    renameSync(a, b);
  };
  assert.throws(() => installHost({ ...f.args, rename }), /rename failed/);
  assert.equal(readFileSync(join(f.base, 'bridge', 'host.mjs'), 'utf8'), 'OLD');
  assert.equal(existsSync(join(f.base, 'bridge.new')), false);
});

test("inst-l: runtimeFiles(SRC, 'launch.mjs') is copied by installHost, launch.mjs included", () => {
  const f = fixture();
  const want = runtimeFiles(SRC, 'launch.mjs');
  assert.ok(want.includes('launch.mjs'));
  installHost(f.args);
  for (const rel of want) assert.equal(existsSync(join(f.base, 'bridge', rel)), true, rel);
});

test('inst-t-a: whichAllArgs per platform, exactly', () => {
  assert.deepEqual(whichAllArgs('darwin', '/bin/bash', ['tmux']), ['/bin/zsh', ['-lc', 'command -v tmux']]);
  assert.deepEqual(whichAllArgs('linux', '/usr/bin/fish', ['kitty', 'tmux']), [
    '/usr/bin/fish',
    ['-lc', 'command -v kitty tmux'],
  ]);
  assert.deepEqual(whichAllArgs('linux', '', ['kitty']), ['/bin/sh', ['-lc', 'command -v kitty']]);
  assert.deepEqual(whichAllArgs('win32', undefined, ['wezterm', 'wt']), ['where.exe', ['wezterm', 'wt']]);
});

test('inst-t-b: parseWhichAll keeps absolute paths by name, drops "kitty: aliased to …" and unlisted names, and strips .exe on win32', () => {
  const posixOut = [
    'kitty: aliased to /opt/homebrew/bin/kitty --single-instance',
    '/usr/local/bin/tmux',
    '/opt/homebrew/bin/tmux',
    '/usr/bin/other',
    'relative/kitty',
    '/usr/bin/kitty',
  ].join('\n');
  assert.deepEqual(parseWhichAll(posixOut, ['kitty', 'tmux'], 'linux'), {
    tmux: '/usr/local/bin/tmux',
    kitty: '/usr/bin/kitty',
  });
  const winOut = [
    'INFO: Could not find files for the given pattern(s).',
    'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe',
    'C:\\Second\\wt.exe',
    'C:\\Program Files\\WezTerm\\wezterm.EXE',
    'C:\\Other\\extra.exe',
  ].join('\r\n');
  assert.deepEqual(parseWhichAll(winOut, ['wezterm', 'wt'], 'win32'), {
    wt: 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe',
    wezterm: 'C:\\Program Files\\WezTerm\\wezterm.EXE',
  });
});

test('inst-t-c: terminalsLine, both texts exactly', () => {
  assert.equal(terminalsLine(['Rex', 'iTerm2', 'Terminal']), 'New sessions can start in: Rex, iTerm2, Terminal.');
  assert.equal(
    terminalsLine([]),
    'Warning: no terminal found for new sessions. Install one, then run "just install" again.',
  );
});

test('rename-a: uninstallLegacyRename removes pre-v4 pick-to-claude manifest, app dir and mod', async () => {
  const root = mkdtempSync(join(tmpdir(), 'p2c-leg-'));
  const nmh = join(root, 'nmh');
  const legacyDir = join(root, 'pick-to-claude');
  const currentDir = join(root, 'pick-and-pass');
  mkdirSync(nmh, { recursive: true });
  mkdirSync(legacyDir, { recursive: true });
  mkdirSync(currentDir, { recursive: true });
  writeFileSync(join(nmh, 'com.pick_to_claude.bridge.json'), '{}');
  writeFileSync(join(nmh, 'com.pick_and_pass.bridge.json'), '{}');
  const calls = [];
  await uninstallLegacyRename({
    base: currentDir,
    nmhs: [nmh],
    claude: '/bin/claude',
    runCmd: async (file, args) => {
      calls.push([file, args]);
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(existsSync(join(nmh, 'com.pick_to_claude.bridge.json')), false);
  assert.equal(existsSync(join(nmh, 'com.pick_and_pass.bridge.json')), true);
  assert.equal(existsSync(legacyDir), false);
  assert.equal(existsSync(currentDir), true);
  assert.deepEqual(calls, [
    ['/bin/claude', ['plugin', 'uninstall', 'pick-to-claude@pick-to-claude', '--scope', 'user']],
    ['/bin/claude', ['plugin', 'marketplace', 'remove', 'pick-to-claude']],
  ]);
});
