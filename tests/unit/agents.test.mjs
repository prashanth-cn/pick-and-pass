import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  AGENT_IDS,
  AGENTS,
  agentBinEnv,
  agentById,
  agentList,
  agentsLine,
  detectAgents,
  detectPaneAgent,
} from '../../bridge/agent-list.mjs';
import { loadConfig } from '../../bridge/config.mjs';

test('ag-a: AGENTS defines claude, codex and agy with verified CLI argv shapes', () => {
  assert.deepEqual(AGENT_IDS, ['claude', 'codex', 'agy']);
  assert.equal(agentBinEnv('codex'), 'PAP_CODEX_BIN');
  assert.equal(agentBinEnv('agy'), 'PAP_AGY_BIN');

  assert.deepEqual(agentById('claude').buildArgv({ model: 'sonnet', effort: 'low', prompt: 'hi' }), [
    '--model',
    'sonnet',
    '--effort',
    'low',
    'hi',
  ]);
  assert.deepEqual(
    agentById('codex').buildArgv({ model: 'gpt-5.3-codex', effort: 'high', prompt: 'hi', dir: '/p/1', hasShot: true }),
    [
      '-m',
      'gpt-5.3-codex',
      '-c',
      'model_reasoning_effort="high"',
      '--add-dir',
      '/p/1',
      '-i',
      '/p/1/shot.png',
      '--',
      'hi',
    ],
  );
  assert.deepEqual(
    agentById('agy').buildArgv({ model: 'gemini-4-neon-high', effort: 'medium', prompt: 'hi', dir: '/p/1' }),
    ['--model', 'gemini-4-neon-high', '--effort', 'medium', '--add-dir', '/p/1', '-i', 'hi'],
  );
  // Defaults emit no model/effort flags.
  assert.deepEqual(agentById('claude').buildArgv({ prompt: 'hi' }), ['hi']);
  assert.deepEqual(agentById('codex').buildArgv({ prompt: 'hi' }), ['--', 'hi']);
  assert.deepEqual(agentById('agy').buildArgv({ prompt: 'hi' }), ['-i', 'hi']);
});

test('ag-b: detectAgents finds only executable files; loadConfig reads PAP_CODEX_BIN and PAP_AGY_BIN', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p2c-ag-'));
  const fake = (name) => {
    const p = join(dir, name);
    writeFileSync(p, '#!/bin/sh\nexit 0\n');
    chmodSync(p, 0o755);
    return p;
  };
  const codex = fake('codex');
  const agy = fake('agy');
  const cfg = loadConfig({ PAP_CODEX_BIN: codex, PAP_AGY_BIN: agy, PAP_CLAUDE_BIN: '/no/such/claude' });
  const found = detectAgents(cfg.bins);
  assert.deepEqual(
    found.map((a) => a.id),
    ['codex', 'agy'],
  );
  const list = agentList(found);
  assert.equal(list.length, 2);
  assert.deepEqual(list[0].id, 'codex');
  assert.ok(Array.isArray(list[0].models) && list[0].models.length > 0);
  assert.equal(agentsLine(['Claude Code', 'Codex']), 'Agents found: Claude Code, Codex.');
  assert.match(agentsLine([]), /Warning: no coding agent CLI found/);
});

test('ag-c: detectPaneAgent identifies claude, codex and agy foreground processes', () => {
  assert.equal(detectPaneAgent({ argv0: 'claude' }), 'claude');
  assert.equal(detectPaneAgent({ invoked_path: '/opt/homebrew/bin/codex' }), 'codex');
  assert.equal(detectPaneAgent({ path: '/Users/me/.local/bin/agy' }), 'agy');
  assert.equal(detectPaneAgent({ argv0: 'zsh' }), null);
  assert.equal(detectPaneAgent(null), null);
  assert.equal(AGENTS.length, 3);
});
