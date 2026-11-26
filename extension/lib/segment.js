(() => {
  // Pure pixel work for the smart box: the object around a click on a canvas or video, found from a screenshot crop.

  const DEFAULTS = { tolerance: 40, maxShare: 0.8, searchRadius: 12, pad: 2, maxPixels: 16_000_000 };

  // img is {data, width, height} (RGBA); seed is {x, y} in image px. Returns {x, y, width, height} in image px, or null
  // when the area is too big, no object is near the seed, or the object covers more than maxShare of the image.
  function smartBox(img, seed, opts = {}) {
    const { tolerance, maxShare, searchRadius, pad, maxPixels } = { ...DEFAULTS, ...opts };
    const { data, width, height } = img;
    if (!(width > 0 && height > 0) || width * height > maxPixels) return null;

    // The background is the commonest colour on the four edges (colours binned to 4 bits a channel).
    const bins = new Map();
    const edge = (x, y) => {
      const i = (y * width + x) * 4;
      const key = ((data[i] >> 4) << 12) | ((data[i + 1] >> 4) << 8) | ((data[i + 2] >> 4) << 4) | (data[i + 3] >> 4);
      const b = bins.get(key) ?? { n: 0, r: 0, g: 0, b: 0, a: 0 };
      b.n++;
      b.r += data[i];
      b.g += data[i + 1];
      b.b += data[i + 2];
      b.a += data[i + 3];
      bins.set(key, b);
    };
    for (let x = 0; x < width; x++) {
      edge(x, 0);
      edge(x, height - 1);
    }
    for (let y = 1; y < height - 1; y++) {
      edge(0, y);
      edge(width - 1, y);
    }
    let top = null;
    for (const b of bins.values()) if (!top || b.n > top.n) top = b;
    const bg = [top.r / top.n, top.g / top.n, top.b / top.n, top.a / top.n];
    const fg = (x, y) => {
      const i = (y * width + x) * 4;
      return (
        Math.max(
          Math.abs(data[i] - bg[0]),
          Math.abs(data[i + 1] - bg[1]),
          Math.abs(data[i + 2] - bg[2]),
          Math.abs(data[i + 3] - bg[3]),
        ) > tolerance
      );
    };
    const inside = (x, y) => x >= 0 && y >= 0 && x < width && y < height;

    let sx = Math.round(seed.x);
    let sy = Math.round(seed.y);
    if (!inside(sx, sy) || !fg(sx, sy)) {
      // Square rings around the seed, nearest first.
      let found = null;
      for (let r = 1; r <= searchRadius && !found; r++) {
        const ring = [];
        for (let d = -r; d <= r; d++) ring.push([sx + d, sy - r]); // top row
        for (let d = -r + 1; d <= r; d++) ring.push([sx + r, sy + d]); // right column
        for (let d = r - 1; d >= -r; d--) ring.push([sx + d, sy + r]); // bottom row
        for (let d = r - 1; d > -r; d--) ring.push([sx - r, sy + d]); // left column
        found = ring.find(([x, y]) => inside(x, y) && fg(x, y)) ?? null;
      }
      if (!found) return null;
      [sx, sy] = found;
    }

    // 8-connected flood fill over the foreground.
    const seen = new Uint8Array(width * height);
    const stack = new Int32Array(width * height);
    let sp = 0;
    stack[sp++] = sy * width + sx;
    seen[sy * width + sx] = 1;
    let [x0, y0, x1, y1] = [sx, sy, sx, sy];
    let count = 0;
    const limit = maxShare * width * height;
    while (sp > 0) {
      const at = stack[--sp];
      const x = at % width;
      const y = (at - x) / width;
      if (++count > limit) return null;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (!inside(nx, ny)) continue;
          const n = ny * width + nx;
          if (seen[n] || !fg(nx, ny)) continue;
          seen[n] = 1;
          stack[sp++] = n;
        }
      }
    }
    x0 = Math.max(0, x0 - pad);
    y0 = Math.max(0, y0 - pad);
    x1 = Math.min(width - 1, x1 + pad);
    y1 = Math.min(height - 1, y1 + pad);
    return { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
  }

  const api = { smartBox };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.P2C = Object.assign(globalThis.P2C || {}, api);
})();
