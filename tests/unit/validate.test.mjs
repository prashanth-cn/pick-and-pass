import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EFFORTS, MODELS, validateRequest } from '../../bridge/validate.mjs';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]).toString(
  'base64',
);
const ID = '20261126-101500-a1b2c3';
const BLOCK = 'block:00000000-0000-0000-0000-000000000001';
const SESSION = 'session:00000000-0000-0000-0000-000000000001';

const pick = (over = {}) => ({
  url: 'https://example.com/a?b=1',
  selector: '#card',
  tag: 'div',
  rect: { x: 1, y: 2, width: 3, height: 4 },
  viewport: { width: 1280, height: 720 },
  scale: 2,
  clipped: false,
  region: false,
  shotPng: PNG,
  ...over,
});
const send = (over = {}) => ({
  op: 'send',
  pickId: ID,
  prompt: 'hi',
  target: { kind: 'rex-pane', blockId: BLOCK, sessionId: SESSION },
  submit: true,
  ...over,
});
const rejects = (req, re) => assert.throws(() => validateRequest(req), re);

test('valid requests pass through unchanged', () => {
  for (const req of [
    { op: 'ping' },
    { op: 'targets' },
    { op: 'discard', pickId: ID },
    { op: 'stage', pick: pick() },
    send(),
  ]) {
    assert.equal(validateRequest(req), req);
  }
});

test('op and pickId rules', () => {
  rejects({ op: 'nope' }, /unknown op/);
  rejects(null, /object/);
  rejects({ op: 'discard', pickId: '../../etc' }, /pickId/);
  rejects(send({ pickId: '20261126-101500-ZZZZZZ' }), /pickId/);
});

test('prompt and target rules', () => {
  rejects(send({ prompt: '' }), /empty/);
  rejects(send({ prompt: 'x'.repeat(20001) }), /longer/);
  rejects(send({ target: { kind: 'tmux' } }), /kind/);
  rejects(send({ target: { kind: 'rex-pane', blockId: 'block:x', sessionId: SESSION } }), /blockId/);
  rejects(send({ target: { kind: 'rex-pane', blockId: BLOCK, sessionId: 'nope' } }), /sessionId/);
  rejects(send({ submit: 'yes' }), /submit/);
  assert.ok(validateRequest(send({ target: { kind: 'desktop' } })));
  assert.ok(validateRequest(send({ target: { kind: 'new-session', cwd: '~/projekts' } })));
});

test('a mod target needs a modId that is a session UUID', () => {
  const MOD = '1bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48';
  assert.ok(validateRequest(send({ target: { kind: 'mod', modId: MOD, label: 'Plan tool' } })));
  rejects(send({ target: { kind: 'mod' } }), /target.modId is invalid/);
  rejects(send({ target: { kind: 'mod', modId: '../x' } }), /target.modId is invalid/);
  rejects(send({ target: { kind: 'mod', modId: SESSION } }), /target.modId is invalid/);
});

test('a new-session target checks cwd and sessionId', () => {
  const ns = (t) => send({ target: { kind: 'new-session', cwd: '/tmp/x', ...t } });
  assert.ok(validateRequest(ns({ sessionId: SESSION })));
  rejects(ns({ sessionId: 'nope' }), /sessionId/);
  rejects(ns({ sessionId: 5 }), /sessionId/);
  rejects(send({ target: { kind: 'new-session' } }), /cwd/);
  rejects(send({ target: { kind: 'new-session', cwd: 7 } }), /cwd/);
});

test('a cwd of 4096 characters passes and a longer one is rejected', () => {
  const cwd = (n) => `/${'a'.repeat(n - 1)}`;
  assert.ok(validateRequest(send({ target: { kind: 'new-session', cwd: cwd(4096) } })));
  rejects(send({ target: { kind: 'new-session', cwd: cwd(4097) } }), /cwd is longer than 4096/);
});

test('a relative cwd is rejected', () => {
  rejects(send({ target: { kind: 'new-session', cwd: 'projekts/x' } }), /absolute/);
  rejects(send({ target: { kind: 'new-session', cwd: './x' } }), /absolute/);
});

