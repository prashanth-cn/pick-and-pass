(() => {
  // CSS selector for an element and its inverse. Prefers stable attributes, then a short path.

  // Rejects generated-looking values: long, digit runs, CSS-in-JS prefixes, module-hash suffixes, pseudo syntax.
  function stable(v) {
    return (
      typeof v === 'string' &&
      v.length > 0 &&
      v.length <= 40 &&
      !/\d{3,}/.test(v) &&
      !/^(css|sc|jss|emotion|tw)-/.test(v) &&
      !/__[A-Za-z0-9]{5}$/.test(v) &&
      !v.includes(':')
    );
  }

  const quote = (v) => `"${CSS.escape(v)}"`;

  function candidates(el) {
    const out = [];
    if (stable(el.id)) out.push(`#${CSS.escape(el.id)}`);
    for (const attr of ['data-testid', 'data-test', 'data-cy']) {
      const v = el.getAttribute(attr);
      if (stable(v)) out.push(`[${attr}=${quote(v)}]`);
    }
    const name = el.getAttribute('name');
    if (stable(name)) out.push(`${el.localName}[name=${quote(name)}]`);
    const label = el.getAttribute('aria-label');
    if (stable(label)) out.push(`[aria-label=${quote(label)}]`);
    return out;
  }

  function segment(el) {
    let seg = el.localName;
    for (const c of [...el.classList].filter(stable).slice(0, 2)) seg += `.${CSS.escape(c)}`;
    const parent = el.parentNode;
    if (parent?.children) {
      const same = [...parent.children].filter((s) => s !== el && s.matches(seg));
      if (same.length) {
        const index = [...parent.children].filter((s) => s.localName === el.localName).indexOf(el) + 1;
        seg += `:nth-of-type(${index})`;
      }
    }
    return seg;
  }

  // The selector of el inside its own root (document or shadow root).
  function pathInRoot(el) {
    const root = el.getRootNode();
    const unique = (sel) => root.querySelectorAll(sel).length === 1;
    const segments = [];
    for (let cur = el; cur?.nodeType === 1; cur = cur.parentElement) {
      const hit = candidates(cur).find(unique);
      if (hit) return [hit, ...segments].join(' > ');
      segments.unshift(segment(cur));
      const path = segments.join(' > ');
      if (root.querySelector(path) === el && unique(path)) return path;
      if (cur === (root.ownerDocument ?? root).body) break;
    }
    return segments.join(' > ');
  }

  // Inside an open shadow root: the host's selector, ' >>> ', the path in that root (nested roots chain further).
  // CSS.escape escapes spaces and '>', so ' >>> ' never occurs inside a part.
  function cssSelector(el) {
    const root = el.getRootNode();
    const path = pathInRoot(el);
    return root.host ? `${cssSelector(root.host)} >>> ${path}` : path;
  }

  // The inverse of cssSelector: each part is looked up in the previous host's open shadow root.
  function resolveSelector(sel, doc = document) {
    try {
      let root = doc;
      let el = null;
      for (const part of sel.split(' >>> ')) {
        if (!root) return null;
        el = root.querySelector(part);
        root = el?.shadowRoot;
      }
      return el;
    } catch {
      return null;
    }
  }

  const api = { cssSelector, resolveSelector, stable };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.P2C = Object.assign(globalThis.P2C || {}, api);
})();
