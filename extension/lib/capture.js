(() => {
  // What the picker captures from the element besides the screenshot: trimmed html, key styles, the source image.

  const STYLE_PROPS = [
    'display',
    'position',
    'box-sizing',
    'width',
    'height',
    'margin',
    'padding',
    'border',
    'border-radius',
    'color',
    'background-color',
    'background-image',
    'font-family',
    'font-size',
    'font-weight',
    'line-height',
    'letter-spacing',
    'text-align',
    'flex-direction',
    'justify-content',
    'align-items',
    'gap',
    'grid-template-columns',
    'z-index',
    'opacity',
    'transform',
    'box-shadow',
    'overflow',
  ];
  const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
  const FETCH_TIMEOUT_MS = 3000;
  // The native message limit is 64 MiB; keep 1 MiB for everything that is not the image or the screenshot.
  const REQUEST_LIMIT = 63 * 1024 * 1024;

  const shortenData = (v) => v.replace(/(?<![^\s,])data:\S+/gi, (m) => m.slice(0, 100));

  // Html of el without scripts, event handlers, nonces, secrets and long data: URLs, cut to max characters.
  function trimHtml(el, max = 50000) {
    const clone = el.cloneNode(true);
    if (clone.matches('script, noscript, template')) return '';
    for (const n of clone.querySelectorAll('script, noscript, template')) n.remove();
    for (const n of [clone, ...clone.querySelectorAll('*')]) {
      for (const attr of [...n.attributes]) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || name === 'nonce' || name === 'integrity') n.removeAttribute(attr.name);
        else if (name === 'src' || name === 'href' || name === 'srcset')
          n.setAttribute(attr.name, shortenData(attr.value));
      }
      if (n.matches('input[type=password i], input[type=hidden i]')) n.removeAttribute('value');
    }
    const html = clone.outerHTML;
    return html.length > max ? `${html.slice(0, max)}<!-- truncated: ${html.length - max} more chars -->` : html;
  }

  // The computed values of STYLE_PROPS for el, each cut to 500 characters.
  function pickStyles(el) {
    const cs = el.ownerDocument.defaultView.getComputedStyle(el);
    return Object.fromEntries(STYLE_PROPS.map((p) => [p, shortenData(cs.getPropertyValue(p)).slice(0, 500)]));
  }

  // Where the picked element's image comes from: {url}, {svg} (inline svg markup) or null.
  function imageSource(el) {
    const img = el.localName === 'picture' ? el.querySelector('img') : el;
    if (img?.localName === 'img') {
      const url = img.currentSrc || img.src;
      return url ? { url } : null;
    }
    if (el.localName === 'svg') return { svg: el.outerHTML };
    if (el.ownerSVGElement) return { svg: el.ownerSVGElement.outerHTML };
    const bg = /url\((["']?)(.*?)\1\)/.exec(el.ownerDocument.defaultView.getComputedStyle(el).backgroundImage);
    return bg?.[2] ? { url: bg[2] } : null;
  }

  // The text of an svg element (it has no innerText): its aria-label, else its direct <title>, else its text; max 2000.
  function svgText(el) {
    const title = [...el.children].find((c) => c.localName === 'title' && c.namespaceURI === el.namespaceURI);
    const text = el.getAttribute('aria-label')?.trim() || title?.textContent.trim() || el.textContent.trim();
    return text.slice(0, 2000);
  }

  // Fetches the image (cookies only for same-origin URLs); resolves {mime, base64} or {error}, never rejects.
  async function fetchImage(url) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, { credentials: 'same-origin', cache: 'force-cache', signal: ctl.signal });
      if (!res.ok) return { error: `the image request failed (HTTP ${res.status})` };
      const declared = Number(res.headers.get('content-length'));
      if (declared > MAX_IMAGE_BYTES) return { error: 'the image is larger than 10 MB' };
      const buf = await res.arrayBuffer();
      if (buf.byteLength > MAX_IMAGE_BYTES) return { error: 'the image is larger than 10 MB' };
      const mime = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase();
      return { mime: mime.slice(0, 100), base64: globalThis.P2C.toBase64(buf) };
    } catch {
      return {
        error: ctl.signal.aborted
          ? 'the image request took longer than 3 seconds'
          : 'the browser blocked the image request (for example a cross-origin image)',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  // Replaces an image that would push the stage request over the native message limit with an error record.
  // otherLength is the size of the rest of the request (the screenshot base64 and so on).
  function guardImage(image, otherLength, limit = REQUEST_LIMIT) {
    if (image?.base64 && image.base64.length + otherLength > limit) {
      return { url: image.url, error: 'the image is too large to send to the bridge' };
    }
    return image;
  }

  const api = { trimHtml, pickStyles, imageSource, svgText, fetchImage, guardImage, STYLE_PROPS };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.P2C = Object.assign(globalThis.P2C || {}, api);
})();
