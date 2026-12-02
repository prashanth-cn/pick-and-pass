import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BROWSERS } from '../../bridge/browsers.mjs';
import {
  claudeScriptWarning,
  hostCmd,
  installHost,
  registerWin,
  unregisterWin,
  winRegArgs,
  winRegDeleteArgs,
  winRegExe,
  winRegKeys,
} from '../../bridge/install.mjs';
import { listTargets, sendTo } from '../../bridge/targets/index.mjs';

const KEY = 'NativeMessagingHosts\\com.pick_and_pass.bridge';
const MANIFEST = 'C:\\Users\\me\\AppData\\Local\\pick-and-pass\\com.pick_and_pass.bridge.json';
const WIN = [
  ['chrome', `HKCU\\Software\\Google\\Chrome\\${KEY}`],
  ['chromium', `HKCU\\Software\\Chromium\\${KEY}`],
  ['edge', `HKCU\\Software\\Microsoft\\Edge\\${KEY}`],
  ['brave', `HKCU\\Software\\BraveSoftware\\Brave-Browser\\${KEY}`],
];

test('win-a: hostCmd text, and a path with a cmd metacharacter is refused', () => {
  assert.equal(
    hostCmd('C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\me\\AppData\\Local\\pick-and-pass\\bridge'),
    '@echo off\r\n"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\me\\AppData\\Local\\pick-and-pass\\bridge\\host.mjs" %*\r\n',
  );
  for (const c of ['"', '%', '^', '&', '|', '<', '>', '\r', '\n', '!']) {
    assert.throws(() => hostCmd(`C:\\a${c}b\\node.exe`, 'C:\\b'), /cannot go into host\.cmd/, c);
    assert.throws(() => hostCmd('C:\\node.exe', `C:\\a${c}b`), /cannot go into host\.cmd/, c);
  }
  {
    const msg = (() => {
      try {
        hostCmd('C:\\a!b\\node.exe', 'C:\\b');
      } catch (e) {
        return e.message;
      }
    })();
    assert.match(msg, /any of " % \^ & \| < > ! or a line break cannot go into host\.cmd$/);
  }
});

test('win-b: reg add argv per browser, exactly, through an injected run', async () => {
  const calls = [];
  const runCmd = async (file, args) => {
    calls.push([file, args]);
    return { code: 0, stdout: '', stderr: '' };
  };
  await registerWin({ manifestFile: MANIFEST, env: { SystemRoot: 'D:\\Win' }, runCmd });
  assert.deepEqual(
    calls,
    WIN.map(([, key]) => ['D:\\Win\\System32\\reg.exe', ['add', key, '/ve', '/t', 'REG_SZ', '/d', MANIFEST, '/f']]),
  );
  assert.equal(winRegExe({}), 'C:\\Windows\\System32\\reg.exe');
  for (const SystemRoot of ['rel', '\\\\evil\\share']) {
    assert.equal(winRegExe({ SystemRoot }), 'C:\\Windows\\System32\\reg.exe', SystemRoot);
  }
  assert.equal(winRegExe({ SystemRoot: 'D:\\Win' }), 'D:\\Win\\System32\\reg.exe');
  assert.deepEqual(winRegArgs('K', 'M'), ['add', 'K', '/ve', '/t', 'REG_SZ', '/d', 'M', '/f']);
  // only the browsers with a win key; --browser narrows; one without a key is an error
  assert.deepEqual(
    winRegKeys().map((k) => k.id),
    BROWSERS.filter((b) => b.win).map((b) => b.id),
  );
  assert.deepEqual(
    winRegKeys(['edge']).map((k) => k.key),
    [WIN[2][1]],
  );
  assert.throws(() => winRegKeys(['arc']), /not supported/);
  const bad = async () => ({ code: 1, stdout: '', stderr: 'denied' });
  await assert.rejects(
    registerWin({ manifestFile: MANIFEST, runCmd: bad }),
    /could not register Google Chrome: denied/,
  );
});

test('win-c: uninstall deletes exactly the keys install wrote and ignores failures', async () => {
  const adds = [];
  const dels = [];
  await registerWin({
    manifestFile: MANIFEST,
    runCmd: async (_f, a) => {
      adds.push(a[1]);
      return { code: 0 };
    },
  });
  await unregisterWin({
    env: {},
    runCmd: async (file, args) => {
      dels.push([file, args]);
      if (dels.length === 2) throw new Error('boom');
      return { code: 1, stdout: '', stderr: '' };
    },
  });
  assert.deepEqual(
    dels,
    adds.map((k) => ['C:\\Windows\\System32\\reg.exe', ['delete', k, '/f']]),
  );
  assert.deepEqual(winRegDeleteArgs('K'), ['delete', 'K', '/f']);
});

test('win-d: a .cmd or .bat claude is refused with the exact warning', () => {
  const w = (p) =>
    `Warning: claude at ${p} is a script; pick-and-pass needs the native claude.exe because it never runs commands through a shell.`;
  assert.equal(claudeScriptWarning('C:\\n\\claude.cmd'), w('C:\\n\\claude.cmd'));
  assert.equal(claudeScriptWarning('C:\\n\\CLAUDE.BAT'), w('C:\\n\\CLAUDE.BAT'));
  assert.equal(claudeScriptWarning('C:\\Users\\me\\.local\\bin\\claude.exe'), null);
  assert.equal(claudeScriptWarning(null), null);
});

test('win-e: installHost on win32 writes host.cmd and the manifest in the app folder, no folders for browsers', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'p2c win-')));
  const base = join(root, 'pick-and-pass');
  const src = fileURLToPath(new URL('../../bridge', import.meta.url));
  const config = { extensionId: 'a'.repeat(32), version: '1.0.0', home: join(root, 'h'), retentionDays: 7, bins: {} };
  const r = installHost({ src, base, node: '/n/node', config, platform: 'win32' });
  assert.equal(r.hostSh, join(base, 'bridge', 'host.cmd'));
  assert.equal(readFileSync(r.hostSh, 'utf8'), hostCmd('/n/node', join(base, 'bridge')));
  assert.equal(r.manifestFile, join(base, 'com.pick_and_pass.bridge.json'));
  assert.equal(JSON.parse(readFileSync(r.manifestFile, 'utf8')).path, r.hostSh);
  assert.equal(existsSync(join(base, 'bridge', 'host.sh')), false);
});

test('win-f: on win32 only the mod targets exist; no rex, osascript or open runs', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'p2c win-')));
  mkdirSync(join(home, 'mod', 'sessions'), { recursive: true });
  const calls = [];
  const ctx = {
    platform: 'win32',
    config: { home, desktopApp: '/Applications/Claude.app', bins: {} },
    run: async (...a) => {
      calls.push(a);
      return { code: 0, stdout: '{}', stderr: '' };
    },
    now: () => new Date(),
  };
  assert.deepEqual(await listTargets(ctx), {
    mods: [],
    panes: [],
    sessions: [],
    desktop: false,
    terminals: [],
    agents: [],
  });
  for (const kind of ['rex-pane', 'new-session', 'desktop']) {
    await assert.rejects(sendTo(ctx, { kind }, { text: 'x', dir: home }), /not available on Windows/, kind);
  }
  assert.deepEqual(calls, []);
});
