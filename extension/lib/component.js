(() => {
  // Pure: the result of the MAIN-world framework inspector (component-main.js) is page data and may be hostile.
  // cleanComponent copies out only what the allowlist names, from plain data properties, normalizes dev-server paths,
  // drops sensitive prop keys/values, cuts strings and rejects control characters.
  // bridge/validate.mjs repeats these rules; tests/unit/component.test.mjs keeps the two in step.

  const FRAMEWORKS = ['react', 'vue', 'svelte', 'angular', 'astro'];
  const MAX_NAME = 120;
  const MAX_FILE = 300;
  const MAX_STACK = 8;
  const MAX_PROPS = 10;
  const MAX_PROP_KEY = 60;
  const MAX_PROP_VAL = 80;
  const MAX_LINE = 1e7;
  const MAX_COL = 1e6;

  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
  const CONTROL = /[\x00-\x1F\x7F-\x9F]/;
  // The bridge's INVISIBLE (bridge/message.mjs); tests/unit/component.test.mjs checks they are the same.
  const INVISIBLE =
    // biome-ignore lint/suspicious/noMisleadingCharacterClass: every listed code point is removed on its own
    /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]/gu;

  const SENSITIVE_PROP =
    /(?:password|passwd|secret|token|authorization|cookie|credential|jwt|bearer|api[_-]?key|access[_-]?key|private[_-]?key|session[_-]?id|ssn|credit[_-]?card|card[_-]?number|cvv|email|phone)/i;
  const SECRET_VAL =
    /^(?:eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|Bearer\s+\S{8,}|(?:sk|pk|ghp|gho|ghu|ghs|xox[baprs])[-_][A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,})/;

  function own(obj, key) {
    const d = Object.getOwnPropertyDescriptor(obj, key);
    return d && 'value' in d ? d.value : undefined;
  }

  function isPlain(raw) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
    const proto = Object.getPrototypeOf(raw);
    return proto === Object.prototype || proto === null;
  }

  function cleanStr(v, max) {
    if (typeof v !== 'string') return null;
    const s = v
      .slice(0, max)
      .replace(INVISIBLE, '')
      .replace(/[\t\n\r\u2028\u2029]+/g, ' ')
      .trim();
    if (CONTROL.test(s)) return null;
    return s;
  }

  // Turns Vite, Webpack, Next.js, Turbopack, RSC and file:// URLs into clean repo-relative or local paths.
  function normalizeSourceFile(raw) {
    if (typeof raw !== 'string') return '';
    let s = raw.trim();
    if (!s) return '';
    s = s.replace(/^webpack-internal:\/\/\/(?:\([^)]+\)\/)?\.?\//i, '');
    s = s.replace(/^webpack:\/\/[^/]*\/\.?\//i, '');
    s = s.replace(/^rsc:\/\/React\/[^/]+\//i, '');
    s = s.replace(/^turbopack:\/\/\/\[project\]\//i, '');
    s = s.replace(/^file:\/\//i, '');
    s = s.replace(/^https?:\/\/[^/]+\//i, '');
    s = s.replace(/^\/@fs(?=\/)/i, '');
    s = s.replace(/[?#].*$/, '');
    s = s.replace(/^\.\//, '');
    return s;
  }

  function cleanPosInt(v, max) {
    if (v === undefined) return undefined;
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    const n = Math.round(v);
    return n >= 1 && n <= max ? n : null;
  }

  function cleanFrame(raw) {
    if (!isPlain(raw)) return null;
    const name = cleanStr(own(raw, 'name'), MAX_NAME);
    if (!name) return null;
    const out = { name };
    const rawFile = own(raw, 'file');
    if (rawFile !== undefined) {
      if (typeof rawFile !== 'string') return null;
      const file = cleanStr(normalizeSourceFile(rawFile), MAX_FILE);
      if (file === null) return null;
      if (file) out.file = file;
    }
    const line = cleanPosInt(own(raw, 'line'), MAX_LINE);
    if (line === null) return null;
    if (line !== undefined) out.line = line;
    const col = cleanPosInt(own(raw, 'col'), MAX_COL);
    if (col === null) return null;
    if (col !== undefined) out.col = col;
    return out;
  }

  function cleanProps(raw) {
    if (!isPlain(raw)) return null;
    const out = {};
    let count = 0;
    for (const k of Object.keys(raw)) {
      if (count >= MAX_PROPS) break;
      const key = cleanStr(k, MAX_PROP_KEY);
      if (!key) return null;
      if (SENSITIVE_PROP.test(key)) continue;
      const v = own(raw, k);
      if (v === undefined) continue;
      const val = cleanStr(v, MAX_PROP_VAL);
      if (val === null) return null;
      if (!val || SECRET_VAL.test(val)) continue;
      out[key] = val;
      count++;
    }
    return count ? out : undefined;
  }

  function cleanComponent(raw) {
    try {
      if (!isPlain(raw)) return undefined;
      const framework = own(raw, 'framework');
      if (typeof framework !== 'string' || !FRAMEWORKS.includes(framework)) return undefined;
      const base = cleanFrame(raw);
      if (!base) return undefined;
      const out = { framework, ...base };
      const rawStack = own(raw, 'stack');
      if (rawStack !== undefined) {
        if (!Array.isArray(rawStack)) return undefined;
        const stack = [];
        for (const item of rawStack.slice(0, MAX_STACK)) {
          const entry = cleanFrame(item);
          if (!entry) return undefined;
          stack.push(entry);
        }
        if (stack.length) out.stack = stack;
      }
      const rawProps = own(raw, 'props');
      if (rawProps !== undefined) {
        const props = cleanProps(rawProps);
        if (props === null) return undefined;
        if (props) out.props = props;
      }
      return out;
    } catch {
      return undefined;
    }
  }

  const api = { cleanComponent, normalizeSourceFile, FRAMEWORKS, SENSITIVE_PROP, INVISIBLE };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.P2C = Object.assign(globalThis.P2C || {}, api);
})();
