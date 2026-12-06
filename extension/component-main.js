// Runs in the page's MAIN world (chrome.scripting.executeScript with func: p2cComponent). It has no closure,
// receives only the picked selector, optional same-origin frame selectors and fallback point/rect, and returns plain
// data or null. Everything it reads belongs to the page and is hostile: the service worker cleans it (lib/component.js)
// and the bridge validates it again. It never sees the prompt and holds no extension API or message channel.
function p2cComponent(selector, frameSelectors, at) {
  try {
    const MAX_NAME = 120;
    const MAX_FILE = 300;
    const MAX_STACK = 8;
    const MAX_PROPS = 10;
    const MAX_PROP_VAL = 80;

    const own = (obj, key) => {
      if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
      const d = Object.getOwnPropertyDescriptor(obj, key);
      return d && 'value' in d ? d.value : undefined;
    };
    const clip = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : undefined);
    const posInt = (v, max) => {
      if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
      const n = Math.round(v);
      return n >= 1 && n <= max ? n : undefined;
    };
    const attempt = (fn) => {
      try {
        return fn();
      } catch {
        return null;
      }
    };

    const SENSITIVE =
      /(?:password|passwd|secret|token|authorization|cookie|credential|jwt|bearer|api[_-]?key|access[_-]?key|private[_-]?key|session[_-]?id|ssn|credit[_-]?card|card[_-]?number|cvv|email|phone)/i;
    const SECRET_VAL =
      /^(?:eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|Bearer\s+\S{8,}|(?:sk|pk|ghp|gho|ghu|ghs|xox[baprs])[-_][A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,})/;

    const summarizeProps = (raw) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
      const out = {};
      let n = 0;
      const keys = Object.keys(raw);
      for (let i = 0; i < keys.length && n < MAX_PROPS; i++) {
        const k = keys[i];
        if (!k || k.length > 60 || k === 'children' || k === 'key' || k === 'ref' || k.startsWith('__')) continue;
        if (SENSITIVE.test(k)) continue;
        const v = own(raw, k);
        if (v === undefined || v === null) continue;
        let val;
        if (typeof v === 'string') {
          const s = v.slice(0, MAX_PROP_VAL).trim();
          if (!s || SECRET_VAL.test(s)) continue;
          val = s;
        } else if (typeof v === 'number') {
          if (!Number.isFinite(v)) continue;
          val = String(v);
        } else if (typeof v === 'boolean') {
          val = String(v);
        } else if (typeof v === 'function') {
          val = '[Function]';
        } else if (Array.isArray(v)) {
          val = `[Array(${v.length})]`;
        } else if (typeof v === 'object') {
          val = own(v, '$$typeof') ? '[Element]' : '[Object]';
        }
        if (val) {
          out[k] = val;
          n++;
        }
      }
      return n ? out : undefined;
    };

    const queryDeep = (root, sel) => {
      if (!root || typeof sel !== 'string' || !sel) return null;
      const parts = sel.split(' >>> ');
      let cur = root;
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i].trim();
        if (!part || typeof cur?.querySelector !== 'function') return null;
        const found = cur.querySelector(part);
        if (!found) return null;
        if (i === parts.length - 1) return found;
        cur = found.shadowRoot;
        if (!cur) return null;
      }
      return null;
    };

    const resolveTarget = () => {
      let doc = document;
      if (Array.isArray(frameSelectors) && frameSelectors.length) {
        for (let i = 0; i < Math.min(frameSelectors.length, 3); i++) {
          const frame = queryDeep(doc, frameSelectors[i]);
          const next = frame?.contentDocument;
          if (!next) return null;
          doc = next;
        }
      }
      const bySel = attempt(() => queryDeep(doc, selector));
      if (bySel) return bySel;
      if (!frameSelectors?.length && at && typeof at.x === 'number' && typeof at.y === 'number') {
        const r = at.rect;
        if (r && !(at.x >= r.x && at.x <= r.x + r.width && at.y >= r.y && at.y <= r.y + r.height)) return null;
        return document.elementFromPoint(at.x, at.y);
      }
      return null;
    };

    const el = resolveTarget();
    if (!el) return null;

    const baseFromFile = (file, extRe) => {
      if (typeof file !== 'string' || !file) return undefined;
      const clean = file.replace(/[?#].*$/, '');
      const last = clean.split('/').pop() || '';
      const stem = last.replace(extRe, '');
      return clip(stem, MAX_NAME);
    };

    // React 18 (_debugSource) and React 19 (_debugStack) fiber inspection.
    const reactAdapter = () => {
      let fiber = null;
      let node = el;
      for (let hop = 0; node && hop < 8 && !fiber; hop++, node = node.parentElement) {
        const keys = Object.keys(node);
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          if (k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')) {
            fiber = own(node, k);
            break;
          }
        }
      }
      if (!fiber || typeof fiber !== 'object') return null;

      const reactTypeName = (t) => {
        if (!t || typeof t === 'string') return undefined;
        if (typeof t === 'function') return clip(own(t, 'displayName') || own(t, 'name'), MAX_NAME);
        if (typeof t === 'object') {
          const direct = clip(own(t, 'displayName'), MAX_NAME);
          if (direct) return direct;
          const render = own(t, 'render');
          if (typeof render === 'function') return clip(own(render, 'displayName') || own(render, 'name'), MAX_NAME);
          const inner = own(t, 'type');
          if (inner && inner !== t) return reactTypeName(inner);
        }
        return undefined;
      };

      const REACT_INTERNAL =
        /(?:node_modules\/(?:react|react-dom|scheduler)|react-dom\.development|react\.development|jsx-dev-runtime|jsx-runtime|react-reconciler)/i;

      const parseDebugStack = (stackStr) => {
        if (typeof stackStr !== 'string' || !stackStr) return null;
        const lines = stackStr.split('\n');
        for (let i = 0; i < Math.min(lines.length, 25); i++) {
          const line = lines[i].trim();
          if (!line || line === 'Error' || line.startsWith('Error:')) continue;
          const m =
            line.match(/^at\s+.+?\s+\(([^\s]+):(\d+):(\d+)\)$/) ||
            line.match(/^at\s+([^\s()]+):(\d+):(\d+)$/) ||
            line.match(/@([^\s@]+):(\d+):(\d+)$/);
          if (!m) continue;
          const file = m[1];
          if (!file || REACT_INTERNAL.test(file) || file.startsWith('node:') || file === '<anonymous>') continue;
          const ln = posInt(Number(m[2]), 1e7);
          const col = posInt(Number(m[3]), 1e6);
          const out = { file: clip(file, MAX_FILE) };
          if (ln) out.line = ln;
          if (col) out.col = col;
          return out.file ? out : null;
        }
        return null;
      };

      const fiberSource = (f) => {
        const src = own(f, '_debugSource');
        if (src && typeof src === 'object') {
          const file = clip(own(src, 'fileName'), MAX_FILE);
          if (file) {
            const out = { file };
            const ln = posInt(own(src, 'lineNumber'), 1e7);
            const col = posInt(own(src, 'columnNumber'), 1e6);
            if (ln) out.line = ln;
            if (col) out.col = col;
            return out;
          }
        }
        const dbgStack = own(f, '_debugStack');
        if (dbgStack && typeof dbgStack === 'object') {
          const parsed = parseDebugStack(own(dbgStack, 'stack'));
          if (parsed) return parsed;
        }
        return null;
      };

      // Walk owner chain when present (render call chain), falling back to return chain (works in production builds).
      const stack = [];
      let firstFiber = null;
      const seen = new Set();
      let cur = fiber;
      let hostSource = fiberSource(fiber);
      for (let hops = 0; cur && typeof cur === 'object' && hops < 40 && stack.length < MAX_STACK; hops++) {
        if (seen.has(cur)) break;
        seen.add(cur);
        const type = own(cur, 'type');
        const name = reactTypeName(type);
        if (name && name !== 'Fragment' && name !== 'StrictMode' && name !== 'Suspense') {
          const src = fiberSource(cur) || (stack.length === 0 ? hostSource : null);
          const entry = { name };
          if (src?.file) entry.file = src.file;
          if (src?.line) entry.line = src.line;
          if (src?.col) entry.col = src.col;
          const prev = stack[stack.length - 1];
          if (!prev || prev.name !== entry.name || prev.file !== entry.file || prev.line !== entry.line) {
            stack.push(entry);
            if (!firstFiber) firstFiber = cur;
          }
        } else if (!hostSource) {
          hostSource = fiberSource(cur);
        }
        const owner = own(cur, '_debugOwner');
        cur = owner && typeof owner === 'object' && !seen.has(owner) ? owner : own(cur, 'return');
      }
      if (!stack.length) return null;
      const head = stack[0];
      const out = { framework: 'react', name: head.name };
      if (head.file) out.file = head.file;
      if (head.line) out.line = head.line;
      if (head.col) out.col = head.col;
      if (stack.length > 1) out.stack = stack;
      const props = firstFiber ? summarizeProps(own(firstFiber, 'memoizedProps')) : undefined;
      if (props) out.props = props;
      return out;
    };

    // Vue 3 (__vueParentComponent) and Vue 2 (__vue__).
    const vueAdapter = () => {
      let comp = null;
      let isVue2 = false;
      let node = el;
      for (let hop = 0; node && hop < 8 && !comp; hop++, node = node.parentElement) {
        const v3 = own(node, '__vueParentComponent');
        if (v3 && typeof v3 === 'object') {
          comp = v3;
          break;
        }
        const v2 = own(node, '__vue__');
        if (v2 && typeof v2 === 'object') {
          comp = v2;
          isVue2 = true;
          break;
        }
      }
      if (!comp) return null;

      const stack = [];
      let firstComp = null;
      const seen = new Set();
      let cur = comp;
      for (let hops = 0; cur && typeof cur === 'object' && hops < 24 && stack.length < MAX_STACK; hops++) {
        if (seen.has(cur)) break;
        seen.add(cur);
        const type = isVue2 ? own(cur, '$options') : own(cur, 'type');
        const file = type && typeof type === 'object' ? clip(own(type, '__file'), MAX_FILE) : undefined;
        const name =
          (type && typeof type === 'object'
            ? clip(own(type, 'name') || own(type, '__name') || own(type, '_componentTag'), MAX_NAME)
            : undefined) || baseFromFile(file, /\.vue$/i);
        if (name) {
          const entry = { name };
          if (file) entry.file = file;
          const prev = stack[stack.length - 1];
          if (!prev || prev.name !== entry.name || prev.file !== entry.file) {
            stack.push(entry);
            if (!firstComp) firstComp = cur;
          }
        }
        cur = isVue2 ? own(cur, '$parent') : own(cur, 'parent');
      }
      if (!stack.length) return null;
      const head = stack[0];
      const out = { framework: 'vue', name: head.name };
      if (head.file) out.file = head.file;
      if (stack.length > 1) out.stack = stack;
      const props = firstComp ? summarizeProps(own(firstComp, isVue2 ? '$props' : 'props')) : undefined;
      if (props) out.props = props;
      return out;
    };

    // Svelte 4 & 5 (__svelte_meta.loc).
    const svelteAdapter = () => {
      const stack = [];
      let node = el;
      for (let hop = 0; node && hop < 16 && stack.length < MAX_STACK; hop++, node = node.parentElement) {
        const meta = own(node, '__svelte_meta');
        const loc = meta && typeof meta === 'object' ? own(meta, 'loc') : undefined;
        if (!loc || typeof loc !== 'object') continue;
        const file = clip(own(loc, 'file'), MAX_FILE);
        if (!file) continue;
        const rawLine = own(loc, 'line');
        const rawChar = own(loc, 'char');
        // Svelte's __svelte_meta.loc.line and char are 0-based; convert to 1-based editor coordinates.
        const line =
          typeof rawLine === 'number' && Number.isFinite(rawLine) && rawLine >= 0
            ? posInt(rawLine + 1, 1e7)
            : undefined;
        const col =
          typeof rawChar === 'number' && Number.isFinite(rawChar) && rawChar >= 0
            ? posInt(rawChar + 1, 1e6)
            : undefined;
        const name = baseFromFile(file, /\.svelte$/i) || 'SvelteComponent';
        const entry = { name, file };
        if (line) entry.line = line;
        if (col) entry.col = col;
        const prev = stack[stack.length - 1];
        if (!prev || prev.file !== entry.file || prev.line !== entry.line) stack.push(entry);
      }
      if (!stack.length) return null;
      const head = stack[0];
      const out = { framework: 'svelte', name: head.name, file: head.file };
      if (head.line) out.line = head.line;
      if (head.col) out.col = head.col;
      if (stack.length > 1) out.stack = stack;
      return out;
    };

    // Angular dev mode (window.ng.getComponent / getOwningComponent).
    const angularAdapter = () => {
      const ng = own(window, 'ng');
      if (!ng || typeof ng !== 'object') return null;
      const getComp = own(ng, 'getComponent');
      const getOwn = own(ng, 'getOwningComponent');
      if (typeof getComp !== 'function' && typeof getOwn !== 'function') return null;
      const stack = [];
      const seen = new Set();
      let node = el;
      for (let hop = 0; node && hop < 12 && stack.length < MAX_STACK; hop++, node = node.parentElement) {
        const inst =
          (typeof getComp === 'function' ? attempt(() => getComp(node)) : null) ||
          (typeof getOwn === 'function' ? attempt(() => getOwn(node)) : null);
        if (!inst || typeof inst !== 'object' || seen.has(inst)) continue;
        seen.add(inst);
        const ctor = own(Object.getPrototypeOf(inst), 'constructor');
        const name = typeof ctor === 'function' ? clip(own(ctor, 'name'), MAX_NAME) : undefined;
        if (name && name !== 'Object' && name !== 'Function') stack.push({ name });
      }
      if (!stack.length) return null;
      const out = { framework: 'angular', name: stack[0].name };
      if (stack.length > 1) out.stack = stack;
      return out;
    };

    // Astro islands (<astro-island component-url="..." component-export="...">).
    const astroAdapter = () => {
      const stack = [];
      let island = typeof el.closest === 'function' ? el.closest('astro-island') : null;
      for (let hop = 0; island && hop < 8 && stack.length < MAX_STACK; hop++) {
        const file = clip(island.getAttribute?.('component-url') || '', MAX_FILE);
        const exp = clip(island.getAttribute?.('component-export') || '', MAX_NAME);
        const name = (exp && exp !== 'default' ? exp : undefined) || baseFromFile(file, /\.[a-z0-9]+$/i);
        if (name) {
          const entry = { name };
          if (file) entry.file = file;
          stack.push(entry);
        }
        island = island.parentElement?.closest?.('astro-island') || null;
      }
      if (!stack.length) return null;
      const head = stack[0];
      const out = { framework: 'astro', name: head.name };
      if (head.file) out.file = head.file;
      if (stack.length > 1) out.stack = stack;
      return out;
    };

    return (
      attempt(reactAdapter) ??
      attempt(vueAdapter) ??
      attempt(svelteAdapter) ??
      attempt(angularAdapter) ??
      attempt(astroAdapter)
    );
  } catch {
    return null;
  }
}
globalThis.p2cComponent = p2cComponent;