test('pick rules', () => {
  rejects({ op: 'stage', pick: pick({ url: 'x'.repeat(4097) }) }, /url/);
  rejects({ op: 'stage', pick: pick({ url: 'not a url' }) }, /URL/);
  rejects({ op: 'stage', pick: pick({ selector: 'x'.repeat(2001) }) }, /selector/);
  rejects({ op: 'stage', pick: pick({ tag: 'x'.repeat(41) }) }, /tag/);
  rejects({ op: 'stage', pick: pick({ rect: { x: 1, y: 2, width: Number.NaN, height: 4 } }) }, /rect/);
  rejects({ op: 'stage', pick: pick({ viewport: { width: 1 } }) }, /viewport/);
  rejects({ op: 'stage', pick: pick({ scale: 0 }) }, /scale/);
  rejects({ op: 'stage', pick: pick({ clipped: 'no' }) }, /clipped/);
  rejects({ op: 'stage', pick: pick({ region: 1 }) }, /region/);
  rejects({ op: 'stage', pick: pick({ html: 'x'.repeat(60001) }) }, /html/);
  rejects(
    {
      op: 'stage',
      pick: pick({ frame: { selectors: ['#a', '#b', '#c', '#d'], url: 'https://example.com/f' } }),
    },
    /pick\.frame is invalid/,
  ); // frame-f: 4 selectors
  rejects({ op: 'stage', pick: pick({ text: 'x'.repeat(4001) }) }, /text/);
  rejects(
    { op: 'stage', pick: pick({ styles: Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`k${i}`, 'v'])) }) },
    /styles/,
  );
  assert.ok(
    validateRequest({
      op: 'stage',
      pick: pick({ html: '<p>', text: 't', styles: { color: 'red' }, image: { url: 'u', error: 'cors' } }),
    }),
  );
});

test('shotPng must be base64 with the PNG signature', () => {
  rejects({ op: 'stage', pick: pick({ shotPng: Buffer.from('GIF89a......').toString('base64') }) }, /not a PNG/);
  rejects({ op: 'stage', pick: pick({ shotPng: '***' }) }, /base64/);
});

test('error texts never echo the offending value', () => {
  try {
    validateRequest(send({ pickId: 'SECRET-VALUE' }));
  } catch (err) {
    assert.ok(!err.message.includes('SECRET-VALUE'));
  }
});

const B64 = (n) => 'A'.repeat(n);
const okImage = { url: 'https://e.com/a.png', mime: 'image/png', base64: 'AAAA' };

test('image shapes: {url, mime, base64} or {url, error}', () => {
  assert.ok(validateRequest({ op: 'stage', pick: pick({ image: okImage }) }));
  assert.ok(validateRequest({ op: 'stage', pick: pick({ image: { url: 'u', error: 'blocked' } }) }));
  rejects({ op: 'stage', pick: pick({ image: 'x' }) }, /image must be an object/);
  rejects({ op: 'stage', pick: pick({ image: { mime: 'image/png', base64: 'AAAA' } }) }, /url/);
  rejects({ op: 'stage', pick: pick({ image: { url: 'u', base64: 'AAAA' } }) }, /mime/);
  rejects({ op: 'stage', pick: pick({ image: { url: 'u', mime: 'image/png' } }) }, /base64/);
  rejects({ op: 'stage', pick: pick({ image: { ...okImage, mime: 'image/png\x1b[201~' } }) }, /mime/);
  rejects({ op: 'stage', pick: pick({ image: { ...okImage, base64: '***' } }) }, /not base64/);
  rejects({ op: 'stage', pick: pick({ image: { url: 'x'.repeat(4097), error: 'e' } }) }, /url/);
  rejects({ op: 'stage', pick: pick({ image: { url: 'u', error: 'x'.repeat(301) } }) }, /error/);
});

test('image: 10 MB decoded cap, html, text and styles limits', () => {
  const tenMb = (10 * 1024 * 1024 * 4) / 3;
  assert.ok(
    validateRequest({ op: 'stage', pick: pick({ image: { ...okImage, base64: B64(Math.floor(tenMb / 4) * 4) } }) }),
  );
  rejects({ op: 'stage', pick: pick({ image: { ...okImage, base64: B64(Math.ceil(tenMb / 4) * 4 + 4) } }) }, /10 MB/);
  rejects({ op: 'stage', pick: pick({ image: { ...okImage, base64: B64(14_000_001) } }) }, /longer/);
  assert.ok(validateRequest({ op: 'stage', pick: pick({ html: 'x'.repeat(60000), text: 'x'.repeat(4000) }) }));
  const keys = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 'v']));
  assert.ok(validateRequest({ op: 'stage', pick: pick({ styles: keys(40) }) }));
  rejects({ op: 'stage', pick: pick({ styles: keys(41) }) }, /styles/);
  rejects({ op: 'stage', pick: pick({ styles: [] }) }, /styles/);
});

