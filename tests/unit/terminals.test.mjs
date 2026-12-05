import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { takeLaunch } from '../../bridge/launch-file.mjs';
import {
  checkPaths,
  commandFor,
  detectTerminals,
  findTerminals,
  ITERM_JXA,
  parseZellijSession,
  SPACE_PATH,
  shellCommand,
  start,
  TERMINAL_JXA,
  terminalList,
  UNSAFE_PATH,
  warpLaunchDir,
  warpYaml,
} from '../../bridge/targets/terminals.mjs';
import { binEnv, TERMINAL_IDS, TERMINALS, terminalBins } from '../../bridge/terminal-list.mjs';

function makeBin(dir, name, mode = 0o755) {
  const f = join(dir, name);
  writeFileSync(f, '#!/bin/sh\nexit 0\n');
  chmodSync(f, mode);
  return f;
}

test('td-a: TERMINALS ids, names, os, app and bin are exactly the table', () => {
  assert.deepEqual(TERMINALS, [
    { id: 'rex', name: 'Rex', os: ['darwin', 'linux'] },
    { id: 'herdr', name: 'Herdr', os: ['darwin', 'linux'] },
    { id: 'iterm2', name: 'iTerm2', os: ['darwin'], app: 'iTerm.app' },
    { id: 'ghostty', name: 'Ghostty', os: ['darwin', 'linux'], app: 'Ghostty.app', bin: 'ghostty' },
    { id: 'warp', name: 'Warp', os: ['darwin', 'linux'], app: 'Warp.app', bin: 'warp-terminal' },
    { id: 'kitty', name: 'kitty', os: ['darwin', 'linux'], app: 'kitty.app', bin: 'kitty' },
    { id: 'wezterm', name: 'WezTerm', os: ['darwin', 'linux', 'win32'], app: 'WezTerm.app', bin: 'wezterm' },
    { id: 'alacritty', name: 'Alacritty', os: ['darwin', 'linux', 'win32'], app: 'Alacritty.app', bin: 'alacritty' },
    { id: 'rio', name: 'Rio', os: ['darwin', 'linux', 'win32'], app: 'Rio.app', bin: 'rio' },
    { id: 'contour', name: 'Contour', os: ['darwin', 'linux', 'win32'], app: 'Contour.app', bin: 'contour' },
    { id: 'foot', name: 'Foot', os: ['linux'], bin: 'foot' },
    { id: 'cmux', name: 'cmux', os: ['darwin'], bin: 'cmux' },
    { id: 'tmux', name: 'tmux', os: ['darwin', 'linux'], bin: 'tmux' },
    { id: 'zellij', name: 'Zellij', os: ['darwin', 'linux'], bin: 'zellij' },
    { id: 'ptyxis', name: 'Ptyxis', os: ['linux'], bin: 'ptyxis' },
    { id: 'kgx', name: 'GNOME Console', os: ['linux'], bin: 'kgx' },
    { id: 'gnome-terminal', name: 'GNOME Terminal', os: ['linux'], bin: 'gnome-terminal' },
    { id: 'konsole', name: 'Konsole', os: ['linux'], bin: 'konsole' },
    { id: 'xfce4-terminal', name: 'Xfce Terminal', os: ['linux'], bin: 'xfce4-terminal' },
    { id: 'terminator', name: 'Terminator', os: ['linux'], bin: 'terminator' },
    { id: 'tilix', name: 'Tilix', os: ['linux'], bin: 'tilix' },
    { id: 'terminal', name: 'Terminal', os: ['darwin'], app: 'Terminal.app' },
    { id: 'x-terminal-emulator', name: 'x-terminal-emulator', os: ['linux'], bin: 'x-terminal-emulator' },
    { id: 'wt', name: 'Windows Terminal', os: ['win32'], bin: 'wt' },
  ]);
  assert.deepEqual(
    TERMINAL_IDS,
    TERMINALS.map((t) => t.id),
  );
});

test('td-b: terminalBins is [cmux, tmux, zellij] on darwin; linux CLIs on linux; wezterm, alacritty, rio, contour, wt on win32', () => {
  assert.deepEqual(terminalBins('darwin'), ['cmux', 'tmux', 'zellij']);
  assert.deepEqual(terminalBins('linux'), [
    'ghostty',
    'warp-terminal',
    'kitty',
    'wezterm',
    'alacritty',
    'rio',
    'contour',
    'foot',
    'tmux',
    'zellij',
    'ptyxis',
    'kgx',
    'gnome-terminal',
    'konsole',
    'xfce4-terminal',
    'terminator',
    'tilix',
    'x-terminal-emulator',
  ]);
  assert.deepEqual(terminalBins('win32'), ['wezterm', 'alacritty', 'rio', 'contour', 'wt']);
});

test("td-c: binEnv('gnome-terminal') is PAP_GNOME_TERMINAL_BIN", () => {
  assert.equal(binEnv('gnome-terminal'), 'PAP_GNOME_TERMINAL_BIN');
  assert.equal(binEnv('tmux'), 'PAP_TMUX_BIN');
  assert.equal(binEnv('x-terminal-emulator'), 'PAP_X_TERMINAL_EMULATOR_BIN');
});

