const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SYMBOLS, SYMBOL_NAMES, placeSymbol, rotate } = require('../../../src/shared/schematic-symbols');
const { drawFrame, areaDrawInfo, catmullRom, dashes, routeWire, buildDrawing, compassOf } = require('../../../src/shared/worksheet-draw');
const { isClosedShape } = require('../../../src/shared/ink');

const page = { w: 500, h: 530 };
// The empty four-quadrant axes of a figure area (as pdf-worksheet detects them).
const figure = {
  kind: 'figure', x0: 65, y0: 335, x1: 265, y1: 455, origin: [165, 395],
  axes: { x: [[65, 395], [265, 395]], y: [[165, 455], [165, 335]] },
};
// First-quadrant axes: nothing to the left of or below the origin.
const corner = {
  kind: 'figure', x0: 65, y0: 335, x1: 265, y1: 455, origin: [65, 455],
  axes: { x: [[65, 455], [265, 455]], y: [[65, 455], [65, 335]] },
};
const box = { kind: 'box', x0: 40, y0: 95, x1: 460, y1: 148, inside: { x0: 44, y0: 99, x1: 456, y1: 144 } };
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const samePoint = (p, q, eps = 0.01) => near(p[0], q[0], eps) && near(p[1], q[1], eps);
const ids = () => { let n = 0; return () => `id${++n}`; };
const pointsOf = (st) => Array.from({ length: st.p.length / 3 }, (_, i) => [st.p[i * 3], st.p[i * 3 + 1]]);

test('a closed curve passes through every point, closes on itself and stays near the loop', () => {
  const loop = [[0.3, 0.4], [1, 0.9], [0.5, 0.75], [-0.3, -0.4], [-1, -0.9], [-0.5, -0.75]];
  const out = catmullRom(loop, { closed: true, step: 0.05 });
  for (const p of loop) assert.ok(out.some((q) => samePoint(p, q, 1e-9)), `passes through ${p}`);
  assert.deepEqual(out[0], out.at(-1));
  for (const [x, y] of out) assert.ok(Math.abs(x) <= 1.15 && Math.abs(y) <= 1.05, `no overshoot at ${x}, ${y}`);
  // No kink where the loop closes (on a gentle branch): the first and the last step point the same way.
  const a = [out[1][0] - out[0][0], out[1][1] - out[0][1]], b = [out.at(-1)[0] - out.at(-2)[0], out.at(-1)[1] - out.at(-2)[1]];
  assert.ok((a[0] * b[0] + a[1] * b[1]) / Math.hypot(...a) / Math.hypot(...b) > 0.9);
});

test('an open curve starts and ends at its end points; two points make a line', () => {
  const out = catmullRom([[0, 0], [10, 10], [20, 0], [30, 10]]);
  assert.deepEqual(out[0], [0, 0]);
  assert.deepEqual(out.at(-1), [30, 10]);
  assert.ok(out.length > 20);
  assert.deepEqual(catmullRom([[0, 0], [5, 5]]), [[0, 0], [5, 5]]);
  // Uneven spacing does not loop (centripetal parametrisation).
  const uneven = catmullRom([[0, 0], [1, 0], [1.2, 0.1], [40, 0]], { step: 0.2 });
  assert.ok(uneven.every(([x, y]) => x >= -0.01 && x <= 40.01 && Math.abs(y) < 2));
});

test('figure areas map data coordinates onto their detected axes', () => {
  const f = drawFrame(page, figure);
  assert.deepEqual(f.map([0, 0]), [165, 395]);
  assert.deepEqual(f.map([1, 0]), [255, 395]); // 90 % of the 100 pt arrow
  assert.deepEqual(f.map([0, 1]), [165, 341]); // y up: 90 % of the 60 pt arrow
  assert.deepEqual(f.map([-1, -1]), [75, 449]);
  const scaled = drawFrame(page, figure, { axisMax: { x: 400, y: 1.5 } });
  assert.deepEqual(scaled.map([400, 1.5]), [255, 341]);
  const c = drawFrame(page, corner);
  assert.deepEqual(c.map([1, 1]), [65 + 180, 455 - 108]);
  assert.deepEqual(areaDrawInfo(corner), { size: [200, 120], data_range: { x: [0, 1.11], y: [0, 1.11] } });
  assert.deepEqual(areaDrawInfo(figure).data_range, { x: [-1.11, 1.11], y: [-1.11, 1.11] });
  // The same figure as plain 0..1 area coordinates.
  assert.deepEqual(drawFrame(page, figure, { relative: true }).map([0.5, 1]), [165, 455]);
});

test('box areas use 0..1 across the inside and page frames use page points', () => {
  const b = drawFrame(page, box);
  assert.deepEqual(b.map([0, 0]), [44, 99]);
  assert.deepEqual(b.map([1, 1]), [456, 144]);
  assert.deepEqual(areaDrawInfo(box), { size: [412, 45] });
  const p = drawFrame(page, null);
  assert.deepEqual(p.map([12, 34]), [12, 34]);
  assert.deepEqual(p.region, { x0: 0, y0: 0, x1: 500, y1: 530 });
});

