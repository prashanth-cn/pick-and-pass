import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  buildSteps,
  detectLinuxPkgManager,
  formatNextSteps,
  inspectEnvironment,
  justInstallHint,
  linuxOptionalHint,
  nodeInstallHint,
  parseArgs,
  parseVersion,
  versionAtLeast,
} from '../../scripts/setup.mjs';

const REPO = join(import.meta.dirname, '..', '..');

test('setup-a: parseVersion and versionAtLeast handle v-prefixes and 2-part minimums', () => {
  assert.deepEqual(parseVersion('v24.21.0'), [24, 21, 0]);
  assert.deepEqual(parseVersion('22.2'), [22, 2, 0]);
  assert.equal(parseVersion('not-a-version'), null);
  assert.equal(versionAtLeast('v22.2.0', '22.2'), true);
  assert.equal(versionAtLeast('v24.0.0', '22.2'), true);
  assert.equal(versionAtLeast('v22.1.9', '22.2'), false);
  assert.equal(versionAtLeast('v20.18.0', '22.2'), false);
});

test('setup-b: parseArgs accepts known flags and rejects unknown ones', () => {
  assert.deepEqual(parseArgs([]), {
    dryRun: false,
    withDeps: false,
    skipPlaywright: false,
    installBridge: false,
    check: false,
    help: false,
  });
  assert.deepEqual(parseArgs(['--dry-run', '--with-deps', '--skip-playwright', '--install-bridge', '--check']), {
    dryRun: true,
    withDeps: true,
    skipPlaywright: true,
    installBridge: true,
    check: true,
    help: false,
  });
  assert.equal(parseArgs(['-h']).help, true);
  assert.throws(() => parseArgs(['--nope']), /unknown option "--nope"/);
});

test('setup-c: Linux package manager detection and optional helper hints', () => {
  assert.equal(detectLinuxPkgManager({ osRelease: 'ID=ubuntu\nID_LIKE=debian' }), 'apt');
  assert.equal(detectLinuxPkgManager({ osRelease: 'ID=fedora' }), 'dnf');
  assert.equal(detectLinuxPkgManager({ osRelease: 'ID=arch' }), 'pacman');
  assert.equal(detectLinuxPkgManager({ hasBin: (b) => b === 'zypper' }), 'zypper');
  assert.equal(detectLinuxPkgManager({ hasBin: () => false }), null);

  assert.equal(
    linuxOptionalHint('apt', { wayland: true, missingClipboard: true, missingPicker: true }),
    'sudo apt install wl-clipboard zenity',
  );
  assert.equal(
    linuxOptionalHint('dnf', { wayland: false, missingClipboard: true, missingPicker: false }),
    'sudo dnf install xclip',
  );
  assert.equal(linuxOptionalHint('pacman', { wayland: false, missingClipboard: false, missingPicker: false }), null);
  assert.match(justInstallHint('darwin'), /brew install just/);
  assert.match(justInstallHint('win32'), /winget install Casey\.Just/);
  assert.match(justInstallHint('linux', 'apt'), /sudo apt install just/);
  assert.match(nodeInstallHint('darwin'), /brew install node/);
  assert.match(nodeInstallHint('win32'), /winget/);
});