test('td-d: darwin finds iTerm.app and Terminal.app in a temp appDir, in TERMINALS order, with the bundle path', () => {
  const dir1 = mkdtempSync(join(tmpdir(), 'p2c-apps1-'));
  const dir2 = mkdtempSync(join(tmpdir(), 'p2c-apps2-'));
  mkdirSync(join(dir2, 'Terminal.app'));
  mkdirSync(join(dir1, 'iTerm.app'));
  const found = findTerminals('darwin', { appDirs: [dir1, dir2], bins: {} });
  assert.deepEqual(found, [
    { id: 'iterm2', name: 'iTerm2', app: join(dir1, 'iTerm.app') },
    { id: 'terminal', name: 'Terminal', app: join(dir2, 'Terminal.app') },
  ]);
  assert.deepEqual(terminalList(found), [
    { id: 'iterm2', name: 'iTerm2' },
    { id: 'terminal', name: 'Terminal' },
  ]);
});

test('td-e: a CLI counts only as an absolute executable path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p2c-cli-'));
  const ok = makeBin(dir, 'ghostty', 0o755);
  const plain = makeBin(dir, 'wezterm', 0o644);
  const folder = join(dir, 'konsole');
  mkdirSync(folder);
  const found = findTerminals('linux', {
    bins: { ghostty: ok, kitty: 'kitty', wezterm: plain, konsole: folder },
  });
  assert.deepEqual(found, [{ id: 'ghostty', name: 'Ghostty', bin: ok }]);
});

test('td-f: tmux counts only when list-sessions exits 0 with output; no tmux bin runs nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p2c-tmux-'));
  const tmux = makeBin(dir, 'tmux');
  const calls = [];
  const mkCtx = (bins, reply) => ({
    platform: 'darwin',
    config: { appDirs: [], bins },
    run: async (file, args, opts) => {
      calls.push({ file, args, opts });
      if (reply instanceof Error) throw reply;
      return reply;
    },
  });
  assert.deepEqual(await detectTerminals(mkCtx({}, { code: 0, stdout: '$1\n', stderr: '' })), []);
  assert.equal(calls.length, 0);

  const live = await detectTerminals(mkCtx({ tmux }, { code: 0, stdout: '$1\n', stderr: '' }));
  assert.deepEqual(live, [{ id: 'tmux', name: 'tmux', bin: tmux }]);
  assert.deepEqual(calls[0], { file: tmux, args: ['list-sessions', '-F', '#{session_id}'], opts: { timeoutMs: 1000 } });

  assert.deepEqual(await detectTerminals(mkCtx({ tmux }, { code: 0, stdout: '  \n', stderr: '' })), []);
  assert.deepEqual(await detectTerminals(mkCtx({ tmux }, { code: 1, stdout: '', stderr: 'no server' })), []);
  assert.deepEqual(await detectTerminals(mkCtx({ tmux }, new Error('timed out'))), []);
});

test('td-z: zellij counts only when list-sessions has a live (non-EXITED) session, preferring (current)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p2c-zellij-'));
  const zellij = makeBin(dir, 'zellij');
  const calls = [];
  const mkCtx = (bins, reply) => ({
    platform: 'darwin',
    config: { appDirs: [], bins },
    run: async (file, args, opts) => {
      calls.push({ file, args, opts });
      if (reply instanceof Error) throw reply;
      return reply;
    },
  });
  assert.equal(parseZellijSession('dead [Created 2h ago] (EXITED - attach to resurrect)\n'), null);
  assert.equal(parseZellijSession('old [Created 1h ago]\nwork [Created 2m ago] (current)\n'), 'work');
  assert.equal(parseZellijSession('-flag [Created 1m ago]\n'), null);

  const live = await detectTerminals(
    mkCtx({ zellij }, { code: 0, stdout: 'dead [Created 1h ago] (EXITED)\nwork [Created 2m ago]\n', stderr: '' }),
  );
  assert.deepEqual(live, [{ id: 'zellij', name: 'Zellij', bin: zellij, session: 'work' }]);
  assert.deepEqual(calls[0], { file: zellij, args: ['list-sessions', '--no-formatting'], opts: { timeoutMs: 1000 } });
  assert.deepEqual(terminalList(live), [{ id: 'zellij', name: 'Zellij' }]);

  assert.deepEqual(
    await detectTerminals(mkCtx({ zellij }, { code: 0, stdout: 'dead [Created 1h ago] (EXITED)\n', stderr: '' })),
    [],
  );
  assert.deepEqual(await detectTerminals(mkCtx({ zellij }, { code: 1, stdout: '', stderr: 'no active sessions' })), []);
  assert.deepEqual(await detectTerminals(mkCtx({ zellij }, new Error('timed out'))), []);
});

test('td-cmux: cmux counts only when ping exits 0', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p2c-cmux-'));
  const cmux = makeBin(dir, 'cmux');
  const calls = [];
  const mkCtx = (reply) => ({
    platform: 'darwin',
    config: { appDirs: [], bins: { cmux } },
    run: async (file, args, opts) => {
      calls.push({ file, args, opts });
      if (reply instanceof Error) throw reply;
      return reply;
    },
  });
  const live = await detectTerminals(mkCtx({ code: 0, stdout: 'pong\n', stderr: '' }));
  assert.deepEqual(live, [{ id: 'cmux', name: 'cmux', bin: cmux }]);
  assert.deepEqual(calls[0], { file: cmux, args: ['ping'], opts: { timeoutMs: 1000 } });
  assert.deepEqual(await detectTerminals(mkCtx({ code: 1, stdout: '', stderr: 'socket closed' })), []);
  assert.deepEqual(await detectTerminals(mkCtx(new Error('timed out'))), []);
});

