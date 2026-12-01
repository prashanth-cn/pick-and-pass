import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FAKE_CLAUDE = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url));
const FAKE_TMUX = fileURLToPath(new URL('./fake-tmux.mjs', import.meta.url));

// Writes a #!/bin/sh wrapper (absolute node path) that runs fake-claude.mjs and logs {argv, cwd} JSON lines.
export function makeFakeClaude() {
  const dir = mkdtempSync(join(tmpdir(), 'p2c-fake-claude-'));
  const log = join(dir, 'claude.log');
  const bin = join(dir, 'claude');
  writeFileSync(log, '');
  writeFileSync(bin, `#!/bin/sh\nexport FAKE_CLAUDE_LOG="${log}"\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`);
  chmodSync(bin, 0o755);
  return {
    bin,
    log,
    dir,
    env: { P2C_CLAUDE_BIN: bin, FAKE_CLAUDE_LOG: log },
    calls: () =>
      readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
  };
}

// Writes a #!/bin/sh wrapper (absolute node path) that runs fake-tmux.mjs, logs {argv}, and reads {mode} from stateFile.
export function makeFakeTmux(mode = 'run') {
  const dir = mkdtempSync(join(tmpdir(), 'p2c-fake-tmux-'));
  const log = join(dir, 'tmux.log');
  const stateFile = join(dir, 'state.json');
  const bin = join(dir, 'tmux');
  writeFileSync(log, '');
  writeFileSync(stateFile, JSON.stringify({ mode }));
  writeFileSync(
    bin,
    `#!/bin/sh\nexport FAKE_TMUX_LOG="${log}"\nexport FAKE_TMUX_STATE="${stateFile}"\nexec "${process.execPath}" "${FAKE_TMUX}" "$@"\n`,
  );
  chmodSync(bin, 0o755);
  return {
    bin,
    log,
    stateFile,
    dir,
    env: { P2C_TMUX_BIN: bin, FAKE_TMUX_LOG: log, FAKE_TMUX_STATE: stateFile },
    setMode: (next) => writeFileSync(stateFile, JSON.stringify({ mode: next })),
    calls: () =>
      readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
  };
}
