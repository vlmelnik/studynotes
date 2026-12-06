'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { midpoint, distance, pinchStart, pinchStep } = require('../../../src/shared/pinch');

function near(actual, expected, tolerance = 1e-9) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
}

// A uniformly scaled canvas: content point = (scroll + screen) / zoom. Applies
// one step the way the viewer does: zoom around `from`, then scroll by the pan.
function apply(view, step) {
  const r = step.zoom / view.zoom;
  return {
    zoom: step.zoom,
    sx: (view.sx + step.from.x) * r - step.from.x - step.pan.x,
    sy: (view.sy + step.from.y) * r - step.from.y - step.pan.y,
  };
}
const contentAt = (view, p) => ({ x: (view.sx + p.x) / view.zoom, y: (view.sy + p.y) / view.zoom });

test('midpoint and distance of two fingers', () => {
  assert.deepEqual(midpoint({ x: 10, y: 20 }, { x: 30, y: 60 }), { x: 20, y: 40 });
  assert.equal(distance({ x: 0, y: 0 }, { x: 3, y: 4 }), 5);
  assert.equal(pinchStart({ x: 5, y: 5 }, { x: 5, y: 5 }, 1).dist, 1); // fingers on top of each other: no division by zero
});

test('spreading the fingers zooms by the spread ratio', () => {
  const s = pinchStart({ x: 100, y: 200 }, { x: 200, y: 200 }, 1.5);
  const step = pinchStep(s, { x: 50, y: 200 }, { x: 250, y: 200 });
  near(step.zoom, 3);
  assert.deepEqual(step.from, { x: 150, y: 200 });
  assert.deepEqual(step.pan, { x: 0, y: 0 });
});

test('the content under the fingers stays under the fingers (midpoint anchor)', () => {
  let view = { zoom: 1, sx: 300, sy: 900 };
  let a = { x: 400, y: 300 }, b = { x: 500, y: 380 };
  let state = pinchStart(a, b, view.zoom);
  const grabbed = contentAt(view, midpoint(a, b));
  for (let i = 1; i <= 12; i++) {
    a = { x: 400 - i * 9, y: 300 + i * 4 };   // spread and drift down-right
    b = { x: 500 + i * 14, y: 380 + i * 7 };
    const step = pinchStep(state, a, b);
    view = apply(view, step);
    state = step.state;
    const now = contentAt(view, midpoint(a, b));
    near(now.x, grabbed.x, 1e-6);
    near(now.y, grabbed.y, 1e-6);
  }
  assert.ok(view.zoom > 2);
});

test('zoom is clamped to the limits and reacts at once when pinching back', () => {
  const limits = { min: 0.5, max: 4 };
  let state = pinchStart({ x: 0, y: 0 }, { x: 100, y: 0 }, 2);
  let step = pinchStep(state, { x: 0, y: 0 }, { x: 400, y: 0 }, limits); // wants 8
  assert.equal(step.zoom, 4);
  state = step.state;
  step = pinchStep(state, { x: 0, y: 0 }, { x: 300, y: 0 }, limits); // back by a quarter
  near(step.zoom, 3);
  step = pinchStep(step.state, { x: 0, y: 0 }, { x: 10, y: 0 }, limits); // wants 0.1
  assert.equal(step.zoom, 0.5);
});

test('two fingers moving together pan without zooming', () => {
  let state = pinchStart({ x: 100, y: 100 }, { x: 200, y: 100 }, 1.25);
  const step = pinchStep(state, { x: 130, y: 40 }, { x: 230, y: 40 });
  near(step.zoom, 1.25);
  assert.deepEqual(step.pan, { x: 30, y: -60 });
  state = step.state;
  assert.deepEqual(state.mid, { x: 180, y: 40 });
  const view = apply({ zoom: 1.25, sx: 0, sy: 500 }, step);
  near(view.sx, -30); // (the viewer clamps scroll positions itself)
  near(view.sy, 560);
});