test('td-g: x-terminal-emulator only when no other Linux GUI terminal is found', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p2c-xte-'));
  const xte = makeBin(dir, 'x-terminal-emulator');
  const tmux = makeBin(dir, 'tmux');
  const kitty = makeBin(dir, 'kitty');
  // Alone or alongside tmux (non-GUI): x-terminal-emulator stays
  assert.deepEqual(
    findTerminals('linux', { bins: { tmux, 'x-terminal-emulator': xte } }).map((t) => t.id),
    ['tmux', 'x-terminal-emulator'],
  );
  // Alongside a Linux GUI terminal: x-terminal-emulator is dropped
  assert.deepEqual(
    findTerminals('linux', { bins: { kitty, 'x-terminal-emulator': xte } }).map((t) => t.id),
    ['kitty'],
  );
});

test('td-h: win32 finds wezterm and wt by bins and checks no app', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p2c-win32-'));
  // Even with WezTerm.app in appDirs, win32 ignores appDirs and uses bins via binUsable
  mkdirSync(join(dir, 'WezTerm.app'));
  const foundEmpty = findTerminals('win32', { appDirs: [dir], bins: {} });
  assert.deepEqual(foundEmpty, []);
  // On POSIX hosts, win32.isAbsolute('C:\\...') is true but lstatSync fails on missing path;
  // binUsable is tested with real files on POSIX via td-n, and win32.isAbsolute accepts '/abs/file' too.
  const wez = makeBin(dir, 'wezterm.exe', 0o644);
  const wt = makeBin(dir, 'wt.exe', 0o644);
  const found = findTerminals('win32', { appDirs: [dir], bins: { wezterm: wez, wt } });
  assert.deepEqual(found, [
    { id: 'wezterm', name: 'WezTerm', bin: wez },
    { id: 'wt', name: 'Windows Terminal', bin: wt },
  ]);
});

