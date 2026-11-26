// Fake `rex` for the e2e and unit tests. FAKE_REX_STATE: path of a JSON file {sessions, blocks, replies}.
// FAKE_REX_LOG: file that gets one {argv, stdin} JSON line per call.
import { appendFileSync, readFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const state = JSON.parse(readFileSync(process.env.FAKE_REX_STATE, 'utf8'));
const stdin = argv.at(-1) === '-' ? readFileSync(0, 'utf8') : '';
if (process.env.FAKE_REX_LOG) appendFileSync(process.env.FAKE_REX_LOG, `${JSON.stringify({ argv, stdin })}\n`);

const out = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
const flag = (name) => argv[argv.indexOf(name) + 1];
const fail = () => {
  process.stderr.write(`fake-rex: unsupported ${argv.join(' ')}\n`);
  process.exit(1);
};

if (argv[0] === 'ls' && argv[1] === '--json') {
  out({ sessions: state.sessions });
} else if (argv[0] === 'block' && argv[1] === 'ls' && argv.includes('--json')) {
  out({ blocks: state.blocks[flag('-s')] ?? [] });
} else if (argv[0] === 'block' && argv[1] === 'call') {
  const bid = flag('-b');
  const method = argv[argv.indexOf(bid) + 1];
  if (method === 'write') out({ ok: true });
  else if (['process', 'title', 'program_status', 'modes'].includes(method) && state.replies?.[bid]?.[method]) {
    out(state.replies[bid][method]);
  } else fail();
} else if (argv[0] === 'send-key' && argv[argv.length - 1] === 'enter') {
  out({ ok: true });
} else {
  fail();
}
