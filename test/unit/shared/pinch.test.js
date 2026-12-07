'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { midpoint, distance, pinchStart, pinchStep } = require('../../../src/shared/pinch');

function near(actual, expected, tolerance = 1e-9) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
}

// A uniformly scaled view: content point = (scroll + screen) / zoom. The
// viewer keeps the content point taken at the start under the midpoint;
// here the scroll is rounded to whole pixels like a real scroller.
const contentAt = (view, p) => ({ x: (view.sx + p.x) / view.zoom, y: (view.sy + p.y) / view.zoom });
const place = (at, step) => ({ zoom: step.zoom, sx: Math.round(at.x * step.zoom - step.mid.x), sy: Math.round(at.y * step.zoom - step.mid.y) });

test('midpoint and distance of two fingers', () => {
  assert.deepEqual(midpoint({ x: 10, y: 20 }, { x: 30, y: 60 }), { x: 20, y: 40 });
  assert.equal(distance({ x: 0, y: 0 }, { x: 3, y: 4 }), 5);
  assert.equal(pinchStart({ x: 5, y: 5 }, { x: 5, y: 5 }, 1).dist, 1); // fingers on top of each other: no division by zero
});

test('spreading the fingers zooms by the spread ratio around their midpoint', () => {
  const s = pinchStart({ x: 100, y: 200 }, { x: 200, y: 200 }, 1.5);
  const step = pinchStep(s, { x: 50, y: 200 }, { x: 250, y: 200 });
  near(step.zoom, 3);
  assert.deepEqual(step.mid, { x: 150, y: 200 });
});

test('the content under the fingers stays under the fingers, without drift', () => {
  let view = { zoom: 1, sx: 300, sy: 900 };
  let a = { x: 400, y: 300 }, b = { x: 500, y: 380 };
  const state = pinchStart(a, b, view.zoom);
  const grabbed = contentAt(view, state.mid);
  // many small, uneven moves: one finger at a time, as pointer events arrive
  for (let i = 1; i <= 60; i++) {
    if (i % 2) a = { x: 400 - i * 3.3, y: 300 + i * 1.7 }; else b = { x: 500 + i * 4.1, y: 380 + i * 2.9 };
    const step = pinchStep(state, a, b);
    view = place(grabbed, step);
    const now = contentAt(view, step.mid);
    assert.ok(Math.hypot(now.x - grabbed.x, now.y - grabbed.y) * view.zoom <= 1, `step ${i}: off by more than a pixel`);
  }
  assert.ok(view.zoom > 2);
  // back to where the fingers started: exactly the start zoom and midpoint
  const back = pinchStep(state, { x: 400, y: 300 }, { x: 500, y: 380 });
  assert.equal(back.zoom, 1);
  assert.deepEqual(back.mid, state.mid);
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
  step = pinchStep(step.state, { x: 0, y: 0 }, { x: 20, y: 0 }, limits); // spread back out from min zoom
  near(step.zoom, 1);
});

test('two fingers moving together pan without zooming', () => {
  const state = pinchStart({ x: 100, y: 100 }, { x: 200, y: 100 }, 1.25);
  const step = pinchStep(state, { x: 130, y: 40 }, { x: 230, y: 40 });
  near(step.zoom, 1.25);
  assert.deepEqual(step.mid, { x: 180, y: 40 }); // the midpoint moved by (30, -60)
  const start = { zoom: 1.25, sx: 0, sy: 500 };
  const view = place(contentAt(start, state.mid), step);
  assert.equal(view.sx, -30); // (the viewer clamps scroll positions itself)
  assert.equal(view.sy, 560);
});