test('td-i: nothing installed gives [] and no command runs', async () => {
  const calls = [];
  const res = await detectTerminals({
    platform: 'darwin',
    config: { appDirs: [], bins: {} },
    run: async (...a) => {
      calls.push(a);
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  assert.deepEqual(res, []);
  assert.equal(calls.length, 0);
});

const PICK_ID = '20261127-120000-abcdef';
const TOKEN = '0123456789abcdef';

test('tc-a: shellCommand is exactly the two quoted paths, the pick id and the token', () => {
  const cmd = shellCommand({
    node: '/opt/homebrew/bin/node',
    launch: '/Users/me/Library/Application Support/pick-and-pass/bridge/launch.mjs',
    pickId: PICK_ID,
    token: TOKEN,
  });
  assert.equal(
    cmd,
    `'/opt/homebrew/bin/node' '/Users/me/Library/Application Support/pick-and-pass/bridge/launch.mjs' ${PICK_ID} ${TOKEN}`,
  );
});

test('tc-b: checkPaths and shellCommand refuse unsafe characters, relative paths, and bad pickId/token', () => {
  const badChars = [
    "'",
    '"',
    '$',
    '`',
    '\\',
    '\n',
    '\t',
    ';',
    '&',
    '|',
    '*',
    '?',
    '~',
    '!',
    '#',
    '(',
    ')',
    '<',
    '>',
    '{',
    '}',
    '[',
    ']',
    '%',
    '\x1b',
    '\u202e',
  ];
  for (const ch of badChars) {
    assert.throws(() => checkPaths('posix', [`/a${ch}b`]), { message: UNSAFE_PATH }, JSON.stringify(ch));
    assert.throws(
      () => shellCommand({ node: `/a${ch}b`, launch: '/ok/launch.mjs', pickId: PICK_ID, token: TOKEN }),
      { message: UNSAFE_PATH },
      `node ${JSON.stringify(ch)}`,
    );
    assert.throws(
      () => shellCommand({ node: '/ok/node', launch: `/a${ch}b`, pickId: PICK_ID, token: TOKEN }),
      { message: UNSAFE_PATH },
      `launch ${JSON.stringify(ch)}`,
    );
  }
  assert.throws(() => checkPaths('posix', ['relative/node']), { message: UNSAFE_PATH });
  assert.throws(() => shellCommand({ node: '/ok/node', launch: '/ok/launch.mjs', pickId: 'bad', token: TOKEN }), {
    message: 'launch id is invalid',
  });
  assert.throws(() => shellCommand({ node: '/ok/node', launch: '/ok/launch.mjs', pickId: PICK_ID, token: 'bad' }), {
    message: 'launch id is invalid',
  });
});

test('tc-c: the command string parses to exactly [launch, pickId, token] in real shells', () => {
  const base = mkdtempSync(join(tmpdir(), 'p2c-shell-'));
  const tricky = join(base, 'p2c q é@+,=-x');
  mkdirSync(tricky, { recursive: true });
  const fakeNode = join(tricky, 'node');
  writeFileSync(fakeNode, '#!/bin/sh\nprintf \'%s\\0\' "$@"\n');
  chmodSync(fakeNode, 0o755);
  const launch = join(tricky, 'Application Support', 'launch.mjs');
  const cmd = shellCommand({ node: fakeNode, launch, pickId: PICK_ID, token: TOKEN });

  assert.equal(existsSync('/bin/sh'), true, '/bin/sh must exist');
  const shells = [
    ['/bin/sh', ['-c', cmd]],
    ['/bin/bash', ['--norc', '--noprofile', '-c', cmd]],
    ['/bin/zsh', ['-f', '-c', cmd]],
  ];
  for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
    const fish = join(dir, 'fish');
    if (existsSync(fish)) {
      shells.push([fish, ['--no-config', '-c', cmd]]);
      break;
    }
  }
  for (const [sh, args] of shells) {
    if (!existsSync(sh)) continue;
    const out = execFileSync(sh, args, { encoding: 'utf8' });
    assert.deepEqual(out.split('\0').slice(0, -1), [launch, PICK_ID, TOKEN], sh);
  }
});

test('tc-d: commandFor gives the exact via, file and args for every row of the table, plus rex throws', () => {
  const bins = { osascript: '/usr/bin/osascript', open: '/usr/bin/open' };
  const node = '/opt/homebrew/bin/node';
  const launch = '/Users/me/Application Support/launch.mjs';
  const argv = [node, launch, PICK_ID, TOKEN];
  const cmd = shellCommand({ node, launch, pickId: PICK_ID, token: TOKEN });
  const base = { bins, node, launch, pickId: PICK_ID, token: TOKEN };

  assert.deepEqual(
    commandFor({ id: 'terminal', app: '/System/Applications/Utilities/Terminal.app' }, { ...base, platform: 'darwin' }),
    {
      via: 'run',
      file: bins.osascript,
      args: ['-l', 'JavaScript', '-e', TERMINAL_JXA, cmd],
    },
  );
  assert.deepEqual(commandFor({ id: 'iterm2', app: '/Applications/iTerm.app' }, { ...base, platform: 'darwin' }), {
    via: 'run',
    file: bins.osascript,
    args: ['-l', 'JavaScript', '-e', ITERM_JXA, cmd],
  });
  assert.deepEqual(commandFor({ id: 'ghostty', app: '/Applications/Ghostty.app' }, { ...base, platform: 'darwin' }), {
    via: 'run',
    file: bins.open,
    args: ['-na', '/Applications/Ghostty.app', '--args', '-e', ...argv],
  });
  assert.deepEqual(commandFor({ id: 'warp', app: '/Applications/Warp.app' }, { ...base, platform: 'darwin' }), {
    via: 'run',
    file: bins.open,
    args: [`warp://launch/pap-${TOKEN}`],
  });
  assert.deepEqual(commandFor({ id: 'kitty', app: '/Applications/kitty.app' }, { ...base, platform: 'darwin' }), {
    via: 'run',
    file: bins.open,
    args: ['-na', '/Applications/kitty.app', '--args', ...argv],
  });
  assert.deepEqual(commandFor({ id: 'wezterm', app: '/Applications/WezTerm.app' }, { ...base, platform: 'darwin' }), {
    via: 'run',
    file: bins.open,
    args: ['-na', '/Applications/WezTerm.app', '--args', 'start', '--', ...argv],
  });
  assert.deepEqual(
    commandFor({ id: 'alacritty', app: '/Applications/Alacritty.app' }, { ...base, platform: 'darwin' }),
    {
      via: 'run',
      file: bins.open,
      args: ['-na', '/Applications/Alacritty.app', '--args', '-e', ...argv],
    },
  );
  assert.deepEqual(commandFor({ id: 'rio', app: '/Applications/Rio.app' }, { ...base, platform: 'darwin' }), {
    via: 'run',
    file: bins.open,
    args: ['-na', '/Applications/Rio.app', '--args', '-e', ...argv],
  });
  assert.deepEqual(commandFor({ id: 'contour', app: '/Applications/Contour.app' }, { ...base, platform: 'darwin' }), {
    via: 'run',
    file: bins.open,
    args: ['-na', '/Applications/Contour.app', '--args', '--', ...argv],
  });
  assert.deepEqual(commandFor({ id: 'cmux', bin: '/usr/local/bin/cmux' }, { ...base, platform: 'darwin' }), {
    via: 'run',
    file: '/usr/local/bin/cmux',
    args: ['new-workspace', '--command', cmd],
  });
  for (const platform of ['darwin', 'linux']) {
    assert.deepEqual(commandFor({ id: 'tmux', bin: '/usr/bin/tmux' }, { ...base, platform }), {
      via: 'run',
      file: '/usr/bin/tmux',
      args: ['new-window', cmd],
    });
    assert.deepEqual(commandFor({ id: 'zellij', bin: '/usr/bin/zellij', session: 'work' }, { ...base, platform }), {
      via: 'run',
      file: '/usr/bin/zellij',
      args: ['--session', 'work', 'action', 'new-pane', '--', ...argv],
    });
  }
  assert.deepEqual(commandFor({ id: 'ghostty', bin: '/usr/bin/ghostty' }, { ...base, platform: 'linux' }), {
    via: 'detach',
    file: '/usr/bin/ghostty',
    args: ['-e', ...argv],
  });
  assert.deepEqual(commandFor({ id: 'warp', bin: '/usr/bin/warp-terminal' }, { ...base, platform: 'linux' }), {
    via: 'detach',
    file: '/usr/bin/warp-terminal',
    args: [`warp://launch/pap-${TOKEN}`],
  });
  assert.deepEqual(commandFor({ id: 'kitty', bin: '/usr/bin/kitty' }, { ...base, platform: 'linux' }), {
    via: 'detach',
    file: '/usr/bin/kitty',
    args: argv,
  });
  assert.deepEqual(commandFor({ id: 'wezterm', bin: '/usr/bin/wezterm' }, { ...base, platform: 'linux' }), {
    via: 'detach',
    file: '/usr/bin/wezterm',
    args: ['start', '--', ...argv],
  });
  assert.deepEqual(commandFor({ id: 'alacritty', bin: '/usr/bin/alacritty' }, { ...base, platform: 'linux' }), {
    via: 'detach',
    file: '/usr/bin/alacritty',
    args: ['-e', ...argv],
  });
  assert.deepEqual(commandFor({ id: 'rio', bin: '/usr/bin/rio' }, { ...base, platform: 'linux' }), {
    via: 'detach',
    file: '/usr/bin/rio',
    args: ['-e', ...argv],
  });
  assert.deepEqual(commandFor({ id: 'contour', bin: '/usr/bin/contour' }, { ...base, platform: 'linux' }), {
    via: 'detach',
    file: '/usr/bin/contour',
    args: ['--', ...argv],
  });
  assert.deepEqual(commandFor({ id: 'foot', bin: '/usr/bin/foot' }, { ...base, platform: 'linux' }), {
    via: 'detach',
    file: '/usr/bin/foot',
    args: ['--', ...argv],
  });
  assert.deepEqual(commandFor({ id: 'ptyxis', bin: '/usr/bin/ptyxis' }, { ...base, platform: 'linux' }), {
    via: 'detach',
    file: '/usr/bin/ptyxis',
    args: ['--', ...argv],
  });
  assert.deepEqual(commandFor({ id: 'kgx', bin: '/usr/bin/kgx' }, { ...base, platform: 'linux' }), {
    via: 'detach',
    file: '/usr/bin/kgx',
    args: ['--', ...argv],
  });
  assert.deepEqual(
    commandFor({ id: 'gnome-terminal', bin: '/usr/bin/gnome-terminal' }, { ...base, platform: 'linux' }),
    {
      via: 'detach',
      file: '/usr/bin/gnome-terminal',
      args: ['--', ...argv],
    },
  );
  assert.deepEqual(commandFor({ id: 'konsole', bin: '/usr/bin/konsole' }, { ...base, platform: 'linux' }), {
    via: 'detach',
    file: '/usr/bin/konsole',
    args: ['-e', ...argv],
  });
  assert.deepEqual(
    commandFor({ id: 'xfce4-terminal', bin: '/usr/bin/xfce4-terminal' }, { ...base, platform: 'linux' }),
    {
      via: 'detach',
      file: '/usr/bin/xfce4-terminal',
      args: ['-x', ...argv],
    },
  );
  assert.deepEqual(commandFor({ id: 'terminator', bin: '/usr/bin/terminator' }, { ...base, platform: 'linux' }), {
    via: 'detach',
    file: '/usr/bin/terminator',
    args: ['-x', ...argv],
  });
  assert.deepEqual(commandFor({ id: 'tilix', bin: '/usr/bin/tilix' }, { ...base, platform: 'linux' }), {
    via: 'detach',
    file: '/usr/bin/tilix',
    args: ['-e', cmd],
  });
  const noSpace = { ...base, node: '/usr/bin/node', launch: '/opt/p2c/launch.mjs', platform: 'linux' };
  assert.deepEqual(commandFor({ id: 'x-terminal-emulator', bin: '/usr/bin/x-terminal-emulator' }, noSpace), {
    via: 'detach',
    file: '/usr/bin/x-terminal-emulator',
    args: ['-e', '/usr/bin/node', '/opt/p2c/launch.mjs', PICK_ID, TOKEN],
  });
  const winBase = {
    bins,
    platform: 'win32',
    node: 'C:\\Program Files\\nodejs\\node.exe',
    launch: 'C:\\Users\\me\\AppData\\Local\\pick-and-pass\\bridge\\launch.mjs',
    pickId: PICK_ID,
    token: TOKEN,
  };
  assert.deepEqual(commandFor({ id: 'wezterm', bin: 'C:\\WezTerm\\wezterm.exe' }, winBase), {
    via: 'detach',
    file: 'C:\\WezTerm\\wezterm.exe',
    args: ['start', '--', winBase.node, winBase.launch, PICK_ID, TOKEN],
  });
  assert.deepEqual(commandFor({ id: 'alacritty', bin: 'C:\\Alacritty\\alacritty.exe' }, winBase), {
    via: 'detach',
    file: 'C:\\Alacritty\\alacritty.exe',
    args: ['-e', winBase.node, winBase.launch, PICK_ID, TOKEN],
  });
  assert.deepEqual(commandFor({ id: 'rio', bin: 'C:\\Rio\\rio.exe' }, winBase), {
    via: 'detach',
    file: 'C:\\Rio\\rio.exe',
    args: ['-e', winBase.node, winBase.launch, PICK_ID, TOKEN],
  });
  assert.deepEqual(commandFor({ id: 'contour', bin: 'C:\\Contour\\contour.exe' }, winBase), {
    via: 'detach',
    file: 'C:\\Contour\\contour.exe',
    args: ['--', winBase.node, winBase.launch, PICK_ID, TOKEN],
  });
  assert.deepEqual(commandFor({ id: 'wt', bin: 'C:\\WindowsApps\\wt.exe' }, winBase), {
    via: 'detach',
    file: 'C:\\WindowsApps\\wt.exe',
    args: ['-w', 'new', 'new-tab', winBase.node, winBase.launch, PICK_ID, TOKEN],
  });
  assert.throws(() => commandFor({ id: 'rex' }, { ...base, platform: 'darwin' }), {
    message: 'Rex starts through rex.newSession',
  });
});

test('tc-e: x-terminal-emulator refuses a path with a space with SPACE_PATH; gnome-terminal accepts it', () => {
  const opts = {
    platform: 'linux',
    bins: {},
    node: '/usr/bin/node',
    launch: '/home/me/my bridge/launch.mjs',
    pickId: PICK_ID,
    token: TOKEN,
  };
  assert.throws(() => commandFor({ id: 'x-terminal-emulator', bin: '/usr/bin/x-terminal-emulator' }, opts), {
    message: SPACE_PATH,
  });
  assert.equal(commandFor({ id: 'gnome-terminal', bin: '/usr/bin/gnome-terminal' }, opts).via, 'detach');
});

test('tc-f: win32 accepts C:\\Program Files (x86)\\nodejs\\node.exe and refuses ; % & "', () => {
  checkPaths('win32', ['C:\\Program Files (x86)\\nodejs\\node.exe', 'D:\\bridge\\launch.mjs']);
  for (const ch of [';', '%', '&', '"']) {
    assert.throws(() => checkPaths('win32', [`C:\\dir${ch}x\\node.exe`]), { message: UNSAFE_PATH }, ch);
  }
});

// Extract the 16-hex launch token from argv, warp://launch/pap-<token>, or a single command string.
const tokenFromArgs = (args) => {
  const last = args.at(-1) ?? '';
  const warp = /^warp:\/\/launch\/pap-([0-9a-f]{16})$/.exec(last);
  if (warp) return warp[1];
  return last.trim().split(/\s+/).at(-1);
};

function startSetup({ platform = 'darwin', apps = ['iTerm.app', 'Terminal.app'], cliNames = [], claude = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'p2c-ts-')));
  const dir = join(root, 'pick');
  const cwd = join(root, 'proj');
  const appDir = join(root, 'apps');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  mkdirSync(cwd, { recursive: true });
  mkdirSync(appDir, { recursive: true });
  for (const a of apps) mkdirSync(join(appDir, a));
  const bins = { osascript: '/usr/bin/osascript', open: '/usr/bin/open' };
  if (claude) bins.claude = makeBin(root, 'claude');
  for (const n of cliNames) bins[n] = makeBin(root, n);
  const calls = [];
  const warpDir = join(root, 'warp-launch');
  const ctx = {
    platform,
    warpDir,
    config: { appDirs: [appDir], bins, launchWaitMs: 300 },
    now: () => new Date(10000),
    sleep: async () => {},
    run: async (file, args, opts) => {
      calls.push({ via: 'run', file, args, opts });
      if (args[0] === 'list-sessions' || args[0] === 'ping') return { code: 0, stdout: '$1\n', stderr: '' };
      return { code: 0, stdout: 'ok', stderr: '' };
    },
    spawnDetached: async (file, args) => {
      calls.push({ via: 'detach', file, args });
    },
  };
  return { root, dir, cwd, appDir, bins, calls, ctx };
}

