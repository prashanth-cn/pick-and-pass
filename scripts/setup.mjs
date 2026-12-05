// Cross-platform developer setup for Pick and Pass (macOS, Linux, Windows).
// Run directly with `node scripts/setup.mjs`, `npm run setup`, or `just setup`.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { arch, homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRule } from '../bridge/install.mjs';
import { platformPaths } from '../bridge/platform.mjs';

const REPO = join(import.meta.dirname, '..');

export const USAGE = `Usage: node scripts/setup.mjs [options]

Cross-platform dev setup for Pick and Pass (macOS, Linux, Windows).
Checks prerequisites, installs npm dev dependencies, and installs Playwright Chromium.

Options:
  --dry-run          Print environment checks and planned steps without making changes
  --with-deps        On Linux, also install Playwright Chromium OS libraries (may prompt for sudo)
  --skip-playwright  Skip installing Playwright Chromium
  --install-bridge   Also run bridge/install.mjs after dev setup
  --check            Run lint and all test suites after setup
  -h, --help         Show this help text
`;

export function parseArgs(argv) {
  const opts = {
    dryRun: false,
    withDeps: false,
    skipPlaywright: false,
    installBridge: false,
    check: false,
    help: false,
  };
  for (const arg of argv) {
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--with-deps') opts.withDeps = true;
    else if (arg === '--skip-playwright') opts.skipPlaywright = true;
    else if (arg === '--install-bridge') opts.installBridge = true;
    else if (arg === '--check') opts.check = true;
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else throw new Error(`unknown option "${arg}" (try --help)`);
  }
  return opts;
}

export function parseVersion(raw) {
  const m = String(raw ?? '')
    .trim()
    .replace(/^v/, '')
    .match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
}