test('every symbol has its pins on the ends of its leads, in every rotation', () => {
  assert.deepEqual([...SYMBOL_NAMES].sort(), ['ac_source', 'capacitor', 'dc_source', 'diode', 'ground', 'igbt', 'inductor', 'led', 'nmosfet', 'node',
    'npn', 'pmosfet', 'pnp', 'resistor', 'switch', 'transformer', 'zener']);
  for (const name of SYMBOL_NAMES) {
    for (const rotation of [0, 90, 180, 270]) {
      const s = placeSymbol(name, [100, 200], { rotation, size: 10 });
      for (const [pin, raw] of Object.entries(SYMBOLS[name].pins)) {
        const [u, v] = rotate(raw, rotation);
        const { at, dir } = s.pins[pin];
        assert.ok(samePoint(at, [100 + u * 10, 200 + v * 10]), `${name}.${pin} at ${rotation}°`);
        if (name === 'node') { assert.equal(dir, null); continue; }
        const ends = s.paths.flatMap((p) => [p[0], p.at(-1)]);
        assert.ok(ends.some((q) => samePoint(q, at)), `${name}.${pin} ends a lead at ${rotation}°`);
        // The wire leaves along the lead, away from the part.
        assert.ok(Math.abs(dir[0]) + Math.abs(dir[1]) === 1 && dir[0] * u + dir[1] * v > 0, `${name}.${pin} direction ${dir}`);
      }
    }
  }
  // Clockwise on the page: a resistor turned 90° has pin 1 on top.
  const r = placeSymbol('resistor', [0, 0], { rotation: 90, size: 12 });
  assert.ok(samePoint(r.pins[1].at, [0, -12]) && samePoint(r.pins[2].at, [0, 12]));
  assert.deepEqual(r.pins[1].dir, [0, -1]);
  const d = placeSymbol('diode', [0, 0], { rotation: 270, size: 12 });
  assert.ok(samePoint(d.pins.k.at, [0, -12]), 'the cathode is up at 270°');
  assert.throws(() => placeSymbol('resistor', [0, 0], { rotation: 45 }), /Rotation/);
  assert.throws(() => placeSymbol('valve', [0, 0]), /Unknown symbol/);
});

test('wires are orthogonal and leave each pin along its lead', () => {
  const orthogonal = (pts) => pts.slice(1).every((p, i) => near(p[0], pts[i][0]) || near(p[1], pts[i][1]));
  assert.deepEqual(routeWire([0, 0], [1, 0], [50, 0], [-1, 0]), [[0, 0], [50, 0]]);
  // A source's + (up) to a switch's left pin: up first, then right.
  assert.deepEqual(routeWire([10, 50], [0, -1], [40, 10], [-1, 0]), [[10, 50], [10, 10], [40, 10]]);
  // An inductor's right pin to a capacitor's top pin: right first, then down.
  assert.deepEqual(routeWire([60, 10], [1, 0], [80, 30], [0, -1]), [[60, 10], [80, 10], [80, 30]]);
  const z = routeWire([0, 0], [1, 0], [40, 30], [-1, 0]);
  assert.deepEqual(z, [[0, 0], [20, 0], [20, 30], [40, 30]]);
  const u = routeWire([0, 0], [0, 1], [40, 30], [0, -1]);
  assert.deepEqual(u, [[0, 0], [0, 15], [40, 15], [40, 30]]);
  for (const pts of [z, u, routeWire([0, 0], null, [40, 30], null)]) assert.ok(orthogonal(pts));
});

test('the output is ordinary pen strokes and label text boxes', () => {
  const frame = drawFrame(page, figure);
  const r = buildDrawing([
    { type: 'curve', closed: true, points: [[-1, -0.9], [-0.4, -0.6], [0.4, 0.5], [1, 0.9], [0.4, 0.6], [-0.4, -0.5]] },
    { type: 'point', at: [0, 0.55], label: '$B_r$', position: 'nw' },
    { type: 'line', from: [-1, 0.9], to: [1, 0.9], dashed: true },
    { type: 'text', at: [1.05, 0.15], text: 'H' },
  ], { frame, color: '#000000', ff: 'carlito', newId: ids() });
  assert.deepEqual(r.problems, []);
  assert.equal(r.drawn, 4);
  for (const st of r.strokes) {
    assert.deepEqual(Object.keys(st).filter((k) => k !== 'f').sort(), ['c', 'id', 'np', 'p', 's', 'sh', 't']);
    assert.equal(st.t, 'pen');
    assert.equal(st.c, '#000000');
    assert.equal(st.p.length % 3, 0);
    assert.ok(st.p.every((v, i) => (i % 3 === 2 ? v === 0.5 : Number.isFinite(v) && near(v, Math.round(v * 100) / 100))));
    for (const [x, y] of pointsOf(st)) assert.ok(x >= 63 && x <= 267 && y >= 333 && y <= 457);
  }
  assert.ok(r.strokes.length > 4, 'the dashed line is several dashes');
  const dot = r.strokes.find((st) => st.f);
  assert.ok(dot && isClosedShape(dot), 'the point is a filled closed shape');
  assert.deepEqual(r.texts.map((t) => t.text), ['B_r', 'H']);
  const [br] = r.texts;
  assert.match(br.html, /data-v="B_r"/);
  assert.ok(br.aw && br.lines === 1 && br.ff === 'carlito' && br.c === '#000000');
  assert.ok(br.x + br.w <= 165 && br.y + br.h <= 395 - 0.55 * 54, 'nw of the point');
});

