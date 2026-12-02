import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FAKE = new URL('./fake-rex.mjs', import.meta.url).pathname;

const FG_CLAUDE = (cwd) => ({
  pid: 100,
  name: '2.1.332',
  path: '/Users/x/.local/share/claude/versions/2.1.332',
  invoked_path: '/Users/x/.local/bin/claude',
  argv0: 'claude',
  cwd,
});
const MODES = {
  screen: 'alternate',
  modes: [
    { name: 'bracketed_paste', number: 2004, set: true },
    { name: 'cursor_keys', number: 1, set: false },
  ],
};

function claudeBlock(blockId, { title, cwd, state }) {
  return {
    process: { last_exit: null, child: { name: 'login' }, foreground: FG_CLAUDE(cwd), ancestors: [], home: '/Users/x' },
    title: { title, owner: {} },
    program_status: {
      records: [
        { state, app: 'claude-code', effective_app: 'claude-code', updated_at: '2026-11-26T10:00:00Z' },
        { id: 'a839', state: 'working', app: 'claude-code', effective_app: 'claude-code' },
      ],
    },
    modes: MODES,
    blockId,
  };
}

const SESSION = (n) => `session:00000000-0000-0000-0000-00000000000${n}`;
const BLOCK = (n) => `block:00000000-0000-0000-0000-00000000000${n}`;

// The e2e scenario of the plan: S1 has A (Claude idle "Plan tool", /tmp/p2c-a), B (zsh), C (Claude working);
// S2 has D (Claude blocked).
export function scenarioState() {
  const [A, B, C, D] = [BLOCK(1), BLOCK(2), BLOCK(3), BLOCK(4)];
  const zsh = {
    process: {
      last_exit: null,
      child: null,
      foreground: { pid: 5, name: 'zsh', argv0: '-zsh', cwd: '/tmp' },
      home: '/Users/x',
    },
    title: { title: 'shell', owner: {} },
    program_status: { records: [] },
    modes: MODES,
  };
  const block = (id, label) => ({ block_id: id, label, flavor: 'com.superlogical.terminal.shell' });
  return {
    ids: { A, B, C, D, S1: SESSION(1), S2: SESSION(2) },
    sessions: [
      { session_id: SESSION(1), label: 'work' },
      { session_id: SESSION(2), label: 'other' },
    ],
    blocks: { [SESSION(1)]: [block(A, 'a'), block(B, 'b'), block(C, 'c')], [SESSION(2)]: [block(D, 'd')] },
    replies: {
      [A]: claudeBlock(A, { title: 'Plan tool', cwd: '/tmp/p2c-a', state: 'idle' }),
      [B]: zsh,
      [C]: claudeBlock(C, { title: 'Busy one', cwd: '/tmp/p2c-c', state: 'working' }),
      [D]: claudeBlock(D, { title: 'Needs answer', cwd: '/tmp/p2c-d', state: 'blocked' }),
    },
  };
}

// Writes the state file and a #!/bin/sh wrapper (absolute node path) that runs fake-rex.mjs.
export function makeFakeRex(state = scenarioState()) {
  const dir = mkdtempSync(join(tmpdir(), 'p2c-fake-rex-'));
  const stateFile = join(dir, 'state.json');
  const logFile = join(dir, 'calls.log');
  const bin = join(dir, 'rex');
  writeFileSync(stateFile, JSON.stringify(state));
  writeFileSync(logFile, '');
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`);
  chmodSync(bin, 0o755);
  return {
    bin,
    dir,
    state,
    env: { PAP_REX_BIN: bin, FAKE_REX_STATE: stateFile, FAKE_REX_LOG: logFile },
    calls: () =>
      readFileSync(logFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
  };
}
