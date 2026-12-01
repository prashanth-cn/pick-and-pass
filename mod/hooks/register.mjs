// pick-to-claude mod: lists this Claude Code session for the pick-to-claude bridge and takes picks from its
// file mailbox under the cache folder's mod/ (see modRoot). Uses only $.fs, $.clock, $.env, $.session and
// $.prompt (law L1). The bridge deletes messages and acks; this module only writes (the $.fs API has no delete).
// `claude plugin validate` refuses `$` passed to a function that is not declared at the top level of this module,
// so every function that takes `$` is declared here and keeps its state in the object `s` made by `register`.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MSG = /^([0-9a-f]{16})\.json$/;
const BLOCK = /^block:[0-9a-f-]{36}$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point
const CONTROL = /[\x00-\x08\x0B-\x1F\x7F-\x9F\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E0FFF}]/u;
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
const CONTROL_ALL = /[\x00-\x1F\x7F-\x9F]/g;
export const TICK_MS = 1000;
export const BEAT_MS = 5000;
export const QUEUE_AFTER_MS = 2500;
export const MAX_TEXT = 100000;
export const MAX_FILE_BYTES = 512 * 1024;

export const rootOf = (home) => `${home}/Library/Caches/pick-to-claude/mod`;
// An absolute path: posix, or a Windows drive. A posix LOCALAPPDATA is accepted on purpose: tests use temp dirs, and
// the variable is only set on win32.
const ABS = /^(\/|[A-Za-z]:[\\/])/;

// The mailbox folder: P2C_HOME, then Windows' LOCALAPPDATA, then the macOS cache folder when it exists,
// else XDG_CACHE_HOME or ~/.cache. Returns '' when no folder can be named.
export async function modRoot($, home) {
  const p2c = await $.env.get('P2C_HOME'); // empty counts as unset, as in the bridge
  if (p2c && ABS.test(p2c)) return `${p2c}/mod`;
  const local = await $.env.get('LOCALAPPDATA');
  if (local && ABS.test(local)) return `${local}/pick-to-claude-cache/mod`;
  if (!home || !ABS.test(home)) return '';
  if ((await $.fs.exists(`${home}/Library/Caches/pick-to-claude`)) || (await $.fs.exists(`${home}/Library/Caches`)))
    return rootOf(home);
  const xdg = await $.env.get('XDG_CACHE_HOME');
  return `${xdg && ABS.test(xdg) ? xdg : `${home}/.cache`}/pick-to-claude/mod`;
}
const cut = (s, max) => String(s).replace(CONTROL_ALL, '').slice(0, max);

// The message in a file the bridge wrote, or null when its shape is wrong.
export function parseMessage(id, raw) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof msg !== 'object' || msg === null || msg.v !== 1 || msg.id !== id) return null;
  if (typeof msg.text !== 'string' || msg.text.length < 1 || msg.text.length > MAX_TEXT) return null;
  if (CONTROL.test(msg.text) || typeof msg.submit !== 'boolean' || typeof msg.expiresAt !== 'number') return null;
  return msg;
}

async function beat($, s, id, extra = {}) {
  if (!extra.ended && s.ended.has(id)) return; // a tick still running must not revive an ended session
  const rexBlock = await $.env.get('REX_BLOCK');
  const body = {
    v: 1,
    id,
    cwd: await $.session.cwd(),
    state: s.busy ? 'working' : 'idle',
    ...(typeof rexBlock === 'string' && BLOCK.test(rexBlock) && { rexBlock }),
    t: await $.clock.now(),
    ...extra,
  };
  if (!extra.ended && s.ended.has(id)) return;
  await $.fs.write(`${s.root}/sessions/${id}.json`, JSON.stringify(body));
}