export function versionAtLeast(actual, min) {
  const a = parseVersion(actual);
  const b = parseVersion(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

export const npmBin = (platform = process.platform) => (platform === 'win32' ? 'npm.cmd' : 'npm');
export const npxBin = (platform = process.platform) => (platform === 'win32' ? 'npx.cmd' : 'npx');

export function minNodeVersion(root = REPO) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  return String(pkg.engines?.node ?? '22.2').replace(/^>=\s*/, '');
}

export function nodeInstallHint(platform = process.platform) {
  if (platform === 'darwin') return 'brew install node';
  if (platform === 'win32') return 'winget install OpenJS.NodeJS.LTS';
  return 'install Node.js 22.2+ via your distro package manager, nvm, or https://nodejs.org';
}

export function justInstallHint(platform = process.platform, pkgManager = null) {
  if (platform === 'darwin') return 'brew install just';
  if (platform === 'win32') return 'winget install Casey.Just';
  if (pkgManager === 'apt') return 'sudo apt install just';
  if (pkgManager === 'dnf') return 'sudo dnf install just';
  if (pkgManager === 'pacman') return 'sudo pacman -S just';
  if (pkgManager === 'zypper') return 'sudo zypper install just';
  if (pkgManager === 'apk') return 'sudo apk add just';
  return 'install just from https://github.com/casey/just (or use npm scripts instead)';
}

export function detectLinuxPkgManager({ osRelease = '', hasBin = () => false } = {}) {
  if (hasBin('apt-get') || /\b(ubuntu|debian)\b/i.test(osRelease)) return 'apt';
  if (hasBin('dnf') || /\b(fedora|rhel|centos|rocky|alma)\b/i.test(osRelease)) return 'dnf';
  if (hasBin('pacman') || /\b(arch|manjaro|endeavouros)\b/i.test(osRelease)) return 'pacman';
  if (hasBin('zypper') || /\b(suse|opensuse)\b/i.test(osRelease)) return 'zypper';
  if (hasBin('apk') || /\balpine\b/i.test(osRelease)) return 'apk';
  return null;
}

export function linuxOptionalHint(pkgManager, { wayland = false, missingClipboard = false, missingPicker = false }) {
  const pkgs = [];
  if (missingClipboard) pkgs.push(wayland ? 'wl-clipboard' : 'xclip');
  if (missingPicker) pkgs.push('zenity');
  if (!pkgs.length) return null;
  if (pkgManager === 'apt') return `sudo apt install ${pkgs.join(' ')}`;
  if (pkgManager === 'dnf') return `sudo dnf install ${pkgs.join(' ')}`;
  if (pkgManager === 'pacman') return `sudo pacman -S ${pkgs.join(' ')}`;
  if (pkgManager === 'zypper') return `sudo zypper install ${pkgs.join(' ')}`;
  if (pkgManager === 'apk') return `sudo apk add ${pkgs.join(' ')}`;
  return `install ${pkgs.join(' and ')} via your package manager`;
}

export function findBin(name, { platform = process.platform, runSync = spawnSync } = {}) {
  const cmd = platform === 'win32' ? 'where.exe' : 'which';
  const r = runSync(cmd, [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  if (r.status !== 0) return null;
  const line = String(r.stdout ?? '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean);
  return line || null;
}

export function inspectEnvironment({
  platform = process.platform,
  nodeVersion = process.version,
  minNode = minNodeVersion(),
  env = process.env,
  which = (name) => findBin(name, { platform }),
  osRelease = platform === 'linux' && existsSync('/etc/os-release') ? readFileSync('/etc/os-release', 'utf8') : '',
  gitSigning = null,
} = {}) {
  const errors = [];
  const warnings = [];
  const notes = [];

  const nodeOk = versionAtLeast(nodeVersion, minNode);
  if (!nodeOk) {
    errors.push(`Node.js ${minNode}+ is required (found ${nodeVersion}). Install: ${nodeInstallHint(platform)}`);
  }

  const npmPath = which(npmBin(platform)) ?? (platform === 'win32' ? which('npm') : null);
  if (!npmPath) errors.push(`npm not found on PATH. Install Node.js/npm: ${nodeInstallHint(platform)}`);

  const gitPath = which('git');
  if (!gitPath) warnings.push('git not found on PATH.');

  const pkgManager =
    platform === 'linux' ? detectLinuxPkgManager({ osRelease, hasBin: (b) => Boolean(which(b)) }) : null;

  const justPath = which('just');
  if (!justPath) {
    notes.push(`just (optional task runner) not found — install with: ${justInstallHint(platform, pkgManager)}`);
  }

  const agents = ['claude', 'codex', 'agy'].filter((a) => Boolean(which(a)));
  if (platform === 'win32') {
    const claudePath = which('claude');
    if (claudePath && /\.(cmd|bat)$/i.test(claudePath)) {
      warnings.push(`claude at ${claudePath} is a script; pick-and-pass needs native claude.exe on Windows.`);
    }
  }

  let linuxTools = null;
  if (platform === 'linux') {
    const wayland = env.XDG_SESSION_TYPE === 'wayland' || Boolean(env.WAYLAND_DISPLAY);
    const clipboard = ['wl-copy', 'xclip', 'xsel'].find((b) => Boolean(which(b))) ?? null;
    const picker = ['zenity', 'kdialog'].find((b) => Boolean(which(b))) ?? null;
    const browsers = [
      'google-chrome',
      'chromium',
      'chromium-browser',
      'brave-browser',
      'microsoft-edge',
      'vivaldi',
    ].filter((b) => Boolean(which(b)));
    linuxTools = { wayland, clipboard, picker, browsers, pkgManager };
    if (!clipboard || !picker) {
      const hint = linuxOptionalHint(pkgManager, {
        wayland,
        missingClipboard: !clipboard,
        missingPicker: !picker,
      });
      const missing = [
        !clipboard && 'clipboard (wl-copy/xclip/xsel)',
        !picker && 'folder picker (zenity/kdialog)',
      ].filter(Boolean);
      notes.push(`Optional Linux desktop helpers missing: ${missing.join(', ')}. Install: ${hint}`);
    }
    if (!browsers.length) {
      notes.push('No Chromium-based browser found on PATH (Playwright Chromium will still run tests).');
    }
  }

  if (gitSigning === false) {
    notes.push('Git commit signing is not enabled (CONTRIBUTING.md requires `git commit -S`).');
  }

  return {
    platform,
    nodeVersion,
    minNode,
    nodeOk,
    npmPath,
    gitPath,
    justPath,
    agents,
    pkgManager,
    linuxTools,
    errors,
    warnings,
    notes,
  };
}

export function buildSteps(opts, { platform = process.platform, node = process.execPath } = {}) {
  const npm = npmBin(platform);
  const npx = npxBin(platform);
  const win = platform === 'win32';
  const steps = [{ label: 'Install npm dev dependencies', file: npm, args: ['ci'], shell: win }];
  if (!opts.skipPlaywright) {
    steps.push({
      label: 'Install Playwright Chromium',
      file: npx,
      args: ['playwright', 'install', 'chromium'],
      shell: win,
    });
    if (opts.withDeps && platform === 'linux') {
      steps.push({
        label: 'Install Playwright Chromium OS dependencies (Linux)',
        file: npx,
        args: ['playwright', 'install-deps', 'chromium'],
        shell: false,
      });
    }
  }
  if (opts.installBridge) {
    steps.push({
      label: 'Install local native messaging bridge and Claude Code mod',
      file: node,
      args: ['bridge/install.mjs'],
      shell: false,
    });
  }
  if (opts.check) {
    steps.push(
      { label: 'Lint and format check (Biome)', file: npx, args: ['biome', 'ci', '.'], shell: win },
      { label: 'Unit tests', file: node, args: ['--test', 'tests/unit/**/*.test.mjs'], shell: false },
      {
        label: 'DOM tests (Playwright)',
        file: node,
        args: ['--test', '--test-timeout=60000', 'tests/dom/**/*.test.mjs'],
        shell: false,
      },
      {
        label: 'End-to-end tests (Chromium + extension)',
        file: node,
        args: ['--test', '--test-timeout=120000', 'tests/e2e/**/*.test.mjs'],
        shell: false,
      },
    );
  }
  return steps;
}

function checkGitSigning(root) {
  const r = spawnSync('git', ['-C', root, 'config', '--get', 'user.signingkey'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return r.status === 0 && Boolean(r.stdout.trim());
}

export function formatNextSteps({
  platform = process.platform,
  justPath = null,
  env = process.env,
  home = homedir(),
} = {}) {
  const paths = platformPaths({ platform, env, home });
  const checkCmd = justPath ? 'just check' : 'npm run check';
  const installCmd = justPath ? 'just install' : 'node bridge/install.mjs';
  const lines = [
    'Next steps:',
    `  1. Verify your dev setup: ${checkCmd}`,
    `  2. Install the local bridge + Claude Code mod (optional for test-only dev): ${installCmd}`,
    '  3. Load extension/ unpacked at chrome://extensions (Developer mode)',
    `  4. Add ${readRule(paths.cacheDir, home)} to ~/.claude/settings.json for Claude Code`,
  ];
  if (platform === 'linux') {
    lines.push('  Note: if Playwright Chromium reports missing shared libs, re-run with --with-deps.');
  }
  return lines;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`setup: ${err.message}`);
    process.exit(2);
  }
  if (opts.help) {
    process.stdout.write(USAGE);
    return;
  }

  const info = inspectEnvironment({ gitSigning: checkGitSigning(REPO) });
  console.log(`Pick and Pass dev setup (${info.platform}/${arch()}, Node ${info.nodeVersion})`);
  console.log(`  Repo:   ${REPO}`);
  console.log(
    `  Tools:  npm=${info.npmPath ? 'ok' : 'missing'}, git=${info.gitPath ? 'ok' : 'missing'}, just=${info.justPath ? 'ok' : 'optional'}`,
  );
  console.log(`  Agents: ${info.agents.length ? info.agents.join(', ') : 'none detected (optional)'}`);
  if (info.linuxTools) {
    const { wayland, clipboard, picker, browsers } = info.linuxTools;
    console.log(
      `  Linux:  session=${wayland ? 'wayland' : 'x11'}, clipboard=${clipboard ?? 'none'}, picker=${picker ?? 'none'}, browsers=${browsers.length ? browsers.join(', ') : 'none'}`,
    );
  }
  for (const w of info.warnings) console.log(`  Warning: ${w}`);
  for (const n of info.notes) console.log(`  Note:    ${n}`);
  if (info.errors.length) {
    for (const e of info.errors) console.error(`Error: ${e}`);
    process.exit(1);
  }

  const steps = buildSteps(opts);
  for (const step of steps) {
    const cmdLine = `${step.file} ${step.args.join(' ')}`;
    console.log(`\n==> ${step.label}`);
    console.log(`$ ${cmdLine}`);
    if (opts.dryRun) continue;
    const r = spawnSync(step.file, step.args, { cwd: REPO, stdio: 'inherit', shell: step.shell });
    if (r.error) {
      console.error(`setup: could not run ${step.file}: ${r.error.message}`);
      process.exit(1);
    }
    if (r.status !== 0) {
      if (process.platform === 'linux' && step.args.includes('playwright') && !opts.withDeps) {
        console.error(
          'Tip: on a fresh Linux machine, try `node scripts/setup.mjs --with-deps` to install OS libraries.',
        );
      }
      process.exit(r.status ?? 1);
    }
  }

  console.log(opts.dryRun ? '\nDry run complete (no changes made).' : '\nDev setup complete.');
  for (const line of formatNextSteps({ justPath: info.justPath })) console.log(line);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
