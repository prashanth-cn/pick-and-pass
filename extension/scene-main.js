// Runs in the page's MAIN world (chrome.scripting.executeScript with func: p2cScene). It has no closure, receives only
// a point and the picked element's rect, and returns plain data or null. Everything it reads belongs to the page and is hostile: the service
// worker cuts and checks the result (lib/scene.js) and the bridge checks it again. It never sees the prompt, and it
// holds no extension API or message channel. Names are cut to 200 characters here; the limits that count are outside.
function p2cScene(x, y, rect) {
  try {
    const clip = (v) => {
      const s = typeof v === 'number' ? (Number.isFinite(v) ? String(v) : undefined) : v;
      return typeof s === 'string' ? s.slice(0, 200) : undefined;
    };
    const put = (o, k, v) => {
      const s = clip(v);
      if (s !== undefined && s !== '') o[k] = s;
    };
    const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined);
    // An adapter that throws or finds nothing must not stop the next one.
    const attempt = (fn) => {
      try {
        return fn();
      } catch {
        return null;
      }
    };
    // The point must lie on the picked element (when the caller names its rect), and the element there must be a canvas
    // or an svg (or inside one): a page overlay at the point is not the chart, so no library is asked.
    if (rect && !(x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height)) return null;
    const el = document.elementFromPoint(x, y);
    if (!el || !(el.localName === 'canvas' || el.closest('svg'))) return null;
    const canvas = el.localName === 'canvas' ? el : null;

    const chartjs = () => {
      if (!canvas || !window.Chart) return null;
      const chart = window.Chart.getChart(canvas);
      if (!chart) return null;
      const r = canvas.getBoundingClientRect();
      const hit = chart.getElementsAtEventForMode(
        { native: true, x: x - r.left, y: y - r.top },
        'nearest',
        { intersect: true },
        false,
      )[0];
      if (!hit) return null;
      const set = chart.data?.datasets?.[hit.datasetIndex];
      const datum = set?.data?.[hit.index];
      const out = { lib: 'chartjs' };
      put(out, 'chartType', chart.config?.type);
      put(out, 'dataset', set?.label);
      put(out, 'label', chart.data?.labels?.[hit.index]);
      put(out, 'value', typeof datum === 'object' && datum !== null ? JSON.stringify(datum) : datum);
      return out.chartType ? out : null;
    };

    const konva = () => {
      const stages = window.Konva?.stages;
      if (!stages) return null;
      const count = Math.min(Number(stages.length) || 0, 50);
      for (let i = 0; i < count; i++) {
        const stage = stages[i];
        const box = stage.container();
        if (!box?.contains(el)) continue;
        const r = box.getBoundingClientRect();
        let node = stage.getIntersection({ x: x - r.left, y: y - r.top });
        const names = [];
        for (let n = 0; node && n < 5; n++) {
          const cls = clip(node.getClassName?.());
          const name = clip(node.name?.());
          const id = clip(node.id?.());
          names.push(`${cls ?? 'Node'}${name ? `.${name}` : ''}${id ? `#${id}` : ''}`);
          node = node.getParent?.();
        }
        if (!names.length) return null;
        const out = { lib: 'konva' };
        put(out, 'node', names.join(' in '));
        return out;
      }
      return null;
    };

    const lottie = () => {
      const list = (window.lottie || window.bodymovin)?.getRegisteredAnimations?.();
      if (!list) return null;
      const count = Math.min(Number(list.length) || 0, 50);
      for (let i = 0; i < count; i++) {
        const anim = list[i];
        if (!anim.wrapper?.contains(el)) continue;
        const frame = num(anim.currentFrame);
        const totalFrames = num(anim.totalFrames);
        if (frame === undefined || totalFrames === undefined) return null;
        const out = { lib: 'lottie' };
        put(out, 'name', anim.name);
        out.frame = frame;
        out.totalFrames = totalFrames;
        return out;
      }
      return null;
    };

    const d3 = () => {
      let n = el;
      for (let i = 0; n && i < 4; i++, n = n.parentElement) {
        if (!Object.getOwnPropertyDescriptor(n, '__data__')) continue;
        const text = JSON.stringify(n.__data__);
        if (typeof text !== 'string') return null;
        const out = { lib: 'd3' };
        put(out, 'datum', text);
        return out.datum ? out : null;
      }
      return null;
    };

    return attempt(chartjs) ?? attempt(konva) ?? attempt(lottie) ?? attempt(d3);
  } catch {
    return null;
  }
}
globalThis.p2cScene = p2cScene;
