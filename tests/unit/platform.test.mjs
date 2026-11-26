import assert from 'node:assert/strict';
import { test } from 'node:test';
import { platformPaths } from '../../bridge/platform.mjs';

test("plat-a: darwin paths equal today's constants", () => {
  assert.deepEqual(platformPaths({ platform: 'darwin', env: {}, home: '/Users/me' }), {
    appDir: '/Users/me/Library/Application Support/pick-to-claude',
    cacheDir: '/Users/me/Library/Caches/pick-to-claude',
    hostFile: 'host.sh',
    sep: '/',
  });
});

test('plat-b: linux with and without XDG', () => {
  assert.deepEqual(platformPaths({ platform: 'linux', env: {}, home: '/home/me' }), {
    appDir: '/home/me/.local/share/pick-to-claude',
    cacheDir: '/home/me/.cache/pick-to-claude',
    hostFile: 'host.sh',
    sep: '/',
  });
  const x = platformPaths({ platform: 'linux', env: { XDG_DATA_HOME: '/d', XDG_CACHE_HOME: '/c' }, home: '/home/me' });
  assert.equal(x.appDir, '/d/pick-to-claude');
  assert.equal(x.cacheDir, '/c/pick-to-claude');
});

test('plat-c: win32', () => {
  const env = { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };
  assert.deepEqual(platformPaths({ platform: 'win32', env, home: 'C:\\Users\\me' }), {
    appDir: 'C:\\Users\\me\\AppData\\Local\\pick-to-claude',
    cacheDir: 'C:\\Users\\me\\AppData\\Local\\pick-to-claude-cache',
    hostFile: 'host.cmd',
    sep: '\\',
  });
  assert.throws(() => platformPaths({ platform: 'win32', env: {}, home: 'C:\\Users\\me' }), /LOCALAPPDATA is not set/);
});