test('ts-a: iTerm2 on darwin: the file is written 0600 before osascript runs, taken, and the detail is "Started Claude in proj (iTerm2)"', async () => {
  const s = startSetup();
  let seenMode;
  let taken;
  s.ctx.run = async (file, args, opts) => {
    s.calls.push({ via: 'run', file, args, opts });
    const tok = tokenFromArgs(args);
    seenMode = lstatSync(join(s.dir, `launch-${tok}.json`)).mode & 0o777;
    taken = takeLaunch(s.dir, tok, 10000);
    return { code: 0, stdout: 'ok', stderr: '' };
  };
  const r = await start(
    s.ctx,
    { kind: 'new-session', terminal: 'iterm2', cwd: s.cwd },
    { text: 'hello', dir: s.dir, pickId: PICK_ID },
  );
  assert.deepEqual(r, { detail: 'Started Claude in proj (iTerm2)' });
  assert.equal(seenMode, 0o600);
  assert.equal(taken.text, 'hello');
  assert.equal(taken.cwd, s.cwd);
  assert.deepEqual(readdirSync(s.dir), []);
});

test('ts-b: nobody takes it: after launchWaitMs the file is gone and the exact timeout text is thrown', async () => {
  const s = startSetup({ apps: ['Terminal.app'] });
  s.ctx.config.launchWaitMs = 200;
  await assert.rejects(
    start(
      s.ctx,
      { kind: 'new-session', terminal: 'terminal', cwd: s.cwd },
      { text: 'hi', dir: s.dir, pickId: PICK_ID },
    ),
    {
      message:
        'Terminal did not start Claude within 1 s, so the launch was cancelled. Check Terminal, then send again.',
    },
  );
  assert.deepEqual(readdirSync(s.dir), []);
});

