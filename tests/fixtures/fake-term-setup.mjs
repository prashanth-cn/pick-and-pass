import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FAKE_CLAUDE = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url));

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
