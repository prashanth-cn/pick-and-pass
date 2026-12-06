// History of what was sent, kept in this extension's own IndexedDB (never readable by page scripts; no log, no file).
// Pure helpers first (unit-tested), then the IndexedDB wrapper (browser only; the e2e tests cover it).
(() => {
  const BIG_IMAGE = 2_000_000;
  const HOUR = 3_600_000;
  const DAY = 86_400_000;
  const LIMITS = { max: 500, maxBytes: 200e6 };

  // delivered: the mod acked; sent: Rex paste or new session; unconfirmed: the mod did not ack in time (it may still arrive).
  function sendStatus(kind, reply, error) {
    if (error !== undefined && error !== null) {
      return String(error).startsWith('That Claude Code session did not confirm') ? 'unconfirmed' : 'failed';
    }
    if (reply?.queued) return 'queued';
    return kind === 'mod' ? 'delivered' : 'sent';
  }

  // The staged pick as history keeps it: an image over 2 MB is replaced by a note.
  function storedPick(payload) {
    const image = payload?.image;
    if (image?.base64 && image.base64.length > BIG_IMAGE) {
      return { ...payload, image: { url: image.url, error: 'not kept in history (larger than 2 MB)' } };
    }
    return payload;
  }

  // What a stored pick weighs (characters of its large fields plus the thumbnail), counted after storedPick.
  function pickBytes(stored, thumb) {
    const p = stored ?? {};
    return (
      (p.shotPng?.length ?? 0) +
      (p.html?.length ?? 0) +
      (p.text?.length ?? 0) +
      JSON.stringify(p.styles ?? {}).length +
      (p.image?.base64?.length ?? 0) +
      (thumb?.length ?? 0)
    );
  }

  const RESEND_KEYS = [
    'url',
    'selector',
    'tag',
    'rect',
    'viewport',
    'scale',
    'clipped',
    'region',
    'regionSource',
    'canvas',
    'frame',
    'html',
    'styles',
    'text',
  ]; // prettier-ignore

  // A stored pick, treated as untrusted page data (an older version may have written it): only the known fields of a
  // fresh pick go on, scene/component go through their cleaners again and the image through guardImage; the bridge validates the rest.
  function restagePick(stored, { cleanScene, cleanComponent, guardImage }) {
    const p = stored ?? {};
    const out = {};
    for (const k of RESEND_KEYS) if (p[k] !== undefined) out[k] = p[k];
    out.shotPng = p.shotPng;
    const scene = p.scene === undefined ? undefined : cleanScene(p.scene);
    if (scene) out.scene = scene;
    const component = p.component === undefined || !cleanComponent ? undefined : cleanComponent(p.component);
    if (component) out.component = component;
    if (p.image !== undefined) {
      const rest = (p.html?.length ?? 0) + (p.text?.length ?? 0) + JSON.stringify(p.styles ?? {}).length;
      out.image = guardImage(p.image, (p.shotPng?.length ?? 0) + rest);
    }
    return out;
  }

  // Which records to delete. sends: [{id, t, pickId}], picks: [{pickId, t, bytes}].
  // Order: sends older than `days`, the oldest sends beyond `max`, then the oldest sends until the picks that are left
  // fit in `maxBytes`. A pick goes when no send keeps it and it is older than 1 h and no prompt has it open
  // (`pinned`: the pick ids of the open prompts, which stay however old).
  function pruneSelect(sends, picks, { now, days, max = LIMITS.max, maxBytes = LIMITS.maxBytes, pinned = [] }) {
    const byAge = [...sends].sort((a, b) => a.t - b.t || a.id - b.id);
    const cutoff = now - days * DAY;
    const evicted = new Set();
    const sendIds = [];
    const kept = [];
    for (const s of byAge) {
      if (s.t < cutoff) {
        sendIds.push(s.id);
        evicted.add(s.pickId);
      } else kept.push(s);
    }
    while (kept.length > max) {
      const s = kept.shift();
      sendIds.push(s.id);
      evicted.add(s.pickId);
    }

    const refs = new Map();
    for (const s of kept) refs.set(s.pickId, (refs.get(s.pickId) ?? 0) + 1);
    const pickOf = new Map(picks.map((p) => [p.pickId, p]));
    const open = new Set(pinned);
    const orphan = (p) => !refs.get(p.pickId) && (evicted.has(p.pickId) || p.t < now - HOUR) && !open.has(p.pickId);
    let total = picks.reduce((n, p) => n + (orphan(p) ? 0 : p.bytes), 0);
    while (total > maxBytes && kept.length) {
      const s = kept.shift();
      sendIds.push(s.id);
      evicted.add(s.pickId);
      refs.set(s.pickId, refs.get(s.pickId) - 1);
      const p = pickOf.get(s.pickId);
      if (p && orphan(p)) total -= p.bytes; // its last send is gone, so the pick goes too
    }
    return { sendIds, pickIds: picks.filter(orphan).map((p) => p.pickId) };
  }

  // --- IndexedDB (extension origin only) ---
  const done = (req) =>
    new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  const finished = (tx) =>
    new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('p2c-history', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        // The [t, bytes] index lets prune read every pick's age and size without loading the screenshots.
        db.createObjectStore('picks', { keyPath: 'pickId' }).createIndex('meta', ['t', 'bytes']);
        db.createObjectStore('sends', { keyPath: 'id', autoIncrement: true }).createIndex('t', 't');
      };
      req.onsuccess = () => {
        req.result.onversionchange = () => req.result.close(); // another context deletes or upgrades the database: let it
        resolve(req.result);
      };
      req.onerror = () => reject(req.error);
    });
  }

  const put = async (db, store, value) => {
    const tx = db.transaction(store, 'readwrite');
    const key = await done(tx.objectStore(store).put(value));
    await finished(tx);
    return key;
  };
  const get = (db, store, key) => done(db.transaction(store).objectStore(store).get(key));
  const del = async (db, store, keys) => {
    const tx = db.transaction(store, 'readwrite');
    for (const k of keys) tx.objectStore(store).delete(k);
    await finished(tx);
  };

  const savePick = (db, record) => put(db, 'picks', record);
  const getPick = (db, pickId) => get(db, 'picks', pickId);
  const deletePick = (db, pickId) => del(db, 'picks', [pickId]);
  const addSend = (db, send) => put(db, 'sends', send);
  const getSend = (db, id) => get(db, 'sends', id);
  const deleteSend = (db, id) => del(db, 'sends', [id]);
  const listSends = async (db) => (await done(db.transaction('sends').objectStore('sends').getAll())).reverse();
  const clearAll = async (db) => {
    const tx = db.transaction(['picks', 'sends'], 'readwrite');
    tx.objectStore('picks').clear();
    tx.objectStore('sends').clear();
    await finished(tx);
  };

  // True when no send in history refers to the pick.
  async function pickUnused(db, pickId) {
    return !(await listSends(db)).some((s) => s.pickId === pickId);
  }

  async function pickMeta(db) {
    const metas = [];
    const cursor = db.transaction('picks').objectStore('picks').index('meta').openKeyCursor();
    await new Promise((resolve, reject) => {
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (!c) return resolve();
        metas.push({ pickId: c.primaryKey, t: c.key[0], bytes: c.key[1] });
        c.continue();
      };
      cursor.onerror = () => reject(cursor.error);
    });
    return metas;
  }

  const pickIds = async (db) => (await pickMeta(db)).map((m) => m.pickId);

  // Applies pruneSelect to what is stored. opts: {days, now?, max?, maxBytes?, pinned?}.
  async function prune(db, opts) {
    const sends = (await listSends(db)).map(({ id, t, pickId }) => ({ id, t, pickId }));
    const { sendIds, pickIds } = pruneSelect(sends, await pickMeta(db), { now: Date.now(), ...opts });
    if (sendIds.length) await del(db, 'sends', sendIds);
    if (pickIds.length) await del(db, 'picks', pickIds);
    return { sendIds, pickIds };
  }

  const api = {
    sendStatus,
    storedPick,
    pickBytes,
    pruneSelect,
    restagePick,
    pickIds,
    openDb,
    savePick,
    getPick,
    deletePick,
    addSend,
    getSend,
    listSends,
    deleteSend,
    clearAll,
    pickUnused,
    prune,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.P2C = Object.assign(globalThis.P2C || {}, api);
})();
