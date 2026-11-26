import { appendFileSync, mkdirSync, statSync, truncateSync } from 'node:fs';
import { join } from 'node:path';

const KEYS = ['t', 'op', 'ms', 'ok', 'kind', 'origin', 'error'];
const MAX_BYTES = 1_000_000;

// One JSON line per request; only the allowlisted keys, never prompt text, page data or URL paths.
export function log(home, fields) {
  const line = {};
  for (const k of KEYS) if (k in fields) line[k] = fields[k];
  const file = join(home, 'bridge.log');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  try {
    if (statSync(file).size > MAX_BYTES) truncateSync(file, 0);
  } catch {}
  appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
}
