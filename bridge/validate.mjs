import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { AGENT_IDS, agentById } from './agent-list.mjs';
import { INVISIBLE } from './message.mjs';
import { TERMINAL_IDS } from './terminal-list.mjs';

export const OPS = ['ping', 'stage', 'targets', 'send', 'discard', 'attach', 'detach', 'pick-folder'];
const ATTACH_FILE = /^[1-5]-[A-Za-z0-9._-]{1,80}$/;
export const MODELS = ['best', 'opus', 'sonnet', 'haiku', 'fable', 'opus[1m]', 'sonnet[1m]', 'opusplan'];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const DESKTOP_MODES = ['copy', 'link'];
export const KINDS = ['rex-pane', 'herdr-pane', 'new-session', 'desktop', 'mod', 'clipboard'];
const PICK_ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/;
const BLOCK_ID = /^block:[0-9a-f-]{36}$/;
const HERDR_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
const SESSION_ID = /^session:[0-9a-f-]{36}$/;
const MOD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const isPickId = (s) => typeof s === 'string' && PICK_ID.test(s);
export const isModId = (s) => typeof s === 'string' && MOD_ID.test(s);

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const decodedLength = (b64) => Math.floor((b64.length * 3) / 4);

function str(obj, key, max, { min = 0 } = {}) {
  const v = obj[key];
  if (typeof v !== 'string') throw new Error(`${key} must be a string`);
  if (v.length < min) throw new Error(`${key} is empty`);
  if (v.length > max) throw new Error(`${key} is longer than ${max} characters`);
  return v;
}

function validateTarget(t) {
  if (!isObject(t)) throw new Error('target must be an object');
  if (!KINDS.includes(t.kind)) throw new Error('target.kind is not supported');
  if (t.kind === 'rex-pane') {
    if (typeof t.blockId !== 'string' || !BLOCK_ID.test(t.blockId)) throw new Error('target.blockId is invalid');
  }
  if (t.kind === 'herdr-pane') {
    if (typeof t.herdrId !== 'string' || !HERDR_ID.test(t.herdrId)) throw new Error('target.herdrId is invalid');
  }
  if (t.kind === 'mod' && !isModId(t.modId)) throw new Error('target.modId is invalid');
  if (t.kind === 'rex-pane' || (t.kind === 'new-session' && t.sessionId !== undefined)) {
    if (typeof t.sessionId !== 'string' || !SESSION_ID.test(t.sessionId))
      throw new Error('target.sessionId is invalid');
  }
  if (t.kind === 'new-session') {
    str(t, 'cwd', 4096);
    const cwd = t.cwd === '~' || t.cwd.startsWith('~/') ? homedir() + t.cwd.slice(1) : t.cwd;
    if (!isAbsolute(cwd)) throw new Error('target.cwd must be an absolute path');
  }
  if (t.kind !== 'new-session' && t.cwd !== undefined) str(t, 'cwd', 4096);
  if (t.agent !== undefined) {
    if (typeof t.agent !== 'string' || !AGENT_IDS.includes(t.agent)) throw new Error('target.agent is not supported');
    if (t.kind !== 'new-session') throw new Error('target.agent is only for a new session');
  }
  const agentSpec = agentById(t.agent ?? 'claude');
  for (const [key, list] of [
    ['model', agentSpec.models],
    ['effort', agentSpec.efforts],
    ['terminal', TERMINAL_IDS],
  ]) {
    if (t[key] === undefined) continue;
    if (typeof t[key] !== 'string' || !list.includes(t[key])) throw new Error(`target.${key} is not supported`);
    if (t.kind !== 'new-session') throw new Error(`target.${key} is only for a new session`);
  }
  if (t.mode !== undefined) {
    if (typeof t.mode !== 'string' || !DESKTOP_MODES.includes(t.mode)) throw new Error('target.mode is not supported');
    if (t.kind !== 'desktop') throw new Error('target.mode is only for Claude desktop');
  }
  if (t.label !== undefined) str(t, 'label', 200);
}

