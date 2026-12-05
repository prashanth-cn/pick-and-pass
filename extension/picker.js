// Content script, injected on demand by sw.js after lib/selector.js. Draws the overlay, follows the pointer,
// picks an element on click or Enter (ArrowUp/ArrowDown walk the tree, a drag with or without Shift picks a region),
// then shows the prompt iframe next to it.
(() => {
  if (window.__p2c) window.__p2c.cancel();

  const EVENTS = [
    'pointermove',
    'pointerdown',
    'pointerup',
    'pointercancel',
    'mousedown',
    'mouseup',
    'click',
    'keydown',
    'keyup',
  ];
  const PROMPT = {
    width: 432,
    minWidth: 340,
    maxWidth: 720,
    height: 236,
    minHeight: 224,
    maxAutoHeight: 356,
    maxHeight: 640,
    grip: 28,
    gap: 8,
  };
  const MIN_REGION = 8;
  const HINT = '  · drag to pick a region';
  const CANVAS_HINT = '  · click an object, or drag a region';
  const NOTE_MS = 2500;
  const MAX_WALK = 100000; // elements visited per look for shadow-root frames; a bigger page is cut off here
  const {
    cssSelector,
    trimHtml,
    pickStyles,
    imageSource,
    svgText,
    fetchImage,
    toBase64,
    placeNear,
    clampPos,
    anchorOf,
    fromAnchor,
    canvasBox,
  } = globalThis.P2C;
  const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

  const host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647';
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `.ring{position:fixed;display:none;box-sizing:border-box;border-radius:4px;pointer-events:none}
.tint{position:absolute;inset:0;border-radius:inherit;background:rgba(217,119,87,.12)}
.band{position:absolute;inset:0;border-radius:inherit;padding:2px;overflow:hidden;
  -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;
  mask:linear-gradient(#000 0 0) content-box exclude,linear-gradient(#000 0 0)}
.spin{position:absolute;left:50%;top:50%;width:var(--d);height:var(--d);transform:translate(-50%,-50%);
  background:conic-gradient(#d97757,#f2b591,#fbeee2,#f2b591,#d97757)}
.ring.live .spin{animation:p2c-spin 2.4s linear infinite}
.p2c-cue{position:fixed;inset:0;display:none;pointer-events:none;box-sizing:border-box;
  box-shadow:inset 0 0 14px rgba(217,119,87,.16)}
.p2c-cue .band{position:absolute;inset:0;padding:2.5px;overflow:hidden;
  -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;
  mask:linear-gradient(#000 0 0) content-box exclude,linear-gradient(#000 0 0)}
.p2c-cue .spin{position:absolute;left:50%;top:50%;width:var(--d);height:var(--d);transform:translate(-50%,-50%);
  background:conic-gradient(#d97757,#f4be9a,#fff0e4,#f4be9a,#d97757,#c86747,#d97757)}
.p2c-cue.live .spin{animation:p2c-spin 3.2s linear infinite}
@keyframes p2c-spin{to{transform:translate(-50%,-50%) rotate(1turn)}}
.p2c-dialog{position:fixed;display:flex;flex-direction:column;pointer-events:auto;border-radius:12px;color-scheme:light dark;
  --d-bg:#ffffff;--d-grip:#f8f8f9;--d-fg:#52525b;--d-line:rgba(15,23,42,.08);--d-border:rgba(15,23,42,.12);
  --d-pill:rgba(15,23,42,.18);--d-shadow:0 18px 42px -12px rgba(15,23,42,.24),0 4px 14px -2px rgba(15,23,42,.08);
  background:var(--d-bg);border:1px solid var(--d-border);box-shadow:var(--d-shadow);box-sizing:border-box;
  animation:p2c-enter 140ms cubic-bezier(.16,1,.3,1)}
@media (prefers-color-scheme:dark){.p2c-dialog{
  --d-bg:#161618;--d-grip:#1c1c1f;--d-fg:#a1a1aa;--d-line:rgba(255,255,255,.07);--d-border:rgba(255,255,255,.11);
  --d-pill:rgba(255,255,255,.22);--d-shadow:0 22px 48px -10px rgba(0,0,0,.68),0 6px 18px -4px rgba(0,0,0,.4)}}
.p2c-grip{position:relative;display:flex;align-items:center;gap:6px;height:${PROMPT.grip}px;box-sizing:border-box;
  padding:0 12px;cursor:grab;touch-action:none;user-select:none;color:var(--d-fg);background:var(--d-grip);
  border-radius:11px 11px 0 0;border-bottom:1px solid var(--d-line);
  font:500 11px/1 -apple-system,BlinkMacSystemFont,"Inter",system-ui,sans-serif;letter-spacing:.01em;flex:none}
.p2c-grip:focus-visible{outline:2px solid #d97757;outline-offset:-2px}
.p2c-dot{width:7px;height:7px;border-radius:50%;background:#d97757;flex:none;box-shadow:0 0 0 2px rgba(217,119,87,.2)}
.p2c-pill{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:28px;height:3px;border-radius:999px;background:var(--d-pill)}
.p2c-frame{width:100%;flex:1;min-height:0;border:0;display:block;border-radius:0 0 11px 11px;background:var(--d-bg);color-scheme:light dark}
.p2c-rz{position:absolute;z-index:2;touch-action:none;user-select:none}
.p2c-rz-e{top:${PROMPT.grip}px;right:-3px;bottom:14px;width:8px;cursor:ew-resize}
.p2c-rz-w{top:${PROMPT.grip}px;left:-3px;bottom:14px;width:8px;cursor:ew-resize}
.p2c-rz-s{left:14px;right:14px;bottom:-3px;height:8px;cursor:ns-resize}
.p2c-rz-sw{left:-3px;bottom:-3px;width:18px;height:18px;cursor:nesw-resize}
.p2c-rz-se{right:-3px;bottom:-3px;width:18px;height:18px;cursor:nwse-resize}
.p2c-rz-se::after{content:"";position:absolute;right:7px;bottom:7px;width:7px;height:7px;border-radius:0 0 2px 0;
  background:linear-gradient(135deg,transparent 35%,var(--d-pill) 35%,var(--d-pill) 48%,transparent 48%,transparent 68%,var(--d-pill) 68%,var(--d-pill) 81%,transparent 81%);
  opacity:.65;transition:opacity 120ms ease}
.p2c-rz-se:hover::after{opacity:1}
@keyframes p2c-enter{from{opacity:0;transform:scale(.985) translateY(3px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.ring.live .spin,.p2c-cue.live .spin{animation:none}.p2c-dialog{animation:none}}`;
  const cue = document.createElement('div');
  cue.className = 'p2c-cue';
  const cueBand = document.createElement('div');
  cueBand.className = 'band';
  const cueSpin = document.createElement('div');
  cueSpin.className = 'spin';
  cueBand.append(cueSpin);
  cue.append(cueBand);
  const outline = document.createElement('div');
  outline.className = 'ring';
  const tint = document.createElement('div');
  tint.className = 'tint';
  const band = document.createElement('div');
  band.className = 'band';
  const spin = document.createElement('div');
  spin.className = 'spin';
  band.append(spin);
  outline.append(tint, band);
  const label = document.createElement('div');
  label.style.cssText =
    'position:fixed;display:none;font:11px/1.4 ui-monospace,monospace;color:#fff;background:#d97757;padding:1px 5px;border-radius:3px;white-space:nowrap';
  // Four corner handles for the smart box. They show the resize cursor; hits are found by geometry (the page-level
  // listener sees events from a closed shadow root as coming from the host).
  const HANDLE = 10;
  const CORNERS = { nw: [0, 0], ne: [1, 0], sw: [0, 1], se: [1, 1] };
  const handles = Object.fromEntries(
    Object.keys(CORNERS).map((k) => {
      const d = document.createElement('div');
      d.style.cssText = `position:fixed;display:none;box-sizing:border-box;width:${HANDLE}px;height:${HANDLE}px;background:#fff;border:2px solid #d97757;border-radius:2px;pointer-events:auto;cursor:${k === 'nw' || k === 'se' ? 'nwse' : 'nesw'}-resize`;
      return [k, d];
    }),
  );
  shadow.append(style, cue, outline, label, ...Object.values(handles));
  document.documentElement.append(host);

  const savedCursor = document.documentElement.style.cursor;
  document.documentElement.style.cursor = 'crosshair';

  let picking = true;
  let current = null;
  let hoverEl = null; // the element the pointer was last over; a move onto another element resets the keyboard walk
  const stack = []; // the elements ArrowUp walked away from, newest last
  let drag = null; // {x, y}: where a drag (with or without Shift) picks a region from
  let region = null; // {x, y, width, height} (css px): the dragged rectangle, or the smart box
  let smart = null; // {token}: region is a smart box (the outlined object) that the probe's screenshot belongs to
  let adjust = null; // {mode: 'move' | 'nw' | 'ne' | 'sw' | 'se', x, y, from}: a drag on the smart box, from its rectangle
  let adjusted = false; // the pointer moved during that drag, so the click that follows must not pick
  let probing = false; // a probe is out: the overlay stays hidden so the screenshot is clean
  let note = ''; // a message shown in the label for NOTE_MS
  let noteTimer = 0;
  let frame = 0;
  let stopFollowing = () => {};
  let pickedToken; // the token of the pick this picker sent: a cancel names it, so it can only discard that pick
  let removed = false; // remove() ran: pick() may still be awaiting, and must then add nothing
  let nudge = () => {}; // moves the prompt box once it exists
  let resizeDialog = () => {}; // resizes the prompt box height once it exists
  let stopDialog = () => {};
  // iframe -> {div, key}: a transparent cover inside the overlay and the rect it was last written with. The pointer
  // over an iframe sends its events to the frame's own document, so the cover catches them and lets the iframe be
  // picked as one element.
  const covers = new Map();
  // Frames inside open shadow roots need a walk of the whole DOM, so the list is cached; a mutation anywhere in the
  // document or in a root the walk found marks it stale, and draw() (at most once per frame) walks again.
  let frames = [];
  let stale = true;
  const watched = new Set();
  const observer = new MutationObserver(() => {
    stale = true;
  });
  const FRAME_TAGS = new Set(['IFRAME', 'EMBED', 'OBJECT']);

  function findFrames() {
    const found = [];
    let budget = MAX_WALK;
    const walk = (root) => {
      if (!watched.has(root)) {
        watched.add(root);
        observer.observe(root, { childList: true, subtree: true });
      }
      const tree = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      for (let n = tree.nextNode(); n && budget-- > 0; n = tree.nextNode()) {
        if (FRAME_TAGS.has(n.tagName)) found.push(n);
        if (n.shadowRoot) walk(n.shadowRoot);
      }
    };
    walk(document);
    return found;
  }

  const motionOk = () => !matchMedia('(prefers-reduced-motion: reduce)').matches;

  function placeCue() {
    cue.style.setProperty('--d', `${Math.ceil(Math.hypot(innerWidth, innerHeight)) + 4}px`);
  }

  // Thin shimmering viewport border signaling that pick mode is active; hidden during capture and once the prompt opens.
  function setCue(on) {
    if (!on) {
      cue.style.display = 'none';
      cue.classList.remove('live');
      host.dataset.p2cCue = 'off';
      return;
    }
    placeCue();
    const live = motionOk();
    cue.style.display = 'block';
    cue.classList.toggle('live', live);
    host.dataset.p2cCue = live ? 'live' : 'still';
  }

  // 'static' (hover) or 'live' (the selection); a live ring stays still under reduced motion.
  function setGlow(state) {
    const live = state === 'live' && motionOk();
    outline.classList.toggle('live', live);
    host.dataset.p2cGlow = live ? 'live' : state === 'live' ? 'still' : 'static';
  }

  const firstElement = (e) => e.composedPath().find((n) => n instanceof Element) ?? null;

  function syncCovers() {
    if (stale) {
      stale = false;
      frames = findFrames();
    }
    const live = new Set(frames.filter((f) => f.isConnected));
    for (const [f, c] of covers) {
      if (!live.has(f)) {
        c.div.remove();
        covers.delete(f);
      }
    }
    for (const f of live) {
      const r = f.getBoundingClientRect();
      let c = covers.get(f);
      if (!c) {
        c = { div: document.createElement('div'), key: '' };
        shadow.prepend(c.div);
        covers.set(f, c);
      }
      const key = `${r.left},${r.top},${r.width},${r.height}`;
      if (key === c.key) continue;
      c.key = key;
      c.div.style.cssText = `position:fixed;pointer-events:auto;cursor:crosshair;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;display:${r.width && r.height ? 'block' : 'none'}`;
    }
  }

  // The element under the pointer; for an event on a cover, the iframe below it.
  function targetOf(e) {
    const el = firstElement(e);
    if (el !== host) return el;
    for (const [f, c] of covers) {
      const r = c.div.getBoundingClientRect(); // a frame in a shadow root is not reachable by hit testing the page
      if (e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom)
        return deepAt(f, e.clientX, e.clientY);
    }
    return deepAt(elementAt(e.clientX, e.clientY), e.clientX, e.clientY);
  }

  // The deepest element at a point of doc, stepping into open shadow roots.
  function elementAtIn(doc, x, y) {
    let el = doc.elementsFromPoint(x, y).find((n) => n !== host) ?? doc.documentElement;
    while (el.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  }

  const elementAt = (x, y) => elementAtIn(document, x, y);

  // The document of a same-origin frame, else null. tagName, never instanceof: an element of a frame fails it.
  function frameDoc(f) {
    try {
      const d = f.contentDocument;
      return d?.documentElement && d.body?.firstElementChild ? d : null; // an empty frame is one element
    } catch {
      return null;
    }
  }

  const isFrame = (el) => el.tagName === 'IFRAME' || el.tagName === 'FRAME';

  // Where the content of frame f starts, in the viewport of the document that holds f.
  function frameOffset(f) {
    const r = f.getBoundingClientRect();
    const cs = f.ownerDocument.defaultView.getComputedStyle(f);
    return {
      x: r.left + f.clientLeft + (parseFloat(cs.paddingLeft) || 0),
      y: r.top + f.clientTop + (parseFloat(cs.paddingTop) || 0),
    };
  }

  // The frame elements above el, outermost first (a frame in another origin is never entered, so the chain is readable).
  function frameChain(el) {
    const chain = [];
    for (let f = el.ownerDocument.defaultView?.frameElement; f; f = f.ownerDocument.defaultView?.frameElement)
      chain.unshift(f);
    return chain;
  }

  // The rect of el in the top viewport: its own rect plus the offsets of the frames it sits in.
  function rectOf(el) {
    const r = el.getBoundingClientRect();
    let dx = 0;
    let dy = 0;
    for (const f of frameChain(el)) {
      const o = frameOffset(f);
      dx += o.x;
      dy += o.y;
    }
    return new DOMRect(r.left + dx, r.top + dy, r.width, r.height);
  }

  // Redraws on a scroll inside a frame document too (a scroll event does not bubble out of a frame).
  const frameWins = new Set();
  function watchScroll(win) {
    if (win === window || frameWins.has(win)) return;
    frameWins.add(win);
    win.addEventListener('scroll', redraw, true);
  }

  // Enters same-origin frames (at most 3 deep) at a point of the top viewport; x and y follow into frame coordinates.
  function deepAt(el, x, y, depth = 0) {
    while (isFrame(el) && depth < 3) {
      const doc = frameDoc(el);
      if (!doc) break;
      const o = frameOffset(el);
      x -= o.x;
      y -= o.y;
      watchScroll(doc.defaultView);
      el = elementAtIn(doc, x, y);
      depth++;
    }
    return el;
  }

  const parentOf = (el) =>
    el.parentElement ??
    (el.parentNode?.nodeType === 11
      ? el.parentNode.host
      : el === el.ownerDocument.documentElement
        ? (el.ownerDocument.defaultView?.frameElement ?? null)
        : null);

  const regionOf = (a, e) => ({
    x: Math.min(a.x, e.clientX),
    y: Math.min(a.y, e.clientY),
    width: Math.abs(e.clientX - a.x),
    height: Math.abs(e.clientY - a.y),
  });

  function describe(el) {
    const id = el.id ? `#${el.id}` : '';
    const cls = [...el.classList]
      .slice(0, 2)
      .map((c) => `.${c}`)
      .join('');
    const r = rectOf(el);
    return `${el.localName}${id}${cls}  ${Math.round(r.width)}x${Math.round(r.height)}`;
  }

  function placeOutline(r) {
    Object.assign(outline.style, {
      display: 'block',
      left: `${r.left}px`,
      top: `${r.top}px`,
      width: `${r.width}px`,
      height: `${r.height}px`,
    });
    outline.style.setProperty('--d', `${Math.ceil(Math.hypot(r.width, r.height))}px`);
    host.dataset.p2cRect = [r.left, r.top, r.width, r.height].map(Math.round).join(',');
  }

  // The live selection keeps to its element (or, for a region, to the page it was dragged on) through scroll and resize.
  function followSelection(el, dragged) {
    const x0 = scrollX;
    const y0 = scrollY;
    const place = () => {
      const r = dragged
        ? new DOMRect(dragged.x - (scrollX - x0), dragged.y - (scrollY - y0), dragged.width, dragged.height)
        : rectOf(el);
      placeOutline(r);
    };
    const wins = [window, ...frameChain(el).map((f) => f.contentWindow)];
    for (const w of wins) w.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    stopFollowing = () => {
      for (const w of wins) {
        try {
          w.removeEventListener('scroll', place, true);
        } catch {} // as in stopListening: one frame gone cross-origin must not stop the rest of the cleanup
      }
      window.removeEventListener('resize', place);
    };
  }

  // Top-left of a corner handle: centered on the corner normally, shifted slightly outward on boxes under HANDLE px so
  // the four handles never overlap.
  const handleOrigin = (edge, size, high) =>
    high ? edge + Math.max(size - HANDLE / 2, size / 2) : edge + Math.min(-HANDLE / 2, size / 2 - HANDLE);

  function placeHandles(r) {
    for (const [k, [cx, cy]] of Object.entries(CORNERS)) {
      const h = handles[k].style;
      h.display = r ? 'block' : 'none';
      if (r) {
        h.left = `${handleOrigin(r.left, r.width, cx)}px`;
        h.top = `${handleOrigin(r.top, r.height, cy)}px`;
      }
    }
  }

  function draw() {
    frame = 0;
    if (!picking || probing) return;
    syncCovers();
    if (!region && !current) return;
    const r = region
      ? { left: region.x, top: region.y, width: region.width, height: region.height, bottom: region.y + region.height }
      : rectOf(current);
    setGlow(smart ? 'live' : 'static');
    placeOutline(r);
    placeHandles(smart ? r : null);
    const big = r.width * r.height >= (innerWidth * innerHeight) / 2;
    const hint = region
      ? ''
      : ['canvas', 'video'].includes(current.localName)
        ? CANVAS_HINT
        : current.localName === 'svg' || big
          ? HINT
          : '';
    const size = `${Math.round(r.width)}x${Math.round(r.height)}`;
    label.textContent = region
      ? smart
        ? `object  ${size}  · Enter to pick · drag a corner or use the arrow keys · Esc to go back`
        : `region  ${size}`
      : describe(current) + hint;
    if (note) label.textContent = note;
    host.dataset.p2cLabel = label.textContent;
    label.style.display = 'block';
    label.style.left = `${Math.max(0, r.left)}px`;
    label.style.top = `${r.top > 22 ? r.top - 22 : r.bottom + 2}px`;
  }

  const redraw = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };

  // A drag the mouseup of which never arrived (released outside the window, or the browser took the pointer): back to
  // hovering.
  function endDrag() {
    if (!drag) return;
    drag = null;
    region = null;
    redraw();
  }

  function stopListening() {
    picking = false;
    for (const t of EVENTS) window.removeEventListener(t, onEvent, true);
    window.removeEventListener('scroll', onMove, true);
    window.removeEventListener('resize', onMove);
    window.removeEventListener('blur', endDrag);
    for (const w of frameWins) {
      try {
        w.removeEventListener('scroll', redraw, true);
      } catch {} // a frame that went cross-origin since: its window is no longer readable, its listeners went with it
    }
    frameWins.clear();
    observer.disconnect();
    for (const c of covers.values()) c.div.remove();
    covers.clear();
    document.documentElement.style.cursor = savedCursor;
  }

  function remove() {
    removed = true;
    stopListening();
    stopFollowing();
    stopDialog();
    if (frame) cancelAnimationFrame(frame);
    clearTimeout(noteTimer);
    chrome.runtime.onMessage.removeListener(onMessage);
    host.remove();
    if (window.__p2c === api) delete window.__p2c;
  }

  function cancel() {
    remove();
    chrome.runtime.sendMessage({ type: 'cancel', token: pickedToken }).catch(() => {});
  }

  function showError(text) {
    label.textContent = text;
    label.style.cssText += ';display:block;left:8px;top:8px;background:#b91c1c';
    outline.style.display = 'none';
    setTimeout(remove, 4000);
  }

  // The shortened url the image is recorded under ('inline svg' for markup).
  const imageLabel = (src) =>
    src.svg ? 'inline svg' : src.url.startsWith('data:') ? src.url.slice(0, 100) : src.url.slice(0, 4096);

  // The image of src as {url, mime, base64} or {url, error}.
  async function captureImage(src) {
    const url = imageLabel(src);
    if (src.svg) {
      const bytes = new TextEncoder().encode(src.svg);
      if (bytes.length > MAX_IMAGE_BYTES) return { url, error: 'the image is larger than 10 MB' };
      return { url, mime: 'image/svg+xml', base64: toBase64(bytes.buffer) };
    }
    return { url, ...(await fetchImage(src.url)) };
  }

  // Picks el, or, for a region, the dragged or smart rectangle with el the element under its centre. probeToken names
  // the probe whose screenshot the pick reuses.
  async function pick(el, dragged = null, { source = 'drag', probeToken, point } = {}) {
    stopListening();
    setCue(false);
    outline.style.display = 'none';
    label.style.display = 'none';
    placeHandles(null);
    const r = dragged
      ? {
          left: dragged.x,
          top: dragged.y,
          width: dragged.width,
          height: dragged.height,
          right: dragged.x + dragged.width,
          bottom: dragged.y + dragged.height,
        }
      : rectOf(el);
    const rect = { x: r.left, y: r.top, width: r.width, height: r.height };
    const selector = cssSelector(el);
    const src = imageSource(el);
    const token = crypto.randomUUID();
    const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    // Removed while the pick was out: the service worker staged it, so cancel it by its token.
    const abandon = () => chrome.runtime.sendMessage({ type: 'cancel', token }).catch(() => {});
    const info = {
      type: 'picked',
      token,
      nonce,
      url: location.href,
      selector,
      tag: el.localName,
      rect,
      viewport: { width: innerWidth, height: innerHeight },
      html: trimHtml(el),
      styles: pickStyles(el),
      // biome-ignore lint/performance/useDomNodeTextContent: the plan wants the rendered text (innerText)
      text: el.innerText?.slice(0, 2000) ?? svgText(el),
      region: Boolean(dragged),
    };
    if (dragged) info.regionSource = source;
    if (probeToken) info.probeToken = probeToken;
    if (dragged && el.localName === 'canvas') {
      const cs = getComputedStyle(el);
      const side = (n) => (parseFloat(cs[`border${n}Width`]) || 0) + (parseFloat(cs[`padding${n}`]) || 0);
      const box = canvasBox({
        elRect: rectOf(el),
        border: { l: side('Left'), t: side('Top'), r: side('Right'), b: side('Bottom') },
        backing: { width: el.width, height: el.height },
        region: dragged,
        dpr: devicePixelRatio,
      });
      // A canvas with no content area or no backing store has no canvas coordinates (they would be Infinity or NaN).
      if (box.cssWidth > 0 && box.cssHeight > 0 && box.width > 0 && box.height > 0) info.canvas = box;
    }
    // The service worker asks the page's own chart library what is at this point (top document only).
    if (el.ownerDocument === document && (el.localName === 'canvas' || el.closest?.('svg'))) {
      // The click point (top-window css px) for a plain click; the region's centre (a drag region or a smart box's
      // centre, r) otherwise, and the element's centre for a key press. rect lets the page check the point is on el.
      const at = !dragged && point ? point : { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      const er = rectOf(el);
      info.sceneAt = { x: at.x, y: at.y, rect: { x: er.left, y: er.top, width: er.width, height: er.height } };
    }
    if (el.ownerDocument !== document) {
      info.frame = { selectors: frameChain(el).map(cssSelector), url: el.ownerDocument.location.href };
    }
    if (src) info.imageUrl = imageLabel(src);
    // The image is fetched while the pick is staged; it follows as its own message so the prompt never waits for it.
    const imagePromise = src ? captureImage(src) : undefined;
    // Two frames plus a short compositor beat so the overlay-free frame is committed before captureVisibleTab (Linux/Wayland).
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 50))));
    if (removed) return;
    let reply;
    try {
      pickedToken = token;
      reply = await chrome.runtime.sendMessage(info);
    } catch (err) {
      reply = { type: 'error', error: err.message };
    }
    if (reply?.type !== 'captured') return showError(`Failed: ${reply?.error ?? 'capture did not finish'}`);
    if (removed) return abandon();
    imagePromise?.then((image) => chrome.runtime.sendMessage({ type: 'image', token, image }).catch(() => {}));
    placeOutline(r);
    setGlow('live');
    followSelection(el, dragged);
    const { dialogAnchor, dialogSize } = await chrome.storage.local.get(['dialogAnchor', 'dialogSize']);
    if (removed) return abandon();
    showDialog(reply.tabId, r, dialogAnchor, dialogSize, nonce);
  }

  // The prompt box: a grip above the prompt iframe, plus resize handles on the left, right and bottom edges/corners.
  // Dragging or arrow keys move it and save an anchor; dragging an edge resizes it and saves the size; Home or a
  // double-click on the grip resets both position and size back next to the pick.
  function showDialog(tabId, r, anchor, savedSize, nonce) {
    let lastAutoHeight = PROMPT.height;
    let userSized = Boolean(
      savedSize &&
        Number.isFinite(savedSize.width) &&
        Number.isFinite(savedSize.height) &&
        savedSize.width >= PROMPT.minWidth &&
        savedSize.height >= PROMPT.minHeight + PROMPT.grip + 2,
    );
    let wantWidth = userSized ? Math.round(savedSize.width) : PROMPT.width;
    let wantHeight = userSized ? Math.round(savedSize.height - PROMPT.grip - 2) : PROMPT.height;
    const view = () => ({ width: innerWidth, height: innerHeight });
    const clampDialogWidth = (w) => {
      const max = Math.min(PROMPT.maxWidth, Math.max(PROMPT.minWidth, innerWidth - PROMPT.gap * 2));
      const min = Math.min(PROMPT.minWidth, max);
      return Math.max(min, Math.min(max, Math.round(w)));
    };
    const clampFrameHeight = (h, { manual = false } = {}) => {
      const hardCap = manual ? PROMPT.maxHeight : PROMPT.maxAutoHeight;
      const cap = Math.min(hardCap, Math.max(PROMPT.minHeight, innerHeight - PROMPT.grip - PROMPT.gap * 2 - 2));
      const min = Math.min(PROMPT.minHeight, cap);
      return Math.max(min, Math.min(cap, Math.round(h)));
    };
    const size = {
      width: clampDialogWidth(wantWidth),
      height: clampFrameHeight(wantHeight, { manual: userSized }) + PROMPT.grip + 2,
    };
    const box = document.createElement('div');
    box.className = 'p2c-dialog';
    box.style.width = `${size.width}px`;
    box.style.height = `${size.height}px`;
    const grip = document.createElement('div');
    grip.className = 'p2c-grip';
    grip.tabIndex = 0;
    const hint = 'Move the dialog: drag it or use the arrow keys. Double-click puts it back next to the pick.';
    grip.setAttribute('aria-label', hint);
    grip.title = hint;
    const dot = document.createElement('span');
    dot.className = 'p2c-dot';
    dot.setAttribute('aria-hidden', 'true');
    const brand = document.createElement('span');
    brand.textContent = 'Pick and Pass';
    const pill = document.createElement('span');
    pill.className = 'p2c-pill';
    pill.setAttribute('aria-hidden', 'true');
    grip.append(dot, brand, pill);
    const iframe = document.createElement('iframe');
    iframe.className = 'p2c-frame';
    iframe.src = `${chrome.runtime.getURL('prompt.html')}?tab=${tabId}#n=${nonce}`;
    const rzDirs = ['e', 'w', 's', 'sw', 'se'];
    const rzHandles = rzDirs.map((dir) => {
      const h = document.createElement('div');
      h.className = `p2c-rz p2c-rz-${dir}`;
      h.dataset.dir = dir;
      h.setAttribute('aria-hidden', 'true');
      return h;
    });
    box.append(grip, iframe, ...rzHandles);
    let pos = anchor ? fromAnchor(anchor, view(), size, PROMPT.gap) : placeNear(r, view(), size, PROMPT.gap);
    const put = (p) => {
      pos = clampPos(p, view(), size, PROMPT.gap);
      box.style.left = `${pos.left}px`;
      box.style.top = `${pos.top}px`;
      host.dataset.p2cDialog = [pos.left, pos.top, size.width, size.height].map(Math.round).join(',');
    };
    const applySize = ({ reposition = false } = {}) => {
      const nextW = clampDialogWidth(wantWidth);
      const nextH = clampFrameHeight(wantHeight, { manual: userSized }) + PROMPT.grip + 2;
      if (nextW !== size.width) {
        size.width = nextW;
        box.style.width = `${size.width}px`;
      }
      if (nextH !== size.height) {
        size.height = nextH;
        box.style.height = `${size.height}px`;
      }
      if (kept) put(fromAnchor(kept, view(), size, PROMPT.gap));
      else if (reposition) put(placeNear(r, view(), size, PROMPT.gap));
      else put(pos);
    };
    let kept = anchor; // the saved anchor, if any: a resize re-places the dialog from it, so a shrink does not stick
    let userMoved = Boolean(anchor);
    const save = () => {
      userMoved = true;
      kept = anchorOf(pos, view(), size);
      chrome.storage.local.set({ dialogAnchor: kept }).catch(() => {});
    };
    const saveSize = () => {
      chrome.storage.local.set({ dialogSize: { width: size.width, height: size.height } }).catch(() => {});
    };
    const reset = () => {
      userMoved = false;
      userSized = false;
      wantWidth = PROMPT.width;
      wantHeight = lastAutoHeight;
      kept = undefined;
      chrome.storage.local.remove(['dialogAnchor', 'dialogSize']).catch(() => {});
      size.width = clampDialogWidth(wantWidth);
      size.height = clampFrameHeight(wantHeight) + PROMPT.grip + 2;
      box.style.width = `${size.width}px`;
      box.style.height = `${size.height}px`;
      put(placeNear(r, view(), size, PROMPT.gap));
    };
    const stop = (e) => {
      e.stopPropagation();
      e.preventDefault();
    };
    let from = null; // {x, y, left, top}: where a drag started
    let moved = false; // the pointer moved during this drag; a plain click stores no anchor
    grip.addEventListener('pointerdown', (e) => {
      stop(e);
      if (e.button !== 0 || !e.isTrusted) return;
      grip.setPointerCapture(e.pointerId);
      iframe.style.pointerEvents = 'none';
      from = { x: e.clientX, y: e.clientY, left: pos.left, top: pos.top };
      moved = false;
      grip.style.cursor = 'grabbing';
    });
    grip.addEventListener('pointermove', (e) => {
      stop(e);
      if (!from) return;
      moved = true;
      put({ left: from.left + e.clientX - from.x, top: from.top + e.clientY - from.y });
    });
    const end = (e) => {
      stop(e);
      if (!from) return;
      from = null;
      iframe.style.pointerEvents = '';
      grip.style.cursor = 'grab';
      if (moved) save(); // also when capture was lost mid-drag; a lostpointercapture after pointerup finds from null
    };
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
    grip.addEventListener('lostpointercapture', end);
    let rz = null; // {dir, x, y, left, top, width, height}
    let rzMoved = false;
    for (const h of rzHandles) {
      h.addEventListener('pointerdown', (e) => {
        stop(e);
        if (e.button !== 0 || !e.isTrusted) return;
        h.setPointerCapture(e.pointerId);
        iframe.style.pointerEvents = 'none';
        rz = {
          dir: h.dataset.dir,
          x: e.clientX,
          y: e.clientY,
          left: pos.left,
          top: pos.top,
          width: size.width,
          height: size.height,
        };
        rzMoved = false;
      });
      h.addEventListener('pointermove', (e) => {
        stop(e);
        if (!rz) return;
        const dx = e.clientX - rz.x;
        const dy = e.clientY - rz.y;
        if (dx === 0 && dy === 0) return;
        rzMoved = true;
        userSized = true;
        let left = rz.left;
        let width = rz.width;
        let height = rz.height;
        const minH = Math.min(PROMPT.minHeight + PROMPT.grip + 2, innerHeight - PROMPT.gap * 2);
        if (rz.dir.includes('e')) {
          const maxW = Math.min(PROMPT.maxWidth, Math.max(PROMPT.minWidth, innerWidth - rz.left - PROMPT.gap));
          const minW = Math.min(PROMPT.minWidth, maxW);
          width = clamp(rz.width + dx, minW, maxW);
        } else if (rz.dir.includes('w')) {
          const right = rz.left + rz.width;
          const maxW = Math.min(PROMPT.maxWidth, Math.max(PROMPT.minWidth, right - PROMPT.gap));
          const minW = Math.min(PROMPT.minWidth, maxW);
          width = clamp(rz.width - dx, minW, maxW);
          left = right - width;
        }
        if (rz.dir.includes('s')) {
          const maxH = Math.min(PROMPT.maxHeight, Math.max(minH, innerHeight - rz.top - PROMPT.gap));
          height = clamp(rz.height + dy, minH, maxH);
        }
        wantWidth = Math.round(width);
        wantHeight = Math.round(height - PROMPT.grip - 2);
        size.width = wantWidth;
        size.height = Math.round(height);
        box.style.width = `${size.width}px`;
        box.style.height = `${size.height}px`;
        put({ left, top: rz.top });
      });
      const endRz = (e) => {
        stop(e);
        if (!rz) return;
        const shiftedLeft = rz.dir.includes('w');
        rz = null;
        iframe.style.pointerEvents = '';
        if (rzMoved) {
          saveSize();
          if (shiftedLeft || kept) save();
        }
      };
      h.addEventListener('pointerup', endRz);
      h.addEventListener('pointercancel', endRz);
      h.addEventListener('lostpointercapture', endRz);
    }
    grip.addEventListener('dblclick', (e) => {
      stop(e);
      reset();
    });
    const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    grip.addEventListener('keydown', (e) => {
      if (e.key === 'Home') {
        stop(e);
        reset();
      } else if (ARROWS[e.key]) {
        stop(e); // other keys (Tab) keep working
        const step = e.shiftKey ? 50 : 10;
        put({ left: pos.left + ARROWS[e.key][0] * step, top: pos.top + ARROWS[e.key][1] * step });
        save();
      }
    });
    nudge = (dx, dy) => {
      put({ left: pos.left + dx, top: pos.top + dy });
      save();
    };
    resizeDialog = (h) => {
      lastAutoHeight = h;
      if (userSized) return;
      wantHeight = h;
      applySize({ reposition: !userMoved });
    };
    const onResize = () => applySize();
    window.addEventListener('resize', onResize);
    stopDialog = () => window.removeEventListener('resize', onResize);
    put(pos);
    shadow.append(box);
    iframe.focus();
  }

  // Region picks (dragged or smart) never enter frames: the element under the centre is found in the top document, so
  // a region over an iframe names the iframe.
  const pickRegion = () =>
    pick(elementAt(region.x + region.width / 2, region.y + region.height / 2), region, {
      source: smart ? 'smart' : 'drag',
      probeToken: smart?.token,
    });

  const inRegion = (e) =>
    region &&
    e.clientX >= region.x &&
    e.clientX <= region.x + region.width &&
    e.clientY >= region.y &&
    e.clientY <= region.y + region.height;

  // The corner of the smart box under a point, if any; when corners are close, picks the nearest handle.
  function handleAt(x, y) {
    let best = null;
    let bestDist = Infinity;
    for (const [k, [cx, cy]] of Object.entries(CORNERS)) {
      const hx = handleOrigin(region.x, region.width, cx) + HANDLE / 2;
      const hy = handleOrigin(region.y, region.height, cy) + HANDLE / 2;
      if (Math.abs(x - hx) <= HANDLE / 2 && Math.abs(y - hy) <= HANDLE / 2) {
        const d = (x - hx) ** 2 + (y - hy) ** 2;
        if (d < bestDist) {
          bestDist = d;
          best = k;
        }
      }
    }
    return best;
  }

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // The box of `from` with its corner `mode` (or, for 'move', the whole box) shifted by dx,dy: at least MIN_REGION
  // across and inside the viewport, so the probe's screenshot still covers it.
  function adjustedBox(from, mode, dx, dy) {
    if (mode === 'move') {
      return {
        ...from,
        x: clamp(from.x + dx, 0, Math.max(0, innerWidth - from.width)),
        y: clamp(from.y + dy, 0, Math.max(0, innerHeight - from.height)),
      };
    }
    const axis = (start, size, moveHigh, d, max) => {
      const min = Math.min(MIN_REGION, max);
      const fixed = moveHigh ? clamp(start, 0, max - min) : clamp(start + size, min, max);
      const moving = moveHigh ? start + size + d : start + d;
      const m = moveHigh ? clamp(moving, fixed + min, max) : clamp(moving, 0, fixed - min);
      return [Math.min(fixed, m), Math.abs(m - fixed)];
    };
    const [x, width] = axis(from.x, from.width, mode.endsWith('e'), dx, innerWidth);
    const [y, height] = axis(from.y, from.height, mode.startsWith('s'), dy, innerHeight);
    return { x, y, width, height };
  }

  // Arrow keys on the smart box: move by 1 px (Shift 10); with Alt the right or bottom edge moves instead.
  function nudgeBox(e) {
    const step = e.shiftKey ? 10 : 1;
    const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
    const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
    region = e.altKey ? adjustedBox(region, 'se', dx, dy) : adjustedBox(region, 'move', dx, dy);
    redraw();
  }

  function endSmart() {
    smart = null;
    region = null;
    adjust = null;
    placeHandles(null);
    chrome.runtime.sendMessage({ type: 'dropProbe' }).catch(() => {}); // the service worker forgets the probe's screenshot
  }

  // A scroll or resize moves the content under a smart box: back to hovering, so the box, selector and screenshot agree.
  function onMove() {
    if (picking) placeCue();
    if (smart) endSmart();
    redraw();
  }

  function showNote(text) {
    note = text;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => {
      note = '';
      redraw();
    }, NOTE_MS);
    redraw();
  }

  // A click on a canvas or video: the screenshot is taken with the overlay hidden, and the service worker finds the
  // object under the pointer in it.
  async function probeAt(el, e) {
    const token = crypto.randomUUID();
    const r = rectOf(el);
    const info = {
      type: 'probe',
      token,
      rect: { x: r.left, y: r.top, width: r.width, height: r.height },
      point: { x: e.clientX, y: e.clientY },
      viewport: { width: innerWidth, height: innerHeight },
    };
    probing = true;
    setCue(false);
    outline.style.display = 'none';
    label.style.display = 'none';
    // Two frames plus a short compositor beat so the overlay-free frame is committed before captureVisibleTab (Linux/Wayland).
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 50))));
    let reply;
    try {
      reply = await chrome.runtime.sendMessage(info);
    } catch (err) {
      reply = { ok: false, error: err.message };
    }
    probing = false;
    if (!picking) return;
    setCue(true);
    if (reply?.ok && reply.box) {
      region = reply.box;
      smart = { token };
      note = '';
      redraw();
    } else {
      showNote(
        reply?.ok
          ? 'no object found here  · drag a region, or press Enter for the whole canvas'
          : `Failed: ${reply?.error ?? 'the probe did not finish'}`,
      );
    }
  }

  function onEvent(e) {
    if (!picking) return;
    // A page script can dispatch events too: only the user's own clicks and keys may pick, probe, nudge or cancel.
    if (!e.isTrusted && (e.type === 'click' || e.type === 'keydown')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === 'pointerdown') {
      if (e.button === 0) {
        adjusted = false;
        if (smart) {
          const mode = handleAt(e.clientX, e.clientY) ?? (inRegion(e) ? 'move' : null);
          if (mode) {
            adjust = { mode, x: e.clientX, y: e.clientY, from: { ...region } }; // a press on the smart box keeps it
            return;
          }
        }
        if (smart) {
          endSmart(); // a click outside is a new click
          hoverEl = current = targetOf(e);
          stack.length = 0;
        }
        drag = { x: e.clientX, y: e.clientY };
        region = null;
      }
    } else if (e.type === 'pointercancel') {
      adjust = null;
      endDrag();
    } else if (e.type === 'pointermove') {
      if (smart) {
        // The smart box stays until Esc or a click outside it; a drag on it moves or resizes it.
        if (adjust && e.buttons === 0) adjust = null;
        if (adjust) {
          region = adjustedBox(adjust.from, adjust.mode, e.clientX - adjust.x, e.clientY - adjust.y);
          adjusted = true;
          redraw();
        }
        return;
      }
      if (drag && e.buttons === 0) endDrag();
      if (drag) {
        region = regionOf(drag, e);
        if (region.width >= MIN_REGION && region.height >= MIN_REGION) {
          redraw();
          return;
        }
        // Under 8x8 css px it is still a click: the hovered element stays outlined.
      }
      region = null;
      const el = targetOf(e);
      if (el && el !== hoverEl) {
        // Hovering a new element ends a keyboard walk; moving inside the same element leaves it alone.
        hoverEl = current = el;
        stack.length = 0;
      }
      redraw();
    } else if (e.type === 'pointerup') {
      adjust = null;
      if (!drag) return;
      region = regionOf(drag, e);
      drag = null;
      // Under 8x8 css px it is a click on the hovered element, not a region.
      if (region.width < MIN_REGION || region.height < MIN_REGION) region = null;
      redraw();
    } else if (e.type === 'click') {
      if (probing) return;
      if (adjusted)
        adjusted = false; // the end of a drag on the smart box is not a pick
      else if (region) pickRegion();
      else {
        current = current ?? targetOf(e);
        if (current && ['canvas', 'video'].includes(current.localName)) probeAt(current, e);
        else if (current) pick(current, null, { point: { x: e.clientX, y: e.clientY } });
      }
    } else if (e.type === 'keydown') {
      if (e.key === 'Escape') {
        if (smart) {
          endSmart();
          redraw();
        } else cancel();
      } else if (e.key === 'Enter') {
        if (probing) return;
        if (region) pickRegion();
        else if (current) pick(current);
      } else if (smart && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
        if (!probing) nudgeBox(e);
      } else if (e.key === 'ArrowUp' && current && !region) {
        const parent = parentOf(current);
        if (parent) {
          stack.push(current);
          current = parent;
          redraw();
        }
      } else if (e.key === 'ArrowDown' && current && !region) {
        current = stack.pop() ?? current.firstElementChild ?? current;
        redraw();
      }
    }
  }

  function onMessage(msg, _sender, sendResponse) {
    // The service worker asks whether this page still holds its pick (D3).
    if (msg?.type === 'alive') return sendResponse({ token: pickedToken });
    if (msg?.type === 'close') remove();
    else if (msg?.type === 'nudge' && [msg.dx, msg.dy].every((n) => Number.isFinite(n) && Math.abs(n) <= 200))
      nudge(msg.dx, msg.dy);
    else if (msg?.type === 'resize' && Number.isFinite(msg.height) && msg.height >= 160 && msg.height <= 600)
      resizeDialog(msg.height);
  }

  const api = { cancel };
  window.__p2c = api;
  for (const t of EVENTS) window.addEventListener(t, onEvent, true);
  window.addEventListener('scroll', onMove, true);
  window.addEventListener('resize', onMove);
  window.addEventListener('blur', endDrag);
  syncCovers(); // at once: an iframe's own document gets the first pointer events until its cover exists
  setCue(true);
  redraw();
  chrome.runtime.onMessage.addListener(onMessage);
})();