test('ts-c: osascript exit 1 with -1743 gives the automation text; other stderr gives "Could not open Terminal: …"; no file is left', async () => {
  const s = startSetup({ apps: ['Terminal.app'] });
  s.ctx.run = async () => ({ code: 1, stdout: '', stderr: 'execution error: Not authorized (-1743)\n' });
  await assert.rejects(
    start(
      s.ctx,
      { kind: 'new-session', terminal: 'terminal', cwd: s.cwd },
      { text: 'hi', dir: s.dir, pickId: PICK_ID },
    ),
    {
      message:
        'macOS did not allow your browser to control Terminal. Allow it in System Settings > Privacy & Security > Automation, then send again.',
    },
  );
  assert.deepEqual(readdirSync(s.dir), []);

  s.ctx.run = async () => ({ code: 1, stdout: '', stderr: 'something broke\n' });
  await assert.rejects(
    start(
      s.ctx,
      { kind: 'new-session', terminal: 'terminal', cwd: s.cwd },
      { text: 'hi', dir: s.dir, pickId: PICK_ID },
    ),
    { message: 'Could not open Terminal: something broke' },
  );
  assert.deepEqual(readdirSync(s.dir), []);
});

test('ts-d: a non-zero exit after the file was taken still reports Started', async () => {
  const s = startSetup({ apps: ['Terminal.app'] });
  s.ctx.run = async (_file, args) => {
    takeLaunch(s.dir, tokenFromArgs(args), 10000);
    return { code: 1, stdout: '', stderr: 'late error' };
  };
  const r = await start(
    s.ctx,
    { kind: 'new-session', terminal: 'terminal', cwd: s.cwd },
    { text: 'hi', dir: s.dir, pickId: PICK_ID },
  );
  assert.deepEqual(r, { detail: 'Started Claude in proj (Terminal)' });
});

