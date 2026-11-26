// Where the prompt box goes: next to the pick, kept on screen, and remembered as an anchor to the window corners.
// Pure helpers; picker.js uses them in the page, tests/unit/place.test.mjs require them.
(() => {
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));

  // The box below the pick (above when there is no room), its left edge on the pick's, both kept inside the viewport.
  function placeNear(rect, viewport, size, gap = 8) {
    const left = clamp(rect.left, gap, viewport.width - size.width - gap);
    let top = rect.bottom + gap;
    if (top + size.height > viewport.height - gap) top = rect.top - gap - size.height;
    return { left, top: clamp(top, gap, viewport.height - size.height - gap) };
  }

  // The whole box inside the viewport minus gap; a viewport smaller than the box gives gap, gap.
  function clampPos({ left, top }, viewport, size, gap = 8) {
    const maxLeft = viewport.width - size.width - gap;
    const maxTop = viewport.height - size.height - gap;
    return {
      left: maxLeft < gap ? gap : clamp(left, gap, maxLeft),
      top: maxTop < gap ? gap : clamp(top, gap, maxTop),
    };
  }

  // The distances to the nearer vertical edge (h) and the nearer horizontal edge (v).
  function anchorOf({ left, top }, viewport, size) {
    const right = viewport.width - size.width - left;
    const bottom = viewport.height - size.height - top;
    return {
      h: left <= right ? 'left' : 'right',
      x: Math.min(left, right),
      v: top <= bottom ? 'top' : 'bottom',
      y: Math.min(top, bottom),
    };
  }

  function fromAnchor(anchor, viewport, size, gap = 8) {
    const left = anchor.h === 'right' ? viewport.width - size.width - anchor.x : anchor.x;
    const top = anchor.v === 'bottom' ? viewport.height - size.height - anchor.y : anchor.y;
    return clampPos({ left, top }, viewport, size, gap);
  }

  const api = { placeNear, clampPos, anchorOf, fromAnchor };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.P2C = Object.assign(globalThis.P2C || {}, api);
})();