function validateImage(image) {
  if (!isObject(image)) throw new Error('image must be an object');
  str(image, 'url', 4096);
  if ('error' in image) return str(image, 'error', 300);
  if (!/^[\w.+-]+\/[\w.+-]+$/.test(str(image, 'mime', 100))) throw new Error('image.mime is invalid');
  const b64 = str(image, 'base64', 14_000_000);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw new Error('image.base64 is not base64');
  if (decodedLength(b64) > 10 * 1024 * 1024) throw new Error('image is larger than 10 MB');
}

function validateFrame(f) {
  const ok =
    isObject(f) &&
    Array.isArray(f.selectors) &&
    f.selectors.length >= 1 &&
    f.selectors.length <= 3 &&
    f.selectors.every((s) => typeof s === 'string' && s.length <= 2000) &&
    typeof f.url === 'string' &&
    f.url.length <= 4096;
  if (!ok) throw new Error('pick.frame is invalid');
}

function validateCanvas(c) {
  const dim = (v) => Number.isInteger(v) && v >= 1 && v <= 65536;
  const pos = (v) => isNum(v) && v > 0;
  const ok =
    isObject(c) &&
    dim(c.width) &&
    dim(c.height) &&
    pos(c.cssWidth) &&
    pos(c.cssHeight) &&
    pos(c.dpr) &&
    isObject(c.box) &&
    ['x', 'y', 'width', 'height'].every((k) => isNum(c.box[k]));
  if (!ok) throw new Error('pick.canvas is invalid');
}

const SCENE = {
  chartjs: { str: ['chartType', 'dataset', 'label', 'value'], num: [], need: ['chartType'] },
  konva: { str: ['node'], num: [], need: ['node'] },
  lottie: { str: ['name'], num: ['frame', 'totalFrames'], need: ['frame', 'totalFrames'] },
  d3: { str: ['datum'], num: [], need: ['datum'] },
};
const CONTROL = new RegExp(`[\\x00-\\x1F\\x7F-\\x9F\\u2028\\u2029]|${INVISIBLE.source}`, 'u');

// The rules of extension/lib/scene.js cleanScene, applied strictly: its output passes, anything else is refused.
function validateScene(s) {
  const spec = isObject(s) && typeof s.lib === 'string' && Object.hasOwn(SCENE, s.lib) ? SCENE[s.lib] : null;
  const ok =
    spec &&
    Object.keys(s).every((k) => k === 'lib' || spec.str.includes(k) || spec.num.includes(k)) &&
    spec.need.every((k) => k in s) &&
    spec.str.every(
      (k) => !(k in s) || (typeof s[k] === 'string' && s[k].length >= 1 && s[k].length <= 200 && !CONTROL.test(s[k])),
    ) &&
    spec.num.every((k) => !(k in s) || (Number.isInteger(s[k]) && Math.abs(s[k]) <= 1e9));
  if (!ok) throw new Error('pick.scene is invalid');
}

const FRAMEWORKS = ['react', 'vue', 'svelte', 'angular', 'astro'];
const COMP_STR = (v, max) => typeof v === 'string' && v.length >= 1 && v.length <= max && !CONTROL.test(v);
const COMP_INT = (v, max) => Number.isInteger(v) && v >= 1 && v <= max;
const COMP_FRAME_KEYS = ['name', 'file', 'line', 'col'];
const COMP_TOP_KEYS = ['framework', 'name', 'file', 'line', 'col', 'stack', 'props'];

function validCompFrame(f, allowedKeys) {
  return (
    isObject(f) &&
    Object.keys(f).every((k) => allowedKeys.includes(k)) &&
    COMP_STR(f.name, 120) &&
    (!('file' in f) || COMP_STR(f.file, 300)) &&
    (!('line' in f) || COMP_INT(f.line, 1e7)) &&
    (!('col' in f) || COMP_INT(f.col, 1e6))
  );
}

