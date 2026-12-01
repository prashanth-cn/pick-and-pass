import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { detectTerminals, findTerminals, terminalList } from '../../bridge/targets/terminals.mjs';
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
    { id: 'iterm2', name: 'iTerm2', os: ['darwin'], app: 'iTerm.app' },
    { id: 'ghostty', name: 'Ghostty', os: ['darwin', 'linux'], app: 'Ghostty.app', bin: 'ghostty' },
    { id: 'kitty', name: 'kitty', os: ['darwin', 'linux'], app: 'kitty.app', bin: 'kitty' },
    { id: 'wezterm', name: 'WezTerm', os: ['darwin', 'linux', 'win32'], app: 'WezTerm.app', bin: 'wezterm' },
    { id: 'tmux', name: 'tmux', os: ['darwin', 'linux'], bin: 'tmux' },
    { id: 'gnome-terminal', name: 'GNOME Terminal', os: ['linux'], bin: 'gnome-terminal' },
    { id: 'konsole', name: 'Konsole', os: ['linux'], bin: 'konsole' },
    { id: 'terminal', name: 'Terminal', os: ['darwin'], app: 'Terminal.app' },
    { id: 'x-terminal-emulator', name: 'x-terminal-emulator', os: ['linux'], bin: 'x-terminal-emulator' },
    { id: 'wt', name: 'Windows Terminal', os: ['win32'], bin: 'wt' },
  ]);
  assert.deepEqual(
    TERMINAL_IDS,
    TERMINALS.map((t) => t.id),
  );
});

test('td-b: terminalBins is [tmux] on darwin; linux CLIs on linux; wezterm, wt on win32', () => {
  assert.deepEqual(terminalBins('darwin'), ['tmux']);
  assert.deepEqual(terminalBins('linux'), [
    'ghostty',
    'kitty',
    'wezterm',
    'tmux',
    'gnome-terminal',
    'konsole',
    'x-terminal-emulator',
  ]);
  assert.deepEqual(terminalBins('win32'), ['wezterm', 'wt']);
});

test("td-c: binEnv('gnome-terminal') is P2C_GNOME_TERMINAL_BIN", () => {
  assert.equal(binEnv('gnome-terminal'), 'P2C_GNOME_TERMINAL_BIN');
  assert.equal(binEnv('tmux'), 'P2C_TMUX_BIN');
  assert.equal(binEnv('x-terminal-emulator'), 'P2C_X_TERMINAL_EMULATOR_BIN');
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