test('retentionDays: whole number 1 to 30, or absent', () => {
  for (const ok of [1, 7, 30]) assert.ok(validateRequest({ op: 'ping', retentionDays: ok }));
  assert.ok(validateRequest({ op: 'ping' }));
  for (const bad of [0, 31, 1.5, '7', null, -1, Number.NaN]) {
    rejects({ op: 'ping', retentionDays: bad }, /retentionDays must be a whole number from 1 to 30/);
  }
});

test('att-f: attach and detach are validated', () => {
  const ok = { op: 'attach', pickId: ID, name: 'a.png', base64: PNG };
  assert.equal(validateRequest(ok), ok);
  assert.throws(() => validateRequest({ ...ok, pickId: 'bad' }), /pickId is invalid/);
  assert.throws(() => validateRequest({ ...ok, name: '' }), /name is empty/);
  assert.throws(() => validateRequest({ ...ok, name: 'a'.repeat(256) }), /name is longer than 255/);
  assert.throws(() => validateRequest({ ...ok, base64: 'a'.repeat(14_000_001) }), /longer than 14000000/);
  assert.throws(() => validateRequest({ ...ok, base64: 'a'.repeat(13_999_996) }), /larger than 10 MB/);
  assert.throws(() => validateRequest({ ...ok, base64: 'not base64!' }), /not base64/);
  const d = { op: 'detach', pickId: ID, file: '1-a.png' };
  assert.equal(validateRequest(d), d);
  for (const file of ['6-a.png', '0-a.png', '1-', '../x', '1-a/b', `1-${'a'.repeat(81)}`, 5, undefined])
    assert.throws(() => validateRequest({ ...d, file }), /file is invalid/, String(file));
});

const canvas = (over = {}) => ({
  width: 800,
  height: 400,
  cssWidth: 400,
  cssHeight: 200,
  dpr: 2,
  box: { x: 1, y: 2, width: 3, height: 4 },
  ...over,
});

test('regionSource and canvas rules', () => {
  assert.ok(validateRequest({ op: 'stage', pick: pick({ region: true, regionSource: 'smart', canvas: canvas() }) }));
  assert.ok(validateRequest({ op: 'stage', pick: pick({ region: true, regionSource: 'drag' }) }));
  rejects({ op: 'stage', pick: pick({ regionSource: 'auto' }) }, /pick\.regionSource is invalid/);
  for (const bad of [
    canvas({ width: 0 }),
    canvas({ width: 65537 }),
    canvas({ height: 1.5 }),
    canvas({ cssWidth: 0 }),
    canvas({ dpr: Number.NaN }),
    canvas({ box: { x: 1, y: 2, width: 3 } }),
    canvas({ box: { x: 1, y: 2, width: 3, height: Number.POSITIVE_INFINITY } }),
    'canvas',
  ])
    rejects({ op: 'stage', pick: pick({ canvas: bad }) }, /pick\.canvas is invalid/);
});

const NS = { kind: 'new-session', cwd: '/tmp' };
const HOSTILE = ['opus; rm -rf ~', '--dangerously-skip-permissions', '\x1b[201~', 'OPUS', '', 7, null];

test('opt-b: every listed model and effort is accepted on a new session', () => {
  for (const model of MODELS) validateRequest(send({ target: { ...NS, model } }));
  for (const effort of EFFORTS) validateRequest(send({ target: { ...NS, effort } }));
  validateRequest(send({ target: { ...NS, model: 'sonnet', effort: 'low' } }));
});

test('opt-b: unknown model, unknown effort, and model on a rex-pane are refused with the exact texts', () => {
  for (const bad of HOSTILE) {
    assert.throws(
      () => validateRequest(send({ target: { ...NS, model: bad } })),
      /^Error: target\.model is not supported$/,
    );
    assert.throws(
      () => validateRequest(send({ target: { ...NS, effort: bad } })),
      /^Error: target\.effort is not supported$/,
    );
  }
  const pane = { kind: 'rex-pane', blockId: BLOCK, sessionId: SESSION };
  assert.throws(
    () => validateRequest(send({ target: { ...pane, model: 'opus' } })),
    /^Error: target\.model is only for a new session$/,
  );
  assert.throws(
    () => validateRequest(send({ target: { ...pane, effort: 'low' } })),
    /^Error: target\.effort is only for a new session$/,
  );
  assert.throws(
    () => validateRequest(send({ target: { ...pane, model: 'x' } })),
    /^Error: target\.model is not supported$/,
  );
});

