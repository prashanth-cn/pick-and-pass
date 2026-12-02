import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_APP_DIRS, loadConfig } from '../../bridge/config.mjs';

const SRC = fileURLToPath(new URL('../../bridge/', import.meta.url));
const ID = 'abcdefghijklmnopabcdefghijklmnop';

function bridgeCopy() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'p2c inst-')));
  const dir = join(root, 'Application Support', 'bridge');
  mkdirSync(dir, { recursive: true });
  for (const f of [
    'agent-list.mjs',
    'claude-bin.mjs',
    'config.mjs',
    'extension-id.mjs',
    'platform.mjs',
    'terminal-list.mjs',
  ])
    copyFileSync(join(SRC, f), join(dir, f));
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({ extensionId: ID, version: '9.9.9', bins: { claude: '/x/claude' } }),
  );
  return dir;
}

test('config loads from a bridge copy whose path has a space', async () => {
  const dir = bridgeCopy();
  const m = await import(pathToFileURL(join(dir, 'config.mjs')).href);
  assert.equal(m.loadConfig({}).extensionId, ID);
  assert.equal(m.VERSION, '9.9.9');
  assert.equal(m.loadConfig({}).bins.claude, '/x/claude');
});

test('loadConfig reads config.json from the dir it is given', () => {
  assert.equal(loadConfig({}, bridgeCopy()).bins.claude, '/x/claude');
});

test('desktopApp defaults to /Applications/Claude.app and PAP_DESKTOP_APP overrides it', () => {
  assert.equal(loadConfig({}).desktopApp, '/Applications/Claude.app');
  assert.equal(loadConfig({ PAP_DESKTOP_APP: '/x/C.app' }).desktopApp, '/x/C.app');
});

test('v21-c: an empty home in config.json or PAP_HOME falls through to the cache folder', async () => {
  const dir = bridgeCopy();
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ extensionId: ID, home: '' }));
  const m = await import(`${pathToFileURL(join(dir, 'config.mjs')).href}?empty`);
  const home = m.loadConfig({ PAP_HOME: '' }).home;
  assert.ok(home.length > 1 && home.endsWith('pick-and-pass'), home);
  assert.equal(m.loadConfig({ PAP_HOME: '/h' }).home, '/h');
});

test('ids-e: extensionIds is the pinned ID plus valid store IDs from config.json; an empty list adds nothing', () => {
  const dir = bridgeCopy();
  const STORE = 'ponmlkjihgfedcbaponmlkjihgfedcba';
  const write = (storeIds) => writeFileSync(join(dir, 'config.json'), JSON.stringify({ extensionId: ID, storeIds }));
  write([STORE, STORE, 'bad', `${STORE}\n`]);
  assert.deepEqual(loadConfig({}, dir).extensionIds, [ID, STORE]);
  write([]);
  assert.deepEqual(loadConfig({}, dir).extensionIds, [ID]);
  write('oops');
  assert.deepEqual(loadConfig({}, dir).extensionIds, [ID]);
});

test('td-m: terminal bins from PAP_<ID>_BIN, else config.json bins, else undefined; PAP_APP_DIRS empty gives []; defaults to DEFAULT_APP_DIRS', () => {
  const dir = bridgeCopy();
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({ extensionId: ID, bins: { tmux: '/file/tmux', kitty: '/file/kitty' } }),
  );
  const c1 = loadConfig({ PAP_TMUX_BIN: '/env/tmux', PAP_APP_DIRS: '' }, dir);
  assert.equal(c1.bins.tmux, '/env/tmux');
  assert.equal(c1.bins.kitty, '/file/kitty');
  assert.equal(c1.bins.ghostty, undefined);
  assert.deepEqual(c1.appDirs, []);
  const c2 = loadConfig({}, dir);
  assert.deepEqual(c2.appDirs, DEFAULT_APP_DIRS);
});
