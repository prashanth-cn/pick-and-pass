import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const log = process.env.FAKE_TMUX_LOG;
if (log) appendFileSync(log, `${JSON.stringify({ argv })}\n`);
const { mode = 'run' } = process.env.FAKE_TMUX_STATE
  ? JSON.parse(readFileSync(process.env.FAKE_TMUX_STATE, 'utf8'))
  : {};

if (argv[0] === 'list-sessions') {
  if (mode === 'none') process.exit(1);
  process.stdout.write('$1\n');
  process.exit(0);
}
if (argv[0] === 'new-window') {
  if (mode === 'run' && typeof argv[1] === 'string') {
    const child = spawn('/bin/sh', ['-c', argv[1]], { detached: true, stdio: 'ignore' });
    child.unref();
  }
  process.exit(0);
}
process.exit(1);
