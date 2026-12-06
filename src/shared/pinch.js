'use strict';
// Two-finger pinch: zoom by how far the fingers spread and keep the content
// that was under their midpoint at the start under their current midpoint
// (that also pans). Points are { x, y } in screen pixels. Every step is
// computed from the start of the gesture, so rounding cannot add up.

function midpoint(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }

function distance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

// The gesture starts with the fingers at a and b while the view is at `zoom`.
function pinchStart(a, b, zoom) {
  return { zoom, dist: Math.max(1, distance(a, b)), mid: midpoint(a, b) };
}

// The fingers are now at a and b. Returns the zoom (within min..max), the
// midpoint the start content belongs under (moving it pans), and the state
// for the next step. At a limit the start distance is rebased, so
// pinching back reacts at once instead of first "unwinding" the extra spread.
function pinchStep(state, a, b, { min = 0.1, max = 8 } = {}) {
  const dist = Math.max(1, distance(a, b));
  const wanted = state.zoom * dist / state.dist;
  const zoom = Math.max(min, Math.min(max, wanted));
  const mid = midpoint(a, b);
  const next = zoom === wanted ? state : { ...state, dist: dist * state.zoom / zoom };
  return { zoom, mid, state: next };
}

module.exports = { midpoint, distance, pinchStart, pinchStep };