// $.prompt.submit resolves when the queued message starts, so a message behind a running turn is answered
// "queued" after QUEUE_AFTER_MS.
async function deliver($, s, msg) {
  if (msg.submit) {
    const wasBusy = s.busy;
    const submitted = $.prompt.submit({ text: msg.text, asUser: true }).then(
      (r) => (r?.drop !== undefined ? { ok: false, error: cut(r.drop, 300) } : { ok: true, queued: wasBusy }),
      (err) => ({ ok: false, error: cut(err?.message ?? 'submit failed', 300) }),
    );
    const late = $.clock.sleep(QUEUE_AFTER_MS).then(() => ({ ok: true, queued: true }));
    return Promise.race([submitted, late]);
  }
  const box = await $.prompt.read();
  const r = await $.prompt.fill({ text: box.text ? `\n\n${msg.text}` : msg.text, mode: 'append' });
  if (r.isFilled) return { ok: true, queued: false };
  return {
    ok: false,
    error:
      r.refusal === 'dialog'
        ? 'a dialog is open in that session; close it and send again'
        : 'that session has no prompt box to fill',
  };
}

async function readInbox($, s, id) {
  const dir = `${s.root}/inbox/${id}`;
  const entries = await $.fs.list(dir).catch(() => []);
  const names = new Set(entries.map((e) => e.name));
  for (const entry of entries) {
    const m = MSG.exec(entry.name);
    if (!m || entry.kind !== 'file' || entry.isLink || s.done.has(m[1]) || names.has(`${m[1]}.ack.json`)) continue;
    s.done.add(m[1]);
    let ack;
    try {
      const tooBig = typeof entry.size === 'number' && entry.size > MAX_FILE_BYTES;
      const msg = tooBig ? null : parseMessage(m[1], await $.fs.read(`${dir}/${entry.name}`).catch(() => ''));
      if (!msg) ack = { ok: false, error: 'the message was malformed' };
      else if ((await $.clock.now()) > msg.expiresAt) ack = { ok: false, error: 'the message expired' };
      else ack = await deliver($, s, msg);
    } catch (err) {
      ack = { ok: false, error: cut(`delivery failed: ${err?.message ?? 'unknown error'}`, 300) }; // a throw still answers
    }
    await $.fs.write(`${dir}/${m[1]}.ack.json`, JSON.stringify({ v: 1, id: m[1], ...ack }));
  }
}

async function tick($, s) {
  if (s.running) return;
  s.running = true;
  try {
    const id = await $.session.id();
    if (!UUID.test(id)) return;
    const now = await $.clock.now();
    if (id !== s.id || now - s.beatAt >= BEAT_MS) {
      await beat($, s, id);
      s.id = id;
      s.beatAt = now;
    }
    await readInbox($, s, id);
  } catch {
    // keep the loop alive; the next tick tries again
  } finally {
    s.running = false;
  }
}

async function onStart($, s, e, next) {
  if (e.isInteractive) {
    const root = await modRoot($, await $.env.get('HOME'));
    if (root) {
      s.root = root;
      // The same id may start again in this process (resume after clear): its heartbeat must resume.
      const id = await $.session.id().catch(() => '');
      s.ended.delete(id);
      s.busy = false;
      s.beatAt = 0;
      s.timer?.cancel();
      s.timer = $.clock.every(TICK_MS, () => tick($, s));
    }
  }
  return next(e);
}

async function onEnd($, s, e, next) {
  if (e.reason !== 'clear') {
    s.timer?.cancel();
    s.timer = undefined;
  }
  if (s.root && UUID.test(e.sessionId)) {
    s.ended.add(e.sessionId);
    await beat($, s, e.sessionId, { ended: true }).catch(() => {});
  }
  return next(e);
}

export const register = (on) => {
  // timer: the tick loop; busy: a main-loop turn is running; done: ids of the messages this session answered
  const s = {
    timer: undefined,
    root: '',
    busy: false,
    done: new Set(),
    id: '',
    beatAt: 0,
    running: false,
    ended: new Set(), // ids whose session.end wrote the ended heartbeat
  };

  on('session.start', ($, e, next) => onStart($, s, e, next));
  on('session.end', ($, e, next) => onEnd($, s, e, next));

  on('turn.start', (_$, e, next) => {
    if (e.agentId === undefined) s.busy = true;
    return next(e);
  });

  on('turn.complete', (_$, e, next) => {
    if (e.agentId === undefined) s.busy = false;
    return next(e);
  });
};
