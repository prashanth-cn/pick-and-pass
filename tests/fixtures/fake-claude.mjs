import { appendFileSync } from 'node:fs';

const log = process.env.FAKE_CLAUDE_LOG;
if (log) appendFileSync(log, `${JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() })}\n`);
process.exit(Number(process.env.FAKE_CLAUDE_EXIT ?? 0));