test('a buck converter fits its box with wires between named pins', () => {
  const frame = drawFrame(page, box);
  const items = [
    { type: 'symbol', symbol: 'dc_source', id: 'V1', at: [0.08, 0.5], label: '$V_{in}$' },
    { type: 'symbol', symbol: 'switch', id: 'S1', at: [0.25, 0.12], label: 'S', position: 's' },
    { type: 'symbol', symbol: 'diode', id: 'D1', at: [0.42, 0.5], rotation: 270, label: 'D' },
    { type: 'symbol', symbol: 'inductor', id: 'L1', at: [0.58, 0.12], label: 'L', position: 's' },
    { type: 'symbol', symbol: 'capacitor', id: 'C1', at: [0.75, 0.5], rotation: 90, label: 'C' },
    { type: 'symbol', symbol: 'resistor', id: 'R1', at: [0.9, 0.5], rotation: 90, label: 'R' },
    { type: 'symbol', symbol: 'node', id: 'N1', at: [0.42, 0.12] },
    { type: 'symbol', symbol: 'node', id: 'N2', at: [0.42, 0.88] },
    { type: 'wire', from: 'V1.+', to: 'S1.1' },
    { type: 'wire', from: 'S1.2', to: 'L1.1' },
    { type: 'wire', from: 'D1.k', to: 'N1.1' },
    { type: 'wire', from: 'L1.2', to: 'C1.1' },
    { type: 'wire', from: 'C1.1', to: 'R1.1' },
    { type: 'wire', from: 'V1.-', to: 'R1.2' },
    { type: 'wire', from: 'D1.a', to: 'N2.1' },
    { type: 'wire', from: 'C1.2', to: [0.75, 0.88] },
    { type: 'wire', from: 'R1.9', to: 'C1.1' },
    { type: 'symbol', symbol: 'resistor', id: 'R2', at: [1.2, 0.5] },
  ];
  const r = buildDrawing(items, { frame, newId: ids() });
  assert.equal(r.drawn, items.length - 2);
  assert.deepEqual(r.problems.map((p) => p.split(':')[0]), ['item 17 (wire)', 'item 18 (symbol)']);
  assert.match(r.problems[0], /R1 has no pin "9"/);
  assert.match(r.problems[1], /outside the area/);
  assert.deepEqual(r.texts.map((t) => t.text), ['V_{in}', 'S', 'D', 'L', 'C', 'R']);
  for (const t of r.texts) assert.ok(t.x >= 44 && t.x + t.w <= 456 && t.y >= 99 && t.y + t.h <= 144, JSON.stringify(t));
  for (const st of r.strokes) for (const [x, y] of pointsOf(st)) assert.ok(x >= 43 && x <= 457 && y >= 98 && y <= 145);
  // The wire from the source's + pin starts exactly on it and runs orthogonally.
  const plus = frame.map([0.08, 0.5]).map((v, i) => v + [0, -12][i]);
  const wire = r.strokes.find((st) => samePoint(pointsOf(st)[0], plus));
  assert.ok(wire, 'a stroke starts at V1.+');
  const pts = pointsOf(wire);
  assert.ok(pts.slice(1).every((p, i) => near(p[0], pts[i][0], 0.02) || near(p[1], pts[i][1], 0.02)));
});

test('dashes, compass positions and bad items', () => {
  const d = dashes([[0, 0], [20, 0]], 4, 2);
  assert.equal(d.length, 4);
  assert.deepEqual(d[0], [[0, 0], [4, 0]]);
  assert.deepEqual(d[1], [[6, 0], [10, 0]]);
  assert.equal(compassOf([1, 0]), 'e');
  assert.equal(compassOf([-1, -1]), 'nw');
  assert.equal(compassOf([0, 1]), 's');
  const r = buildDrawing([{ type: 'blob' }, { type: 'line', from: [0, 0] }, { type: 'wire', from: 'X.1', to: [1, 1] }, null],
    { frame: drawFrame(page, null), newId: ids() });
  assert.equal(r.drawn, 0);
  assert.equal(r.problems.length, 4);
  assert.match(r.problems[0], /unknown type "blob"/);
  assert.match(r.problems[1], /to must be \[x, y\]/);
  assert.match(r.problems[2], /"X\.1" is not a pin/);
});