test('opt-b: the extension lists, the bridge lists and the prompt.html options are the same', async () => {
  const { readFileSync } = await import('node:fs');
  const { createRequire } = await import('node:module');
  const ext = createRequire(import.meta.url)('../../extension/lib/targets.js');
  assert.deepEqual(ext.MODELS, MODELS);
  assert.deepEqual(ext.EFFORTS, EFFORTS);
  const html = readFileSync(new URL('../../extension/prompt.html', import.meta.url), 'utf8');
  const opts = (id) =>
    [
      ...html
        .match(new RegExp(`<select id="${id}"[^>]*>([\\s\\S]*?)</select>`))[1]
        .matchAll(/<option(?: value="")?>([^<]*)</g),
    ].map((m) => m[1]);
  assert.deepEqual(opts('model'), ['Model: default', ...MODELS]);
  assert.deepEqual(opts('effort'), ['Effort: default', ...EFFORTS]);
});

test('inv-d: a scene string holding a tag character or a soft hyphen is refused', () => {
  for (const node of ['a\u{E0041}', 'a\u00AD'])
    rejects({ op: 'stage', pick: pick({ scene: { lib: 'konva', node } }) }, /pick\.scene is invalid/);
});

test('cwd-a: a mod, rex-pane or desktop target with a cwd that is not a string is refused', () => {
  const MOD = '1bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48';
  for (const t of [
    { kind: 'mod', modId: MOD },
    { kind: 'rex-pane', blockId: BLOCK, sessionId: SESSION },
    { kind: 'desktop' },
  ])
    rejects(send({ target: { ...t, cwd: 5 } }), /cwd must be a string/);
});

test('sr6-styles: pick.styles refuses non-string or oversized values and keys', () => {
  rejects({ op: 'stage', pick: pick({ styles: { color: 123 } }) }, /pick\.styles values must be strings/);
  rejects({ op: 'stage', pick: pick({ styles: { color: 'x'.repeat(1001) } }) }, /pick\.styles values must be strings/);
  rejects({ op: 'stage', pick: pick({ styles: { ['k'.repeat(101)]: 'red' } }) }, /pick\.styles values must be strings/);
});

test('ts-j: target.terminal must be a listed id and only for a new session, with the exact texts', () => {
  const ns = (terminal) => send({ target: { kind: 'new-session', cwd: '/tmp', terminal } });
  validateRequest(ns('iterm2'));
  validateRequest(ns('tmux'));
  rejects(ns('bogus'), /target\.terminal is not supported/);
  rejects(ns(123), /target\.terminal is not supported/);
  rejects(send({ target: { kind: 'desktop', terminal: 'terminal' } }), /target\.terminal is only for a new session/);
  rejects(
    send({ target: { kind: 'rex-pane', blockId: BLOCK, sessionId: SESSION, terminal: 'rex' } }),
    /target\.terminal is only for a new session/,
  );
});

test('ext-b-val: target.mode must be copy or link and only for Claude desktop', () => {
  validateRequest(send({ target: { kind: 'desktop', mode: 'copy' } }));
  validateRequest(send({ target: { kind: 'desktop', mode: 'link' } }));
  rejects(send({ target: { kind: 'desktop', mode: 'resume' } }), /target\.mode is not supported/);
  rejects(send({ target: { kind: 'desktop', mode: 7 } }), /target\.mode is not supported/);
  rejects(
    send({ target: { kind: 'new-session', cwd: '/tmp', mode: 'link' } }),
    /target\.mode is only for Claude desktop/,
  );
  rejects(
    send({ target: { kind: 'rex-pane', blockId: BLOCK, sessionId: SESSION, mode: 'copy' } }),
    /target\.mode is only for Claude desktop/,
  );
});

test('ag-val: target.agent validates per-agent model and effort allowlists', () => {
  validateRequest(
    send({ target: { kind: 'new-session', cwd: '/tmp', agent: 'codex', model: 'gpt-5.3-codex', effort: 'xhigh' } }),
  );
  validateRequest(
    send({ target: { kind: 'new-session', cwd: '/tmp', agent: 'agy', model: 'gemini-4-neon-high', effort: 'max' } }),
  );
  rejects(
    send({ target: { kind: 'new-session', cwd: '/tmp', agent: 'codex', model: 'sonnet' } }),
    /target\.model is not supported/,
  );
  rejects(
    send({ target: { kind: 'new-session', cwd: '/tmp', agent: 'codex', effort: 'max' } }),
    /target\.effort is not supported/,
  );
  rejects(send({ target: { kind: 'new-session', cwd: '/tmp', agent: 'unknown' } }), /target\.agent is not supported/);
  rejects(send({ target: { kind: 'desktop', agent: 'codex' } }), /target\.agent is only for a new session/);
});
