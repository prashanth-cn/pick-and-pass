import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hostDirs } from '../../bridge/browsers.mjs';
import { loadConfig } from '../../bridge/config.mjs';
import { nmhDir, readRule, uninstallSummary } from '../../bridge/install.mjs';
import { platformPaths } from '../../bridge/platform.mjs';
import { modRoot } from '../../mod/hooks/register.mjs';

test('co-a: a relative or empty XDG or LOCALAPPDATA value counts as unset', () => {
  const env = { XDG_DATA_HOME: 'rel/d', XDG_CACHE_HOME: '', XDG_CONFIG_HOME: 'rel/c' };
  const x = platformPaths({ platform: 'linux', env, home: '/home/me' });
  assert.equal(x.appDir, '/home/me/.local/share/pick-to-claude');
  assert.equal(x.cacheDir, '/home/me/.cache/pick-to-claude');
  assert.equal(
    hostDirs({ platform: 'linux', env, home: '/home/me', exists: () => false })[0].dir,
    '/home/me/.config/google-chrome/NativeMessagingHosts',
  );
  assert.throws(() => platformPaths({ platform: 'win32', env: { LOCALAPPDATA: 'rel' }, home: 'C:\\h' }), /not set/);
});

test('co-b: modRoot ignores a relative XDG_CACHE_HOME and a relative LOCALAPPDATA', async () => {
  const mk = (env) => ({ env: { get: async (n) => env[n] }, fs: { exists: async () => false } });
  assert.equal(await modRoot(mk({ XDG_CACHE_HOME: 'rel' }), '/h'), '/h/.cache/pick-to-claude/mod');
  assert.equal(await modRoot(mk({ LOCALAPPDATA: 'rel' }), '/h'), '/h/.cache/pick-to-claude/mod');
  assert.equal(await modRoot(mk({ LOCALAPPDATA: 'rel' }), undefined), '');
});

test('co-c: readRule shortens only at a folder boundary', () => {
  assert.equal(readRule('/home/meow/x', '/home/me'), 'Read(/home/meow/x/**)');
  assert.equal(readRule('/home/me/x', '/home/me'), 'Read(~/x/**)');
});

test('co-d: an empty P2C_HOME is unset in the bridge and the mod', async () => {
  const cfg = loadConfig({ P2C_HOME: '' });
  assert.notEqual(cfg.home, '');
  const mod = { env: { get: async (n) => (n === 'P2C_HOME' ? '' : undefined) }, fs: { exists: async () => false } };
  assert.equal(await modRoot(mod, '/h'), '/h/.cache/pick-to-claude/mod');
});

test('co-e: summary text and nmhDir follow the platform', () => {
  const lin = platformPaths({ platform: 'linux', env: {}, home: '/home/me' });
  assert.equal(
    uninstallSummary(false, lin, '/home/me'),
    'Removed the native messaging host and the bridge copy in ~/.local/share/pick-to-claude. Picks stay in ~/.cache/pick-to-claude.',
  );
  assert.equal(
    uninstallSummary(true, lin, '/home/me'),
    'Removed the native messaging host, the bridge copy in ~/.local/share/pick-to-claude and the Claude Code mod. Picks stay in ~/.cache/pick-to-claude.',
  );
  assert.equal(
    nmhDir({ platform: 'linux', env: {}, home: '/home/me' }),
    '/home/me/.config/google-chrome/NativeMessagingHosts',
  );
  assert.equal(
    nmhDir({ platform: 'darwin', env: {}, home: '/Users/me' }),
    '/Users/me/Library/Application Support/Google/Chrome/NativeMessagingHosts',
  );
});
