// Content script, injected on demand by sw.js after lib/selector.js. Draws the overlay, follows the pointer,
// picks an element on click or Enter, then shows the prompt iframe next to it.
(() => {
  if (window.__p2c) window.__p2c.cancel();

  const EVENTS = ['pointermove', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'keydown'];
  const PROMPT = { width: 380, height: 230, gap: 8 };
  const { cssSelector, trimHtml, pickStyles, imageSource, fetchImage, toBase64 } = globalThis.P2C;
  const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

  const host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647';
  const shadow = host.attachShadow({ mode: 'closed' });
  const outline = document.createElement('div');
  outline.style.cssText =
    'position:fixed;display:none;box-sizing:border-box;border:2px solid #d97757;background:rgba(217,119,87,.12)';
  const label = document.createElement('div');
  label.style.cssText =
    'position:fixed;display:none;font:11px/1.4 ui-monospace,monospace;color:#fff;background:#d97757;padding:1px 5px;border-radius:3px;white-space:nowrap';
  shadow.append(outline, label);
  document.documentElement.append(host);

  const savedCursor = document.documentElement.style.cursor;
  document.documentElement.style.cursor = 'crosshair';

  let picking = true;
  let current = null;
  let frame = 0;

  const firstElement = (e) => e.composedPath().find((n) => n instanceof Element) ?? null;

  function describe(el) {
    const id = el.id ? `#${el.id}` : '';
    const cls = [...el.classList]
      .slice(0, 2)
      .map((c) => `.${c}`)
      .join('');
    const r = el.getBoundingClientRect();
    return `${el.localName}${id}${cls}  ${Math.round(r.width)}x${Math.round(r.height)}`;
  }

  function draw() {
    frame = 0;
    if (!picking || !current) return;
    const r = current.getBoundingClientRect();
    Object.assign(outline.style, {
      display: 'block',
      left: `${r.left}px`,
      top: `${r.top}px`,
      width: `${r.width}px`,
      height: `${r.height}px`,
    });
    host.dataset.p2cRect = [r.left, r.top, r.width, r.height].map(Math.round).join(',');
    label.textContent = describe(current);
    label.style.display = 'block';
    label.style.left = `${Math.max(0, r.left)}px`;
    label.style.top = `${r.top > 22 ? r.top - 22 : r.bottom + 2}px`;
  }

  function hover(el) {
    current = el;
    if (!frame) frame = requestAnimationFrame(draw);
  }

  function stopListening() {
    picking = false;
    for (const t of EVENTS) window.removeEventListener(t, onEvent, true);
    document.documentElement.style.cursor = savedCursor;
  }

  function remove() {
    stopListening();
    if (frame) cancelAnimationFrame(frame);
    chrome.runtime.onMessage.removeListener(onMessage);
    host.remove();
    if (window.__p2c === api) delete window.__p2c;
  }

  function cancel() {
    remove();
    chrome.runtime.sendMessage({ type: 'cancel' }).catch(() => {});
  }

  function showError(text) {
    label.textContent = text;
    label.style.cssText += ';display:block;left:8px;top:8px;background:#b91c1c';
    outline.style.display = 'none';
    setTimeout(remove, 4000);
  }

  function placeFrame(rect) {
    const vw = innerWidth;
    const vh = innerHeight;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
    const left = clamp(rect.left, PROMPT.gap, vw - PROMPT.width - PROMPT.gap);
    let top = rect.bottom + PROMPT.gap;
    if (top + PROMPT.height > vh - PROMPT.gap) top = rect.top - PROMPT.gap - PROMPT.height;
    return { left, top: clamp(top, PROMPT.gap, vh - PROMPT.height - PROMPT.gap) };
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

  async function pick(el) {
    stopListening();
    outline.style.display = 'none';
    label.style.display = 'none';
    const r = el.getBoundingClientRect();
    const rect = { x: r.left, y: r.top, width: r.width, height: r.height };
    const selector = cssSelector(el);
    const src = imageSource(el);
    const token = crypto.randomUUID();
    const info = {
      type: 'picked',
      token,
      url: location.href,
      selector,
      tag: el.localName,
      rect,
      viewport: { width: innerWidth, height: innerHeight },
      html: trimHtml(el),
      styles: pickStyles(el),
      // biome-ignore lint/performance/useDomNodeTextContent: the plan wants the rendered text (innerText)
      text: el.innerText?.slice(0, 2000) ?? '',
      region: false,
    };
    if (src) info.imageUrl = imageLabel(src);
    // The image is fetched while the pick is staged; it follows as its own message so the prompt never waits for it.
    const imagePromise = src ? captureImage(src) : undefined;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    let reply;
    try {
      reply = await chrome.runtime.sendMessage(info);
    } catch (err) {
      reply = { type: 'error', error: err.message };
    }
    if (reply?.type !== 'captured') return showError(`Failed: ${reply?.error ?? 'capture did not finish'}`);
    imagePromise?.then((image) => chrome.runtime.sendMessage({ type: 'image', token, image }).catch(() => {}));
    const iframe = document.createElement('iframe');
    iframe.src = `${chrome.runtime.getURL('prompt.html')}?tab=${reply.tabId}`;
    const pos = placeFrame(r);
    iframe.style.cssText = `position:fixed;left:${pos.left}px;top:${pos.top}px;width:${PROMPT.width}px;height:${PROMPT.height}px;border:0;border-radius:8px;box-shadow:0 4px 24px rgba(0,0,0,.35);pointer-events:auto;color-scheme:normal`;
    shadow.append(iframe);
    iframe.focus();
  }

  function onEvent(e) {
    if (!picking) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === 'pointermove') {
      const el = firstElement(e);
      if (el) hover(el);
    } else if (e.type === 'click') {
      current = current ?? firstElement(e);
      if (current) pick(current);
    } else if (e.type === 'keydown') {
      if (e.key === 'Escape') cancel();
      else if (e.key === 'Enter' && current) pick(current);
    }
  }

  function onMessage(msg) {
    if (msg?.type === 'close') remove();
  }

  const api = { cancel };
  window.__p2c = api;
  for (const t of EVENTS) window.addEventListener(t, onEvent, true);
  chrome.runtime.onMessage.addListener(onMessage);
})();
