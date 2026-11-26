import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  hostManifest,
  hostScript,
  installMod,
  MOD_NAME,
  modInstallArgs,
  modUninstallArgs,
  uninstallMod,
} from '../../bridge/install.mjs';

const json = (name) =>
  JSON.parse(readFileSync(new URL(`../../mod/.claude-plugin/${name}.json`, import.meta.url), 'utf8'));

test('the host manifest names the host, the script and only the extension origin', () => {
  assert.deepEqual(hostManifest({ repo: '/r', id: 'abc' }), {
    name: 'com.pick_to_claude.bridge',
    description: 'pick-to-claude bridge',
    path: '/r/bridge/host.sh',
    type: 'stdio',
    allowed_origins: ['chrome-extension://abc/'],
  });
});

test('host.sh runs host.mjs with the absolute node and passes the arguments on', () => {
  assert.equal(hostScript('/n/node', '/r'), '#!/bin/sh\nexec "/n/node" "/r/bridge/host.mjs" "$@"\n');
});

test('the mod install and uninstall argv are exact and use the names in mod/.claude-plugin', () => {
  assert.equal(MOD_NAME, json('plugin').name);
  assert.equal(MOD_NAME, json('marketplace').name);
  assert.equal(MOD_NAME, json('marketplace').plugins[0].name);
  assert.deepEqual(modInstallArgs('/r'), [
    'plugin',
    'install',
    'pick-to-claude',
    '--marketplace',
    '/r/mod',
    '--scope',
    'user',
  ]);
  assert.deepEqual(modUninstallArgs(), [
    ['plugin', 'uninstall', 'pick-to-claude@pick-to-claude', '--scope', 'user'],
    ['plugin', 'marketplace', 'remove', 'pick-to-claude'],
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
    'Installed the Claude Code mod "pick-to-claude". New Claude Code sessions load it; in an open one run /reload-plugins.',
  );
  assert.equal(lines[1], 'Picks reach Claude Code as a message from the pick-to-claude plugin.');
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
    `Warning: the Claude Code mod was not installed (${'e'.repeat(300)}). To install it yourself: claude plugin install pick-to-claude --marketplace /r/mod --scope user`,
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
