'use strict';
// Two-finger pinch: zoom by how far the fingers spread, around their midpoint,
// and pan with the midpoint. Points are { x, y } in screen pixels.

function midpoint(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }

function distance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

// The gesture starts with the fingers at a and b while the view is at `zoom`.
function pinchStart(a, b, zoom) {
  return { zoom, dist: Math.max(1, distance(a, b)), mid: midpoint(a, b) };
}

// The fingers moved to a and b. Returns the new zoom (within min..max), the
// screen point to zoom around (`from`, the previous midpoint), where that point
// goes (`to`, the new midpoint), the pan (to - from) and the state for the next
// step. Zooming around `from` and then panning keeps the content under the
// fingers under the fingers. At a limit the start is rebased, so pinching back
// reacts at once instead of first "unwinding" the spread past the limit.
function pinchStep(state, a, b, { min = 0.1, max = 8 } = {}) {
  const dist = Math.max(1, distance(a, b));
  const wanted = state.zoom * dist / state.dist;
  const zoom = Math.max(min, Math.min(max, wanted));
  const to = midpoint(a, b), from = state.mid;
  const next = zoom === wanted ? { ...state, mid: to } : { zoom: state.zoom, dist: dist * state.zoom / zoom, mid: to };
  return { zoom, from, to, pan: { x: to.x - from.x, y: to.y - from.y }, state: next };
}

module.exports = { midpoint, distance, pinchStart, pinchStep };