// The rules of extension/lib/component.js cleanComponent, applied strictly: its output passes, anything else is refused.
function validateComponent(c) {
  if (!isObject(c)) throw new Error('pick.component is invalid');
  const stackOk =
    !('stack' in c) ||
    (Array.isArray(c.stack) &&
      c.stack.length >= 1 &&
      c.stack.length <= 8 &&
      c.stack.every((f) => validCompFrame(f, COMP_FRAME_KEYS)));
  const propsOk =
    !('props' in c) ||
    (isObject(c.props) &&
      Object.keys(c.props).length >= 1 &&
      Object.keys(c.props).length <= 10 &&
      Object.entries(c.props).every(([k, v]) => COMP_STR(k, 60) && COMP_STR(v, 80)));
  const ok =
    typeof c.framework === 'string' &&
    FRAMEWORKS.includes(c.framework) &&
    validCompFrame(c, COMP_TOP_KEYS) &&
    stackOk &&
    propsOk;
  if (!ok) throw new Error('pick.component is invalid');
}

function validatePick(p) {
  if (!isObject(p)) throw new Error('pick must be an object');
  const url = str(p, 'url', 4096, { min: 1 });
  try {
    new URL(url);
  } catch {
    throw new Error('pick.url is not a valid URL');
  }
  str(p, 'selector', 2000);
  str(p, 'tag', 40);
  for (const [name, keys] of [
    ['rect', ['x', 'y', 'width', 'height']],
    ['viewport', ['width', 'height']],
  ]) {
    if (!isObject(p[name]) || !keys.every((k) => isNum(p[name][k])))
      throw new Error(`pick.${name} must hold finite numbers`);
  }
  if (!isNum(p.scale) || p.scale <= 0) throw new Error('pick.scale must be a number above 0');
  if (typeof p.clipped !== 'boolean') throw new Error('pick.clipped must be true or false');
  if (typeof p.region !== 'boolean') throw new Error('pick.region must be true or false');
  if (p.frame !== undefined) validateFrame(p.frame);
  if (p.regionSource !== undefined && !['drag', 'smart'].includes(p.regionSource))
    throw new Error('pick.regionSource is invalid');
  if (p.canvas !== undefined) validateCanvas(p.canvas);
  if (p.scene !== undefined) validateScene(p.scene);
  if (p.component !== undefined) validateComponent(p.component);
  const png = str(p, 'shotPng', 40_000_000, { min: 1 });
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(png)) throw new Error('pick.shotPng is not base64');
  if (!Buffer.from(png.slice(0, 12), 'base64').subarray(0, 8).equals(PNG)) throw new Error('pick.shotPng is not a PNG');
  if (p.html !== undefined) str(p, 'html', 60000);
  if (p.styles !== undefined) {
    if (!isObject(p.styles) || Object.keys(p.styles).length > 40) {
      throw new Error('pick.styles must be an object with at most 40 keys');
    }
    for (const [k, v] of Object.entries(p.styles)) {
      if (k.length > 100 || typeof v !== 'string' || v.length > 1000) {
        throw new Error('pick.styles values must be strings');
      }
    }
  }
  if (p.text !== undefined) str(p, 'text', 4000);
  if (p.image !== undefined) validateImage(p.image);
}

// Returns req when valid; throws Error with a plain reason (never the offending value).
export function validateRequest(req) {
  if (!isObject(req)) throw new Error('request must be an object');
  if (!OPS.includes(req.op)) throw new Error('unknown op');
  if (
    req.retentionDays !== undefined &&
    !(Number.isInteger(req.retentionDays) && req.retentionDays >= 1 && req.retentionDays <= 30)
  )
    throw new Error('retentionDays must be a whole number from 1 to 30');
  if (req.op === 'stage') validatePick(req.pick);
  if (req.op === 'send' || req.op === 'discard' || req.op === 'attach' || req.op === 'detach') {
    if (!isPickId(req.pickId)) throw new Error('pickId is invalid');
  }
  if (req.op === 'attach') {
    str(req, 'name', 255, { min: 1 });
    const b64 = str(req, 'base64', 14_000_000);
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw new Error('base64 is not base64');
    if (decodedLength(b64) > 10 * 1024 * 1024) throw new Error('file is larger than 10 MB');
  }
  if (req.op === 'detach') {
    if (typeof req.file !== 'string' || !ATTACH_FILE.test(req.file)) throw new Error('file is invalid');
  }
  if (req.op === 'send') {
    str(req, 'prompt', 20000, { min: 1 });
    validateTarget(req.target);
    if (typeof req.submit !== 'boolean') throw new Error('submit must be true or false');
  }
  return req;
}
