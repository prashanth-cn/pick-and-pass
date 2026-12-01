import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { isPickId } from './validate.mjs';

export const LAUNCH_TOKEN = /^[0-9a-f]{16}$/;
export const LAUNCH_TTL_MS = 60000;
export const LAUNCH_SWEEP_MS = 120000;
const NAME = /^launch-[0-9a-f]{16}\.(json|tmp|taken)$/;

export const newToken = () => randomBytes(8).toString('hex');

function fileOf(dir, token, ext = 'json') {
  if (typeof token !== 'string' || !LAUNCH_TOKEN.test(token)) throw new Error('launch token is invalid');
  return join(dir, `launch-${token}.${ext}`);
}

export function writeLaunch(dir, token, data) {
  const tmp = fileOf(dir, token, 'tmp');
  const dest = fileOf(dir, token, 'json');
  try {
    writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
    chmodSync(tmp, 0o600);
    renameSync(tmp, dest);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

export const launchPending = (dir, token) => existsSync(fileOf(dir, token, 'json'));

export function cancelLaunch(dir, token) {
  try {
    unlinkSync(fileOf(dir, token, 'json'));
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

export function takeLaunch(dir, token, nowMs) {
  const src = fileOf(dir, token, 'json');
  const taken = fileOf(dir, token, 'taken');
  try {
    renameSync(src, taken);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    const data = JSON.parse(readFileSync(taken, 'utf8'));
    if (typeof data !== 'object' || data === null || data.v !== 1 || !(nowMs < data.expiresAt)) return null;
    return data;
  } catch {
    return null;
  } finally {
    rmSync(taken, { force: true });
  }
}

export function sweepLaunches(home, nowMs) {
  const root = join(home, 'picks');
  let rst;
  try {
    rst = lstatSync(root);
  } catch {
    return;
  }
  if (rst.isSymbolicLink() || !rst.isDirectory()) return;
  const cutoff = nowMs - LAUNCH_SWEEP_MS;
  for (const name of readdirSync(root)) {
    if (!isPickId(name)) continue;
    const dir = join(root, name);
    try {
      const st = lstatSync(dir);
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
      for (const entry of readdirSync(dir)) {
        if (!NAME.test(entry)) continue;
        const p = join(dir, entry);
        try {
          if (lstatSync(p).mtimeMs < cutoff) rmSync(p, { force: true });
        } catch {}
      }
    } catch {}
  }
}
