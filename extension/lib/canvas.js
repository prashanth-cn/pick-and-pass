(() => {
  // Pure geometry: a css-px region over a canvas element, in the canvas's own (backing) pixels.

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const round2 = (v) => Number(v.toFixed(2));

  // elRect is the element's border box in css px; border is border plus padding per side {l, t, r, b} (the content box
  // is what the canvas bitmap fills); backing is {width, height} (el.width/height); region is {x, y, width, height} in
  // the same css space as elRect.
  function canvasBox({ elRect, border, backing, region, dpr }) {
    const cssWidth = elRect.width - border.l - border.r;
    const cssHeight = elRect.height - border.t - border.b;
    const kx = backing.width / cssWidth;
    const ky = backing.height / cssHeight;
    const x0 = clamp(Math.round((region.x - elRect.x - border.l) * kx), 0, backing.width);
    const y0 = clamp(Math.round((region.y - elRect.y - border.t) * ky), 0, backing.height);
    const x1 = clamp(Math.round((region.x + region.width - elRect.x - border.l) * kx), 0, backing.width);
    const y1 = clamp(Math.round((region.y + region.height - elRect.y - border.t) * ky), 0, backing.height);
    return {
      width: backing.width,
      height: backing.height,
      cssWidth: round2(cssWidth),
      cssHeight: round2(cssHeight),
      dpr,
      box: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
    };
  }

  const api = { canvasBox };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.P2C = Object.assign(globalThis.P2C || {}, api);
})();