test('ts-e: a spawnDetached ENOENT rejects with "could not run" and leaves no file', async () => {
  const s = startSetup({ platform: 'linux', apps: [], cliNames: ['kitty'] });
  s.ctx.spawnDetached = async (file) => {
    throw Object.assign(new Error(`${file} could not run: ENOENT`), { code: 'ENOENT' });
  };
  await assert.rejects(
    start(s.ctx, { kind: 'new-session', terminal: 'kitty', cwd: s.cwd }, { text: 'hi', dir: s.dir, pickId: PICK_ID }),
    /could not run/,
  );
  assert.deepEqual(readdirSync(s.dir), []);
});

test('ts-f: for every row of the table, hostile cwd and prompt never appear in any recorded file or arg; launch file has stripped text', async () => {
  const rows = [
    ['darwin', 'terminal', { apps: ['Terminal.app'] }],
    ['darwin', 'iterm2', { apps: ['iTerm.app'] }],
    ['darwin', 'ghostty', { apps: ['Ghostty.app'] }],
    ['darwin', 'warp', { apps: ['Warp.app'] }],
    ['darwin', 'kitty', { apps: ['kitty.app'] }],
    ['darwin', 'wezterm', { apps: ['WezTerm.app'] }],
    ['darwin', 'alacritty', { apps: ['Alacritty.app'] }],
    ['darwin', 'rio', { apps: ['Rio.app'] }],
    ['darwin', 'contour', { apps: ['Contour.app'] }],
    ['darwin', 'cmux', { apps: [], cliNames: ['cmux'] }],
    ['darwin', 'tmux', { apps: [], cliNames: ['tmux'] }],
    ['darwin', 'zellij', { apps: [], cliNames: ['zellij'] }],
    ['linux', 'tmux', { apps: [], cliNames: ['tmux'] }],
    ['linux', 'zellij', { apps: [], cliNames: ['zellij'] }],
    ['linux', 'ghostty', { apps: [], cliNames: ['ghostty'] }],
    ['linux', 'warp', { apps: [], cliNames: ['warp'] }],
    ['linux', 'kitty', { apps: [], cliNames: ['kitty'] }],
    ['linux', 'wezterm', { apps: [], cliNames: ['wezterm'] }],
    ['linux', 'alacritty', { apps: [], cliNames: ['alacritty'] }],
    ['linux', 'rio', { apps: [], cliNames: ['rio'] }],
    ['linux', 'contour', { apps: [], cliNames: ['contour'] }],
    ['linux', 'foot', { apps: [], cliNames: ['foot'] }],
    ['linux', 'ptyxis', { apps: [], cliNames: ['ptyxis'] }],
    ['linux', 'kgx', { apps: [], cliNames: ['kgx'] }],
    ['linux', 'gnome-terminal', { apps: [], cliNames: ['gnome-terminal'] }],
    ['linux', 'konsole', { apps: [], cliNames: ['konsole'] }],
    ['linux', 'xfce4-terminal', { apps: [], cliNames: ['xfce4-terminal'] }],
    ['linux', 'terminator', { apps: [], cliNames: ['terminator'] }],
    ['linux', 'tilix', { apps: [], cliNames: ['tilix'] }],
    ['linux', 'x-terminal-emulator', { apps: [], cliNames: ['x-terminal-emulator'] }],
    ['win32', 'wezterm', { apps: [], cliNames: ['wezterm'] }],
    ['win32', 'alacritty', { apps: [], cliNames: ['alacritty'] }],
    ['win32', 'rio', { apps: [], cliNames: ['rio'] }],
    ['win32', 'contour', { apps: [], cliNames: ['contour'] }],
    ['win32', 'wt', { apps: [], cliNames: ['wt'] }],
  ];
  for (const [platform, id, opts] of rows) {
    const s = startSetup({ platform, ...opts });
    if (platform === 'win32') {
      s.ctx.node = 'C:\\Program Files\\nodejs\\node.exe';
      s.ctx.launch = 'C:\\bridge\\launch.mjs';
    } else if (id === 'x-terminal-emulator') {
      s.ctx.node = '/usr/bin/node';
      s.ctx.launch = '/opt/p2c/launch.mjs';
    }
    const evilFolder = join(s.root, "a' $(touch PWNED) `b`\nc");
    mkdirSync(evilFolder);
    const evilPrompt = 'hello \x1b[201~ $(id) world';
    let taken;
    s.ctx.run = async (file, args) => {
      if (args[0] === 'list-sessions' || args[0] === 'ping') return { code: 0, stdout: '$1\n', stderr: '' };
      s.calls.push({ file, args });
      taken = takeLaunch(s.dir, tokenFromArgs(args), 10000);
      return { code: 0, stdout: 'ok', stderr: '' };
    };
    s.ctx.spawnDetached = async (file, args) => {
      s.calls.push({ file, args });
      taken = takeLaunch(s.dir, tokenFromArgs(args), 10000);
    };
    await start(
      s.ctx,
      { kind: 'new-session', terminal: id, cwd: evilFolder },
      { text: evilPrompt, dir: s.dir, pickId: PICK_ID },
    );
    assert.equal(s.calls.length, 1, `${platform}/${id}`);
    const flat = [s.calls[0].file, ...s.calls[0].args].join(' ');
    for (const bad of ['PWNED', '$(id)', 'hello', '\x1b']) {
      assert.ok(!flat.includes(bad), `${platform}/${id} leaked ${bad} in ${flat}`);
    }
    assert.equal(taken.text, 'hello [201~ $(id) world');
    assert.ok(!taken.text.includes('\x1b'));
    assert.equal(taken.cwd, evilFolder);
  }
});

