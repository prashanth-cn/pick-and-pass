// A sender in its own process, for the lock race test: argv: home, log file, block id.
// Its fake rex logs "in <pid>" and "out <pid>" around the write, so overlapping senders show in the log.
import { appendFileSync } from 'node:fs';
import { send } from '../../bridge/targets/rex.mjs';

const [home, log, blockId] = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const run = async (_file, args) => {
  const out = (o) => ({ code: 0, stdout: JSON.stringify(o), stderr: '' });
  if (args.includes('write')) {
    appendFileSync(log, `in ${process.pid}\n`);
    await wait(40);
    appendFileSync(log, `out ${process.pid}\n`);
  }
  return out({ ok: true });
};
const ctx = { config: { bins: { rex: '/bin/rex' }, home }, run, sleep: async () => {} };
try {
  await send(
    ctx,
    { kind: 'rex-pane', blockId, sessionId: 'session:x' },
    { text: 'hi', submit: false, requireClaude: false },
  );
} catch (err) {
  appendFileSync(log, `err ${err.message}\n`);
}
