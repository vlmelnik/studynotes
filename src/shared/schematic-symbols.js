'use strict';
// Circuit symbols for the draw tool, as polylines in symbol units: a
// two-terminal part runs from pin (-1, 0) to pin (1, 0), y points down (like
// the page). placeSymbol() turns one into page points with a position,
// rotation (clockwise, in 90° steps) and size. Closed paths in `fills` are
// painted solid (node dots, transistor arrows).

const circle = (cx, cy, r, n = 24) => Array.from({ length: n + 1 }, (_, i) => {
  const a = (i / n) * 2 * Math.PI;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
});

/** A closed arrowhead with its tip at `tip`, pointing away from `from`. */
function head(tip, from, len = 0.2, spread = 0.42) {
  const a = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
  const wing = (s) => [tip[0] - len * Math.cos(a + s), tip[1] - len * Math.sin(a + s)];
  return [wing(-spread), tip, wing(spread), wing(-spread)];
}

// Humps of a coil between x0 and x1 on the line y, bulging to side -1 (up) or 1 (down).
function humps(x0, x1, y, side, n = 4) {
  const w = (x1 - x0) / n, out = [];
  for (let k = 0; k < n; k++) {
    for (let i = 0; i <= 10; i++) {
      if (k && !i) continue;
      const t = Math.PI * (1 - i / 10);
      out.push([x0 + w * k + w / 2 + (w / 2) * Math.cos(t), y + side * (w / 2) * Math.sin(t)]);
    }
  }
  return out;
}

const TWO = { 1: [-1, 0], 2: [1, 0] };
const DIODE_PINS = { a: [-1, 0], k: [1, 0], 1: [-1, 0], 2: [1, 0] };
const diodeBody = [[[-1, 0], [-0.32, 0]], [[-0.32, -0.36], [0.28, 0], [-0.32, 0.36], [-0.32, -0.36]], [[0.28, 0], [1, 0]]];
const SOURCE_PINS = { '+': [0, -1], '-': [0, 1], 1: [0, -1], 2: [0, 1] };
const sourceBody = [circle(0, 0, 0.5, 32), [[0, -1], [0, -0.5]], [[0, 0.5], [0, 1]]];
// MOSFET / IGBT / BJT: control pin on the left, the main pins up and down on the right.
const FET_PINS = { g: [-1, 0], d: [0.4, -1], s: [0.4, 1] };
const fetBody = [
  [[-1, 0], [-0.42, 0]], [[-0.42, -0.4], [-0.42, 0.4]],
  [[-0.25, -0.5], [-0.25, -0.26]], [[-0.25, -0.12], [-0.25, 0.12]], [[-0.25, 0.26], [-0.25, 0.5]],
  [[-0.25, -0.38], [0.4, -0.38], [0.4, -1]], [[-0.25, 0.38], [0.4, 0.38], [0.4, 1]], [[-0.25, 0], [0.4, 0], [0.4, 0.38]],
];
const BJT_PINS = { b: [-1, 0], c: [0.4, -1], e: [0.4, 1] };
const bjtBody = [
  [[-1, 0], [-0.3, 0]], [[-0.3, -0.42], [-0.3, 0.42]],
  [[-0.3, -0.2], [0.4, -0.6], [0.4, -1]], [[-0.3, 0.2], [0.4, 0.6], [0.4, 1]],
];