test('ts-g: undetected terminal, unusable claude, and missing folder give exact texts and write nothing', async () => {
  const s = startSetup({ apps: [] });
  await assert.rejects(
    start(s.ctx, { kind: 'new-session', terminal: 'iterm2', cwd: s.cwd }, { text: 'hi', dir: s.dir, pickId: PICK_ID }),
    { message: 'iTerm2 is not available on this computer.' },
  );
  assert.equal(s.calls.length, 0);
  assert.deepEqual(readdirSync(s.dir), []);

  const s2 = startSetup({ apps: ['Terminal.app'], claude: false });
  await assert.rejects(
    start(
      s2.ctx,
      { kind: 'new-session', terminal: 'terminal', cwd: s2.cwd },
      { text: 'hi', dir: s2.dir, pickId: PICK_ID },
    ),
    { message: 'claude not found' },
  );
  assert.deepEqual(readdirSync(s2.dir), []);

  const s3 = startSetup({ apps: ['Terminal.app'] });
  const missing = join(s3.root, 'nope');
  await assert.rejects(
    start(
      s3.ctx,
      { kind: 'new-session', terminal: 'terminal', cwd: missing },
      { text: 'hi', dir: s3.dir, pickId: PICK_ID },
    ),
    { message: `Folder not found: ${missing}` },
  );
  assert.deepEqual(readdirSync(s3.dir), []);
});

test('ts-h: model and effort reach the launch file; an unknown model is refused before anything runs', async () => {
  const s = startSetup({ apps: ['Terminal.app'] });
  let taken;
  s.ctx.run = async (_file, args) => {
    s.calls.push(args);
    taken = takeLaunch(s.dir, tokenFromArgs(args), 10000);
    return { code: 0, stdout: 'ok', stderr: '' };
  };
  await start(
    s.ctx,
    { kind: 'new-session', terminal: 'terminal', cwd: s.cwd, model: 'sonnet', effort: 'high' },
    { text: 'hi', dir: s.dir, pickId: PICK_ID },
  );
  assert.equal(taken.model, 'sonnet');
  assert.equal(taken.effort, 'high');

  s.calls.length = 0;
  await assert.rejects(
    start(
      s.ctx,
      { kind: 'new-session', terminal: 'terminal', cwd: s.cwd, model: 'evil' },
      { text: 'hi', dir: s.dir, pickId: PICK_ID },
    ),
    /target\.model is not supported/,
  );
  assert.equal(s.calls.length, 0);
  assert.deepEqual(readdirSync(s.dir), []);
});

test('ts-warp: Warp writes 0600 YAML with only shellCommand, cleans it up in finally, finds warp-terminal, and refuses symlinked dir', async () => {
  assert.equal(warpLaunchDir('darwin', {}, '/Users/u'), '/Users/u/.warp/launch_configurations');
  assert.equal(warpLaunchDir('linux', {}, '/home/u'), '/home/u/.local/share/warp-terminal/launch_configurations');
  assert.equal(
    warpLaunchDir('linux', { XDG_DATA_HOME: '/data' }, '/home/u'),
    '/data/warp-terminal/launch_configurations',
  );
  assert.equal(warpLaunchDir('win32', {}, 'C:\\Users\\u'), null);

  const yaml = warpYaml({ node: '/usr/bin/node', launch: '/opt/pap/launch.mjs', pickId: PICK_ID, token: TOKEN });
  assert.match(yaml, new RegExp(`^---\\nname: pap-${TOKEN}\\n`));
  assert.ok(yaml.includes(`- exec: "'/usr/bin/node' '/opt/pap/launch.mjs' ${PICK_ID} ${TOKEN}"`));

  // Linux findTerminals resolves Warp when config.bins has 'warp-terminal' (from install's whichAll)
  const s = startSetup({ platform: 'linux', apps: [], cliNames: ['warp-terminal'] });
  assert.deepEqual(
    findTerminals('linux', { bins: { 'warp-terminal': s.bins['warp-terminal'] } }).map((t) => t.id),
    ['warp'],
  );

  // start() writes 0600 pap-<token>.yaml, launches warp-terminal with warp://launch/pap-<token>, then removes the YAML
  let seenYaml;
  let seenMode;
  s.ctx.spawnDetached = async (file, args) => {
    const tok = tokenFromArgs(args);
    const yamlPath = join(s.ctx.warpDir, `pap-${tok}.yaml`);
    seenYaml = readFileSync(yamlPath, 'utf8');
    seenMode = lstatSync(yamlPath).mode & 0o777;
    s.calls.push({ file, args });
    takeLaunch(s.dir, tok, 10000);
  };
  const r = await start(
    s.ctx,
    { kind: 'new-session', terminal: 'warp', cwd: s.cwd },
    { text: 'secret prompt', dir: s.dir, pickId: PICK_ID },
  );
  assert.equal(r.detail, 'Started Claude in proj (Warp)');
  assert.equal(seenMode, 0o600);
  assert.ok(!seenYaml.includes('secret prompt'));
  assert.ok(!seenYaml.includes(s.cwd));
  assert.deepEqual(readdirSync(s.ctx.warpDir), []);
  assert.deepEqual(readdirSync(s.dir), []);

  // Refuses a symlinked launch_configurations directory
  const linkDir = join(s.root, 'warp-link');
  symlinkSync(s.ctx.warpDir, linkDir);
  s.ctx.warpDir = linkDir;
  await assert.rejects(
    start(s.ctx, { kind: 'new-session', terminal: 'warp', cwd: s.cwd }, { text: 'hi', dir: s.dir, pickId: PICK_ID }),
    /launch_configurations is a symlink/,
  );
  assert.deepEqual(readdirSync(s.dir), []);
});
