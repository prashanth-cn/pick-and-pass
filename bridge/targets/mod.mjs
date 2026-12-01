// The Claude Code mod target: sessions advertise by heartbeat files under <home>/mod/sessions/, and a pick goes
// out as a JSON message in <home>/mod/inbox/<modId>/ that the mod (mod/hooks/register.mjs) answers with an ack file.
// No socket anywhere (law L1). The bridge deletes messages and acks; the mod only writes.

import { randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { field, stripControl } from '../message.mjs';
import { ensureDir } from '../store.mjs';
import { isModId } from '../validate.mjs';

export const HEARTBEAT_TTL_MS = 15000;
export const ACK_TIMEOUT_MS = 8000;
export const POLL_MS = 100;

const BLOCK_ID = /^block:[0-9a-f-]{36}$/;
const HEARTBEAT = /^(.+)\.json$/;
const MSG_FILE = /^[0-9a-f]{16}\.(json|tmp|ack\.json)$/;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const millis = (now) => (now instanceof Date ? now.getTime() : now);

export function ensureModDirs(home) {
  for (const dir of [home, join(home, 'mod'), join(home, 'mod', 'sessions'), join(home, 'mod', 'inbox')]) {
    ensureDir(dir);
  }
}

// A live session's entry from its heartbeat file, or null when the file is stale, ended or not what the mod writes.
export function readHeartbeat(home, name, nowMs) {
  try {
    const uuid = name.match(HEARTBEAT)?.[1];
    if (!isModId(uuid)) return null;
    const path = join(home, 'mod', 'sessions', name);
    const st = lstatSync(path);
    if (!st.isFile() || st.size > 4096 || nowMs - st.mtimeMs > HEARTBEAT_TTL_MS) return null;
    const hb = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof hb !== 'object' || hb === null || hb.v !== 1 || hb.id !== uuid || hb.ended === true) return null;
    const { cwd } = hb;
    if (typeof cwd !== 'string' || !isAbsolute(cwd) || cwd.length > 4096 || cwd !== stripControl(cwd)) return null;
    if (cwd.includes('\n')) return null;
    try {
      chmodSync(path, 0o600);
    } catch {}
    return {
      kind: 'mod',
      modId: uuid,
      cwd,
      state: hb.state === 'idle' || hb.state === 'working' ? hb.state : 'unknown',
      ...(typeof hb.rexBlock === 'string' && BLOCK_ID.test(hb.rexBlock) && { rexBlock: hb.rexBlock }),
    };
  } catch {
    return null;
  }
}

export function list(ctx) {
  const { home } = ctx.config;
  ensureModDirs(home);
  const nowMs = ctx.now().getTime();
  const mods = readdirSync(join(home, 'mod', 'sessions'))
    .map((name) => readHeartbeat(home, name, nowMs))
    .filter(Boolean);
  return { mods };
}

export async function send(ctx, target, { text, submit }) {
  const { home } = ctx.config;
  if (!isModId(target?.modId)) throw new Error('target.modId is invalid');
  ensureModDirs(home);
  const nowMs = ctx.now().getTime();
  if (!readHeartbeat(home, `${target.modId}.json`, nowMs))
    throw new Error('That Claude Code session is no longer running (no heartbeat from the pick-to-claude mod).');
  const dir = join(home, 'mod', 'inbox', target.modId);
  ensureDir(dir);
  const timeout = ctx.config.ackTimeoutMs ?? ACK_TIMEOUT_MS;
  const id = randomBytes(8).toString('hex');
  const msgPath = join(dir, `${id}.json`);
  const ackPath = join(dir, `${id}.ack.json`);
  const label = field(target.label || basename(target.cwd ?? '') || 'Claude Code', 200);
  try {
    writeFileSync(join(dir, `${id}.tmp`), JSON.stringify({ v: 1, id, text, submit, expiresAt: nowMs + timeout }), {
      mode: 0o600,
      flag: 'wx',
    });
    renameSync(join(dir, `${id}.tmp`), msgPath);
    for (let waited = 0; waited <= timeout; waited += POLL_MS) {
      let ack = null;
      try {
        const st = lstatSync(ackPath);
        if (st.isFile() && st.size <= 4096) ack = JSON.parse(readFileSync(ackPath, 'utf8'));
      } catch {}
      if (ack && ack.v === 1 && ack.id === id && typeof ack.ok === 'boolean') {
        if (!ack.ok) throw new Error(`Claude Code refused the message: ${field(ack.error ?? 'no reason given', 300)}`);
        const queued = ack.queued === true;
        return { detail: queued ? `Queued in ${label} (Claude is working)` : `Sent to ${label}`, queued };
      }
      await (ctx.sleep ?? sleep)(POLL_MS);
    }
    throw new Error(
      `That Claude Code session did not confirm the message within ${Math.round(timeout / 1000)} s. It may still arrive; check that session before sending again.`,
    );
  } finally {
    rmSync(join(dir, `${id}.tmp`), { force: true });
    rmSync(msgPath, { force: true });
    rmSync(ackPath, { force: true });
  }
}

function isRealDir(path) {
  try {
    const st = lstatSync(path);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

// Remove ended or day-old heartbeats, hour-old inbox files, and the empty inbox folder of a gone session.
export function sweepMod(home, now) {
  const nowMs = millis(now);
  if (!isRealDir(join(home, 'mod'))) return;
  const sessions = join(home, 'mod', 'sessions');
  const inbox = join(home, 'mod', 'inbox');
  let heartbeats = [];
  if (isRealDir(sessions)) {
    try {
      heartbeats = readdirSync(sessions);
    } catch {}
  }
  for (const name of heartbeats) {
    const uuid = name.match(HEARTBEAT)?.[1];
    if (!isModId(uuid)) continue;
    const path = join(sessions, name);
    try {
      const st = lstatSync(path);
      let ended = false;
      if (st.isFile() && st.size <= 4096) {
        try {
          ended = JSON.parse(readFileSync(path, 'utf8'))?.ended === true;
        } catch {}
      }
      if (st.mtimeMs < nowMs - 86400000 || ended) rmSync(path, { force: true });
    } catch {}
  }
  let dirs = [];
  if (isRealDir(inbox)) {
    try {
      dirs = readdirSync(inbox);
    } catch {}
  }
  for (const uuid of dirs) {
    if (!isModId(uuid)) continue;
    const dir = join(inbox, uuid);
    if (!isRealDir(dir)) continue;
    try {
      for (const name of readdirSync(dir)) {
        if (MSG_FILE.test(name) && lstatSync(join(dir, name)).mtimeMs < nowMs - 3600000)
          rmSync(join(dir, name), { force: true });
      }
      let gone = false;
      try {
        lstatSync(join(sessions, `${uuid}.json`));
      } catch {
        gone = true;
      }
      if (gone && readdirSync(dir).length === 0) rmdirSync(dir);
    } catch {}
  }
}