const SYMBOLS = {
  resistor: { pins: TWO, paths: [[[-1, 0], [-0.6, 0]], [[-0.6, -0.22], [0.6, -0.22], [0.6, 0.22], [-0.6, 0.22], [-0.6, -0.22]], [[0.6, 0], [1, 0]]] },
  capacitor: { pins: TWO, paths: [[[-1, 0], [-0.12, 0]], [[-0.12, -0.45], [-0.12, 0.45]], [[0.12, -0.45], [0.12, 0.45]], [[0.12, 0], [1, 0]]] },
  inductor: { pins: TWO, paths: [[[-1, 0], ...humps(-0.6, 0.6, 0, -1), [1, 0]]] },
  diode: { pins: DIODE_PINS, paths: [...diodeBody, [[0.28, -0.36], [0.28, 0.36]]] },
  zener: { pins: DIODE_PINS, paths: [...diodeBody, [[0.16, -0.46], [0.28, -0.36], [0.28, 0.36], [0.4, 0.46]]] },
  led: {
    pins: DIODE_PINS,
    paths: [...diodeBody, [[0.28, -0.36], [0.28, 0.36]], [[-0.1, -0.42], [0.2, -0.78]], [[0.18, -0.42], [0.48, -0.78]]],
    fills: [head([0.2, -0.78], [-0.1, -0.42], 0.16), head([0.48, -0.78], [0.18, -0.42], 0.16)],
  },
  nmosfet: { pins: FET_PINS, paths: fetBody, fills: [head([-0.25, 0], [0.2, 0])] },
  pmosfet: { pins: FET_PINS, paths: fetBody, fills: [head([0.2, 0], [-0.25, 0])] },
  igbt: {
    pins: { g: [-1, 0], c: [0.4, -1], e: [0.4, 1] },
    paths: [[[-1, 0], [-0.42, 0]], [[-0.42, -0.4], [-0.42, 0.4]], [[-0.25, -0.45], [-0.25, 0.45]],
      [[-0.25, -0.22], [0.4, -0.6], [0.4, -1]], [[-0.25, 0.22], [0.4, 0.6], [0.4, 1]]],
    fills: [head([0.4, 0.6], [-0.25, 0.22])],
  },
  npn: { pins: BJT_PINS, paths: bjtBody, fills: [head([0.4, 0.6], [-0.3, 0.2])] },
  pnp: { pins: BJT_PINS, paths: bjtBody, fills: [head([-0.3, 0.2], [0.4, 0.6])] },
  dc_source: { pins: SOURCE_PINS, paths: [...sourceBody, [[-0.16, -0.24], [0.16, -0.24]], [[0, -0.4], [0, -0.08]], [[-0.16, 0.24], [0.16, 0.24]]] },
  ac_source: {
    pins: SOURCE_PINS,
    paths: [...sourceBody, Array.from({ length: 25 }, (_, i) => [-0.32 + (0.64 * i) / 24, -0.18 * Math.sin((i / 24) * 2 * Math.PI)])],
  },
  switch: { pins: TWO, paths: [[[-1, 0], [-0.4, 0], [0.4, -0.38]], [[0.4, -0.12], [0.4, 0], [1, 0]]] },
  ground: { pins: { 1: [0, -0.6], gnd: [0, -0.6] }, paths: [[[0, -0.6], [0, 0]], [[-0.42, 0], [0.42, 0]], [[-0.26, 0.15], [0.26, 0.15]], [[-0.1, 0.3], [0.1, 0.3]]] },
  node: { pins: { 1: [0, 0] }, paths: [], fills: [circle(0, 0, 0.12, 12)] },
  transformer: {
    pins: { 1: [-0.4, -1], 2: [-0.4, 1], 3: [0.4, -1], 4: [0.4, 1] },
    paths: [
      // Both windings bulge towards the core between them.
      [[-0.4, -1], ...humps(-0.6, 0.6, 0.4, -1).map(([y, x]) => [-x, y]), [-0.4, 1]],
      [[0.4, -1], ...humps(-0.6, 0.6, 0.4, -1).map(([y, x]) => [x, y]), [0.4, 1]],
      [[-0.06, -0.62], [-0.06, 0.62]], [[0.06, -0.62], [0.06, 0.62]],
    ],
  },
};

const SYMBOL_NAMES = Object.keys(SYMBOLS);
const ROTATIONS = [0, 90, 180, 270];

// Clockwise on the page (y down): 90° turns right (1, 0) into down (0, 1).
function rotate([x, y], rotation) {
  switch (rotation) {
    case 90: return [-y, x];
    case 180: return [-x, -y];
    case 270: return [y, -x];
    default: return [x, y];
  }
}

/**
 * A symbol in page points: { paths, fills, pins: { name: { at, dir } }, box }.
 * `size` is the length of one symbol unit (half a resistor) in points; `dir`
 * is the direction a wire leaves the pin, or null for a pin in the middle.
 * `mirror` flips the symbol left to right before it is rotated (e.g. a
 * high-side p-MOSFET with its gate on the right).
 */
function placeSymbol(name, [x, y], { rotation = 0, size = 12, mirror = false } = {}) {
  const sym = Object.hasOwn(SYMBOLS, name) ? SYMBOLS[name] : null;
  if (!sym) throw new Error(`Unknown symbol "${name}". Use one of: ${SYMBOL_NAMES.join(', ')}.`);
  if (!ROTATIONS.includes(rotation)) throw new Error('Rotation must be 0, 90, 180 or 270.');
  const turn = ([u, v]) => rotate([mirror ? -u : u, v], rotation);
  const at = (p) => { const [u, v] = turn(p); return [x + u * size, y + v * size]; };
  const paths = sym.paths.map((path) => path.map(at));
  const fills = (sym.fills || []).map((path) => path.map(at));
  const pins = {};
  for (const [pin, p] of Object.entries(sym.pins)) {
    const [u, v] = turn(p);
    const dir = !u && !v ? null : Math.abs(u) >= Math.abs(v) ? [Math.sign(u), 0] : [0, Math.sign(v)];
    pins[pin] = { at: at(p), dir };
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [px, py] of [...paths, ...fills].flat()) {
    x0 = Math.min(x0, px); y0 = Math.min(y0, py); x1 = Math.max(x1, px); y1 = Math.max(y1, py);
  }
  return { paths, fills, pins, box: { x0, y0, x1, y1 } };
}

module.exports = { SYMBOLS, SYMBOL_NAMES, ROTATIONS, placeSymbol, rotate };
