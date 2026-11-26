(() => {
  // Pure geometry for cropping the visible-tab screenshot to the picked element.

  // rect and viewport are in css px; image is the captured PNG in device px. scale = image.width / viewport.width
  // (covers device pixel ratio and browser zoom).
  function cropRect({ rect, viewport, image }) {
    const scale = image.width / viewport.width;
    const x0 = Math.max(0, rect.x);
    const y0 = Math.max(0, rect.y);
    const x1 = Math.min(viewport.width, rect.x + rect.width);
    const y1 = Math.min(viewport.height, rect.y + rect.height);
    if (x1 <= x0 || y1 <= y0) throw new Error('The element is not visible in the window');
    const sx = Math.floor(x0 * scale);
    const sy = Math.floor(y0 * scale);
    const ex = Math.min(image.width, Math.ceil(x1 * scale));
    const ey = Math.min(image.height, Math.ceil(y1 * scale));
    const clipped = x0 !== rect.x || y0 !== rect.y || x1 !== rect.x + rect.width || y1 !== rect.y + rect.height;
    return { sx, sy, sw: ex - sx, sh: ey - sy, clipped, scale };
  }

  // Scales (w, h) down, keeping the ratio, so the longer side is at most max.
  function fitWithin(w, h, max = 2000) {
    const longest = Math.max(w, h);
    if (longest <= max) return { width: w, height: h };
    const k = max / longest;
    return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
  }

  const api = { cropRect, fitWithin };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.P2C = Object.assign(globalThis.P2C || {}, api);
})();
