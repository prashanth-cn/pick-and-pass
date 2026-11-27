(() => {
  // Pure: the result of the MAIN-world adapter (scene-main.js) is page data and may be hostile. cleanScene copies out
  // only what the allowlist names, from plain data properties, cuts strings and drops anything else.
  // bridge/validate.mjs repeats these rules; tests/unit/scene.test.mjs keeps the two in step.

  const MAX = 200;
  const LIMIT = 1e9;
  const SPEC = {
    chartjs: { str: ['chartType', 'dataset', 'label', 'value'], num: [], need: ['chartType'] },
    konva: { str: ['node'], num: [], need: ['node'] },
    lottie: { str: ['name'], num: ['frame', 'totalFrames'], need: ['frame', 'totalFrames'] },
    d3: { str: ['datum'], num: [], need: ['datum'] },
  };
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
  const CONTROL = /[\x00-\x1F\x7F-\x9F]/;
  // The bridge's INVISIBLE (bridge/message.mjs); tests/unit/scene.test.mjs checks they are the same.
  const INVISIBLE =
    // biome-ignore lint/suspicious/noMisleadingCharacterClass: every listed code point is removed on its own
    /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]/gu;

  // The value of an own data property (never a getter), or undefined.
  function own(obj, key) {
    const d = Object.getOwnPropertyDescriptor(obj, key);
    return d && 'value' in d ? d.value : undefined;
  }

  function cleanScene(raw) {
    try {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
      const proto = Object.getPrototypeOf(raw);
      if (proto !== Object.prototype && proto !== null) return undefined;
      const lib = own(raw, 'lib');
      if (typeof lib !== 'string' || !Object.hasOwn(SPEC, lib)) return undefined;
      const spec = SPEC[lib];
      const out = { lib };
      for (const key of spec.str) {
        const v = own(raw, key);
        if (v === undefined) continue;
        if (typeof v !== 'string') return undefined;
        // A line break or tab in a name is layout, not text; any other control character drops the scene.
        const s = v
          .slice(0, MAX)
          .replace(INVISIBLE, '')
          .replace(/[\t\n\r\u2028\u2029]+/g, ' ')
          .trim();
        if (CONTROL.test(s)) return undefined;
        if (s) out[key] = s;
      }
      for (const key of spec.num) {
        const v = own(raw, key);
        if (v === undefined) continue;
        if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > LIMIT) return undefined;
        out[key] = Math.round(v);
      }
      return spec.need.every((k) => k in out) ? out : undefined;
    } catch {
      return undefined;
    }
  }

  const api = { cleanScene, INVISIBLE };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.P2C = Object.assign(globalThis.P2C || {}, api);
})();