test('setup-d: inspectEnvironment reports missing prerequisites and OS-specific guidance', () => {
  const linux = inspectEnvironment({
    platform: 'linux',
    nodeVersion: 'v24.1.0',
    minNode: '22.2',
    env: { WAYLAND_DISPLAY: 'wayland-0' },
    osRelease: 'ID=ubuntu',
    which: (name) => ({ npm: '/usr/bin/npm', git: '/usr/bin/git', 'apt-get': '/usr/bin/apt-get' })[name] ?? null,
    gitSigning: false,
  });
  assert.deepEqual(linux.errors, []);
  assert.equal(linux.linuxTools.wayland, true);
  assert.equal(linux.linuxTools.clipboard, null);
  assert.equal(linux.linuxTools.picker, null);
  assert.ok(linux.notes.some((n) => n.includes('sudo apt install wl-clipboard zenity')));
  assert.ok(linux.notes.some((n) => n.includes('sudo apt install just')));
  assert.ok(linux.notes.some((n) => n.includes('git commit -S')));

  const oldNode = inspectEnvironment({
    platform: 'darwin',
    nodeVersion: 'v20.10.0',
    minNode: '22.2',
    which: (name) => (name === 'npm' ? '/opt/homebrew/bin/npm' : null),
  });
  assert.equal(oldNode.nodeOk, false);
  assert.ok(oldNode.errors.some((e) => e.includes('Node.js 22.2+ is required')));

  const winCmdClaude = inspectEnvironment({
    platform: 'win32',
    nodeVersion: 'v22.5.0',
    minNode: '22.2',
    which: (name) =>
      ({ 'npm.cmd': 'C:\\Program Files\\nodejs\\npm.cmd', git: 'C:\\Git\\git.exe', claude: 'C:\\npm\\claude.cmd' })[
        name
      ] ?? null,
  });
  assert.deepEqual(winCmdClaude.errors, []);
  assert.ok(winCmdClaude.warnings.some((w) => w.includes('native claude.exe')));
});

test('setup-e: buildSteps builds platform-correct commands without shell on POSIX', () => {
  const linuxSteps = buildSteps(parseArgs(['--with-deps', '--install-bridge', '--check']), {
    platform: 'linux',
    node: '/usr/local/bin/node',
  });
  assert.deepEqual(
    linuxSteps.map((s) => [s.file, s.args, s.shell]),
    [
      ['npm', ['ci'], false],
      ['npx', ['playwright', 'install', 'chromium'], false],
      ['npx', ['playwright', 'install-deps', 'chromium'], false],
      ['/usr/local/bin/node', ['bridge/install.mjs'], false],
      ['npx', ['biome', 'ci', '.'], false],
      ['/usr/local/bin/node', ['--test', 'tests/unit/**/*.test.mjs'], false],
      ['/usr/local/bin/node', ['--test', '--test-timeout=60000', 'tests/dom/**/*.test.mjs'], false],
      ['/usr/local/bin/node', ['--test', '--test-timeout=120000', 'tests/e2e/**/*.test.mjs'], false],
    ],
  );

  const winSteps = buildSteps(parseArgs([]), { platform: 'win32', node: 'C:\\node.exe' });
  assert.deepEqual(
    winSteps.map((s) => [s.file, s.args, s.shell]),
    [
      ['npm.cmd', ['ci'], true],
      ['npx.cmd', ['playwright', 'install', 'chromium'], true],
    ],
  );

  const skipPw = buildSteps(parseArgs(['--skip-playwright', '--with-deps']), { platform: 'linux', node: '/bin/node' });
  assert.equal(skipPw.length, 1);
});

test('setup-f: formatNextSteps adapts to platform and just availability', () => {
  const linuxNoJust = formatNextSteps({ platform: 'linux', justPath: null, env: {}, home: '/home/dev' });
  assert.ok(linuxNoJust.some((l) => l.includes('npm run check')));
  assert.ok(linuxNoJust.some((l) => l.includes('node bridge/install.mjs')));
  assert.ok(linuxNoJust.some((l) => l.includes('Read(~/.cache/pick-and-pass/**)')));
  assert.ok(linuxNoJust.some((l) => l.includes('--with-deps')));

  const macJust = formatNextSteps({
    platform: 'darwin',
    justPath: '/opt/homebrew/bin/just',
    env: {},
    home: '/Users/dev',
  });
  assert.ok(macJust.some((l) => l.includes('just check')));
  assert.ok(macJust.some((l) => l.includes('just install')));
  assert.ok(macJust.some((l) => l.includes('Read(~/Library/Caches/pick-and-pass/**)')));
});

test('setup-g: running scripts/setup.mjs --dry-run exits 0 and prints planned commands', () => {
  const r = spawnSync(process.execPath, [join(REPO, 'scripts', 'setup.mjs'), '--dry-run'], {
    cwd: REPO,
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Pick and Pass dev setup/);
  assert.match(r.stdout, /npm(\.cmd)? ci/);
  assert.match(r.stdout, /playwright install chromium/);
  assert.match(r.stdout, /Dry run complete/);
});
