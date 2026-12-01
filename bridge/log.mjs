import { appendFileSync, chmodSync, lstatSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import { ensureDir } from './store.mjs';

const KEYS = ['t', 'op', 'ms', 'ok', 'kind', 'origin', 'error'];
const MAX_BYTES = 1_000_000;

// One JSON line per request; only the allowlisted keys, never prompt text, page data or URL paths.
export function log(home, fields) {
  const line = {};
  for (const k of KEYS) if (k in fields) line[k] = fields[k];
  ensureDir(home);
  const file = join(home, 'bridge.log');
  let st = null;
  try {
    st = lstatSync(file);
  } catch {}
  if (st) {
    if (st.isSymbolicLink() || !st.isFile()) throw new Error('bridge.log is invalid');
    chmodSync(file, 0o600);
    if (st.size > MAX_BYTES) truncateSync(file, 0);
  }
  appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  if (!st) chmodSync(file, 0o600);
}
