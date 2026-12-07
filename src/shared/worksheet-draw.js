'use strict';
// The draw tool: graphs and circuit schematics as ordinary ink strokes (the
// pen stroke format of shared/ink.js, so they can be erased and lasso-moved)
// plus small text boxes for the labels. Pure: the renderer passes the frame,
// a text measure and an id maker, and commits the result as one undo step.

const { placeSymbol, SYMBOL_NAMES } = require('./schematic-symbols');
const { inlineHtml } = require('./notes-layout');
const { richToPlain } = require('./richtext');
const { round2 } = require('./geometry');
const { LINE_H } = require('./util');

const ITEM_TYPES = ['axes', 'line', 'polyline', 'curve', 'arrow', 'point', 'text', 'symbol', 'wire'];
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isPoint = (p) => Array.isArray(p) && p.length === 2 && isNum(p[0]) && isNum(p[1]);

/**
 * How draw coordinates map to the page:
 *  - a box area: x, y from 0 to 1 across its inside, (0, 0) top left;
 *  - a figure area: data coordinates on the detected axes, origin (0, 0),
 *    y up, `axisMax` (default 1) at 90% of each arrow;
 *  - no area: page points, (0, 0) top left.
 * `region` is where ink may go, `labels` where label boxes are kept.
 */
function drawFrame(page, area, { axisMax = {}, relative = false } = {}) {
  const pageRect = { x0: 0, y0: 0, x1: page.w, y1: page.h };
  const within = (r) => ({ x0: Math.max(0, r.x0), y0: Math.max(0, r.y0), x1: Math.min(page.w, r.x1), y1: Math.min(page.h, r.y1) });
  if (!area) {
    return { kind: 'page', region: pageRect, labels: pageRect, map: ([x, y]) => [x, y], pen: 1.2, fs: 12 };
  }
  const short = (r) => Math.min(r.x1 - r.x0, r.y1 - r.y0);
  if (area.kind === 'figure' && !relative) {
    const [ox, oy] = area.origin;
    const { x: [[xs], [xt]], y: [[, ys], [, yt]] } = area.axes;
    const side = (pos, neg) => 0.9 * (neg > pos * 0.5 ? Math.min(pos, neg) : pos);
    const unit = (length, max, name) => {
      if (max !== undefined && !(isNum(max) && max > 0)) throw new Error(`axis_max.${name} must be a positive number`);
      const u = length / (max ?? 1);
      if (!(Number.isFinite(u) && u > 0)) throw new Error(`axis_max.${name} is out of range`);
      return u;
    };
    const ux = unit(side(xt - ox, ox - xs), axisMax.x, 'x');
    const uy = unit(side(oy - yt, ys - oy), axisMax.y, 'y');
    const r = { x0: area.x0, y0: area.y0, x1: area.x1, y1: area.y1 };
    return {
      kind: 'figure', region: within({ x0: r.x0 - 2, y0: r.y0 - 2, x1: r.x1 + 2, y1: r.y1 + 2 }),
      labels: within({ x0: r.x0 - 18, y0: r.y0 - 14, x1: r.x1 + 18, y1: r.y1 + 14 }),
      map: ([x, y]) => [ox + x * ux, oy - y * uy],
      range: { x: [(xs - ox) / ux, (xt - ox) / ux], y: [(oy - ys) / uy, (oy - yt) / uy] },
      pen: round2(clamp(short(r) / 100, 0.9, 1.4)), fs: Math.round(clamp(short(r) / 10, 9, 12)),
    };
  }
  const r = area.inside || area;
  const w = r.x1 - r.x0, h = r.y1 - r.y0;
  return {
    kind: 'box', region: within({ x0: r.x0 - 1, y0: r.y0 - 1, x1: r.x1 + 1, y1: r.y1 + 1 }), labels: r,
    map: ([x, y]) => [r.x0 + x * w, r.y0 + y * h],
    pen: round2(clamp(short(r) / 100, 0.9, 1.4)), fs: Math.round(clamp(short(r) / 6, 8, 12)),
  };
}

/** What read_notebook tells about drawing into an area: its size in points, and a figure's data range. */
function areaDrawInfo(area) {
  const r = area.kind === 'figure' ? area : area.inside || area;
  const w = r.x1 - r.x0, h = r.y1 - r.y0;
  if (!Number.isFinite(w) || !Number.isFinite(h)) return {};
  const info = { size: [Math.round(w), Math.round(h)] };
  if (area.kind === 'figure' && area.origin && area.axes) {
    const { range } = drawFrame({ w: Infinity, h: Infinity }, area);
    info.data_range = { x: range.x.map((v) => round2(v)), y: range.y.map((v) => round2(v)) };
  }
  return info;
}

// ---------- geometry ----------

/** Points every `step` along a polyline, keeping its corners. */
function densify(points, step = 2) {
  const out = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [x0, y0] = points[i], [x1, y1] = points[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
    for (let k = 0; k < n; k++) out.push([x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n]);
  }
  if (points.length) out.push(points[points.length - 1]);
  return out;
}

/**
 * A smooth curve through all points (centripetal Catmull-Rom, which does not
 * loop or overshoot at uneven spacing). `closed` joins the end to the start
 * smoothly, e.g. a hysteresis loop.
 */
function catmullRom(points, { closed = false, step = 1.5 } = {}) {
  const pts = points.filter((p, i) => !i || Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) > 1e-6);
  if (closed && pts.length > 2 && Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]) < 1e-6) pts.pop();
  if (pts.length < 3) return closed && pts.length === 2 ? [...pts, pts[0]] : pts.slice();
  const n = pts.length;
  const at = (i) => (closed ? pts[(i + n) % n] : pts[clamp(i, 0, n - 1)]);
  const out = [pts[0]];
  const segments = closed ? n : n - 1;
  for (let i = 0; i < segments; i++) {
    let p0 = at(i - 1);
    const p1 = at(i), p2 = at(i + 1);
    let p3 = at(i + 2);
    // Open ends: mirror the neighbour, so the curve starts in its own direction.
    if (!closed && i === 0) p0 = [2 * p1[0] - p2[0], 2 * p1[1] - p2[1]];
    if (!closed && i === segments - 1) p3 = [2 * p2[0] - p1[0], 2 * p2[1] - p1[1]];
    const d = (a, b) => Math.max(1e-4, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
    const t1 = d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3);
    const lerp = (a, b, ta, tb, t) => [a[0] + ((b[0] - a[0]) * (t - ta)) / (tb - ta), a[1] + ((b[1] - a[1]) * (t - ta)) / (tb - ta)];
    const steps = Math.max(4, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step));
    for (let k = 1; k <= steps; k++) {
      const t = t1 + ((t2 - t1) * k) / steps;
      const a1 = lerp(p0, p1, 0, t1, t), a2 = lerp(p1, p2, t1, t2, t), a3 = lerp(p2, p3, t2, t3, t);
      const b1 = lerp(a1, a2, 0, t2, t), b2 = lerp(a2, a3, t1, t3, t);
      out.push(k === steps ? p2 : lerp(b1, b2, t1, t2, t));
    }
  }
  return out;
}

/** The two wings of an arrowhead at `tip`, coming from `from`. */
function arrowWings(from, tip, len) {
  const a = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
  return [-0.42, 0.42].map((s) => [tip[0] - len * Math.cos(a + s), tip[1] - len * Math.sin(a + s)]);
}

/** Dashes along a polyline: a list of short polylines. */
function dashes(points, dash, gap) {
  const out = [];
  let cur = [], left = dash, on = true;
  for (let i = 0; i < points.length - 1; i++) {
    let [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    let len = Math.hypot(x1 - x0, y1 - y0);
    if (on && !cur.length) cur.push([x0, y0]);
    while (len > 1e-9) {
      const take = Math.min(left, len);
      const t = take / len;
      x0 += (x1 - x0) * t; y0 += (y1 - y0) * t; len -= take; left -= take;
      if (on) cur.push([x0, y0]);
      if (left <= 1e-9) {
        if (on) { out.push(cur); cur = []; } else cur = [[x0, y0]];
        on = !on;
        left = on ? dash : gap;
      }
    }
  }
  if (on && cur.length > 1) out.push(cur);
  return out;
}

/**
 * Orthogonal wire from a to b. `da`, `db`: the direction each end's lead
 * points out of its symbol ([±1, 0], [0, ±1]) or null. The wire first steps
 * out `stub` along the lead, never doubles back over the part, and avoids the
 * `obstacles` (symbol boxes) when a free route with few bends exists. With
 * `bounds` (the area), leads step out only as far as there is room and
 * routes that leave the area are taken only when nothing else exists.
 */
function routeWire(a, da, b, db, { obstacles = [], stub = 6, bounds = null } = {}) {
  const near = (u, v) => Math.abs(u - v) < 0.01;
  const room = (pt, d) => {
    if (!bounds) return stub;
    const space = d[0] > 0 ? bounds.x1 - pt[0] : d[0] < 0 ? pt[0] - bounds.x0 : d[1] > 0 ? bounds.y1 - pt[1] : pt[1] - bounds.y0;
    return space > 0.5 ? Math.min(stub, space) : stub;
  };
  const step = (pt, d) => { const s = room(pt, d); return [pt[0] + d[0] * s, pt[1] + d[1] * s]; };
  const p = da ? step(a, da) : a;
  const q = db ? step(b, db) : b;
  const out = (pt) => bounds && !(pt[0] >= bounds.x0 - 0.5 && pt[0] <= bounds.x1 + 0.5 && pt[1] >= bounds.y0 - 0.5 && pt[1] <= bounds.y1 + 0.5);
  const dirOf = (u, v) => [Math.sign(v[0] - u[0]), Math.sign(v[1] - u[1])];
  const tidy = (pts) => {
    const out = [];
    for (const pt of pts) {
      const last = out.at(-1), prev = out.at(-2);
      if (last && near(last[0], pt[0]) && near(last[1], pt[1])) continue;
      if (prev && ((near(prev[0], last[0]) && near(last[0], pt[0])) || (near(prev[1], last[1]) && near(last[1], pt[1])))) out[out.length - 1] = pt;
      else out.push(pt);
    }
    return out;
  };
  const hits = (u, v, o) => Math.max(u[0], v[0]) > o.x0 + 0.5 && Math.min(u[0], v[0]) < o.x1 - 0.5
    && Math.max(u[1], v[1]) > o.y0 + 0.5 && Math.min(u[1], v[1]) < o.y1 - 0.5;
  const xs = [(p[0] + q[0]) / 2, p[0], q[0]], ys = [(p[1] + q[1]) / 2, p[1], q[1]];
  // Corridors around the (at most 10) parts near the wire; only parts in reach count as obstacles.
  const span = { x0: Math.min(a[0], b[0], p[0], q[0]) - 3 * stub, x1: Math.max(a[0], b[0], p[0], q[0]) + 3 * stub,
    y0: Math.min(a[1], b[1], p[1], q[1]) - 3 * stub, y1: Math.max(a[1], b[1], p[1], q[1]) + 3 * stub };
  const meets = (o, r) => o.x1 > r.x0 && o.x0 < r.x1 && o.y1 > r.y0 && o.y0 < r.y1;
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const nearby = obstacles.filter((o) => meets(o, span))
    .sort((m, n) => Math.hypot(m.x0 + m.x1 - 2 * mid[0], m.y0 + m.y1 - 2 * mid[1]) - Math.hypot(n.x0 + n.x1 - 2 * mid[0], n.y0 + n.y1 - 2 * mid[1]))
    .slice(0, 10);
  // Ends facing each other on one line need a corridor beside it (a U-route).
  if (near(p[1], q[1])) ys.push(p[1] - stub, p[1] + stub);
  if (near(p[0], q[0])) xs.push(p[0] - stub, p[0] + stub);
  for (const o of nearby) { xs.push(o.x0 - stub, o.x1 + stub); ys.push(o.y0 - stub, o.y1 + stub); }
  // A corridor squeezed between a part and the area's edge, when the full one does not fit.
  if (bounds) {
    for (const v of xs.slice()) if (v < bounds.x0 || v > bounds.x1) xs.push(clamp(v, bounds.x0, bounds.x1));
    for (const v of ys.slice()) if (v < bounds.y0 || v > bounds.y1) ys.push(clamp(v, bounds.y0, bounds.y1));
  }
  const reach = { x0: Math.min(...xs, a[0], b[0]), x1: Math.max(...xs, a[0], b[0]), y0: Math.min(...ys, a[1], b[1]), y1: Math.max(...ys, a[1], b[1]) };
  obstacles = obstacles.filter((o) => meets(o, { x0: reach.x0 - 1, y0: reach.y0 - 1, x1: reach.x1 + 1, y1: reach.y1 + 1 }));
  const middles = [[p, q], [p, [xs[0], p[1]], [xs[0], q[1]], q], [p, [p[0], ys[0]], [q[0], ys[0]], q], [p, [q[0], p[1]], q], [p, [p[0], q[1]], q]];
  for (const x of xs.slice(1)) middles.push([p, [x, p[1]], [x, q[1]], q]);
  for (const y of ys.slice(1)) middles.push([p, [p[0], y], [q[0], y], q]);
  // Detours around a box: out along one axis, across, and back in.
  for (const x of xs) for (const y of ys) middles.push([p, [p[0], y], [x, y], [x, q[1]], q], [p, [x, p[1]], [x, y], [q[0], y], q]);
  let best = null;
  for (const middle of middles) {
    const route = tidy([a, ...middle, b]);
    // Orthogonal only, and no U-turn anywhere (e.g. back over the part).
    let ok = route.slice(1).every((v, i) => near(v[0], route[i][0]) || near(v[1], route[i][1]));
    for (let i = 2; ok && i < route.length; i++) {
      const d1 = dirOf(route[i - 2], route[i - 1]), d2 = dirOf(route[i - 1], route[i]);
      if (d1[0] === -d2[0] && d1[1] === -d2[1]) ok = false;
    }
    if (ok && da && route.length > 1) { const d = dirOf(route[0], route[1]); ok = d[0] === da[0] && d[1] === da[1]; }
    if (ok && db && route.length > 1) { const d = dirOf(route.at(-1), route.at(-2)); ok = d[0] === db[0] && d[1] === db[1]; }
    if (!ok) continue;
    let crossings = 0, length = 0;
    for (let i = 1; i < route.length; i++) {
      length += Math.abs(route[i][0] - route[i - 1][0]) + Math.abs(route[i][1] - route[i - 1][1]);
      for (const o of obstacles) if (hits(route[i - 1], route[i], o)) crossings++;
    }
    const score = (route.some(out) ? 1e9 : 0) + crossings * 1e6 + (route.length - 2) * 1e3 + length;
    if (!best || score < best.score - 1e-6) best = { route, score };
  }
  return best ? best.route : tidy([a, p, [q[0], p[1]], q, b]);
}

// ---------- the drawing ----------

const OFFSETS = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0], ne: [1, -1], nw: [-1, -1], se: [1, 1], sw: [-1, 1], c: [0, 0] };
const POSITIONS = Object.keys(OFFSETS);
/** The compass position (n, ne, e, ...) a vector points to, on the page (y down). */
function compassOf([x, y]) {
  const k = ((Math.round(Math.atan2(y, x) / (Math.PI / 4)) % 8) + 8) % 8;
  return ['e', 'se', 's', 'sw', 'w', 'nw', 'n', 'ne'][k];
}

// Hard limits per call, checked before any geometry is expanded.
const MAX_STROKES = 2000;
const MAX_POINTS = 100000;

const lengthOf = (pts) => pts.reduce((sum, p, i) => (i ? sum + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);

/**
 * items → { strokes, texts, problems, drawn }. An item that does not fit
 * the frame or is malformed is left out and named in `problems`.
 */
function buildDrawing(items, { frame, color = '#000000', ff, measure, newId }) {
  const pen = frame.pen;
  const { region } = frame;
  const outside = frame.kind === 'page' ? 'it goes off the page'
    : 'it goes outside the area; keep coordinates inside it (see size / data_range in read_notebook)';
  const within = (r, [x, y], margin = 0.5) => x >= r.x0 - margin && x <= r.x1 + margin && y >= r.y0 - margin && y <= r.y1 + margin;
  const textWidth = (text, fs) => (measure ? measure(text, { fs, ff }) : [...text].length * fs * 0.55);

  // What this call has used so far, and what the current item adds.
  const used = { points: 0, strokes: 0 };
  let pending = { points: 0, strokes: 0 };
  const spend = (points, strokes) => {
    if (used.points + pending.points + points > MAX_POINTS || used.strokes + pending.strokes + strokes > MAX_STROKES) {
      throw new Error(`the drawing is too large (at most ${MAX_STROKES} strokes and ${MAX_POINTS} points per call); simplify it or draw it in several calls`);
    }
    pending.points += points;
    pending.strokes += strokes;
  };
  // Densified points of a polyline, counted before they are made.
  const expected = (pts, step) => pts.length + Math.ceil(lengthOf(pts) / step);

  const stroke = (points, { width = pen, fill = false, counted = false } = {}) => {
    spend(expected(points, 2), counted ? 0 : 1);
    return {
      id: newId(), t: 'pen', c: color, s: width, np: 1, sh: 1, ...(fill ? { f: color } : {}),
      p: densify(points).flatMap(([x, y]) => [round2(x), round2(y), 0.5]),
    };
  };
  const headLen = Math.max(4, pen * 3.5 + 1.5);
  // Every input point is mapped and checked here, before anything is built from it.
  const map = (p, what = 'point', rect = region) => {
    if (!isPoint(p)) throw new Error(`${what} must be [x, y] numbers`);
    const out = frame.map(p);
    if (!isPoint(out) || !within(rect, out)) throw new Error(outside);
    return out;
  };
  const positionOf = (position, fallback) => {
    if (position == null) return fallback;
    if (!Object.hasOwn(OFFSETS, position)) throw new Error(`position must be one of ${POSITIONS.join(', ')}`);
    return position;
  };
  const label = (text, anchor, position = 'c', size) => {
    const raw = String(text ?? '').trim();
    if (!raw) return null;
    if (raw.length > 120) throw new Error('labels are short (at most 120 characters)');
    if (!isPoint(anchor)) throw new Error(outside);
    const fs = isNum(size) ? clamp(size, 6, 28) : frame.fs;
    const html = inlineHtml(raw);
    const plain = richToPlain(html);
    const w = round2(clamp(textWidth(plain, fs) + 2, 2, 2000)), h = round2(fs * LINE_H);
    const [dx, dy] = OFFSETS[positionOf(position, 'c')];
    const gap = 2.5;
    const L = frame.labels;
    const x = clamp(anchor[0] + dx * (gap + w / 2) - w / 2, L.x0, Math.max(L.x0, L.x1 - w));
    const y = clamp(anchor[1] + dy * (gap + h / 2) - h / 2, L.y0, Math.max(L.y0, L.y1 - h));
    return {
      id: newId(), x: round2(x), y: round2(y), w, h, fs, c: color, text: plain, ff, b: false, i: false, u: false, lines: 1, aw: true,
      ...(html !== plain || /[<&]/.test(plain) ? { html } : {}),
    };
  };
  const pointsOf = (item, min = 2) => {
    if (!Array.isArray(item.points) || item.points.length < min || item.points.length > 2000) throw new Error(`points must be a list of ${min} to 2000 [x, y] pairs`);
    return item.points.map((p) => map(p));
  };
  const lineStrokes = (pts, dashed) => {
    if (!dashed) return [stroke(pts)];
    const dash = 3 + pen * 2, gap = 2 + pen * 1.5;
    spend(0, Math.ceil(lengthOf(pts) / (dash + gap)) + 1);
    return dashes(pts, dash, gap).map((d) => stroke(d, { width: round2(pen * 0.8), counted: true }));
  };
  // A line from a to b with an open arrowhead at b, as one stroke.
  const arrowStroke = (a, b) => {
    const [w1, w2] = arrowWings(a, b, headLen);
    return stroke([a, b, w1, b, w2]);
  };
  const scaleOf = (item) => (isNum(item.scale) ? clamp(item.scale, 0.3, 4) : 1);

  // Symbols first, so wires can refer to their pins in any order.
  const placed = new Map(), parts = new Map();
  const results = items.map((item) => {
    try {
      if (!item || typeof item !== 'object') throw new Error('each item is an object with a "type"');
      if (!ITEM_TYPES.includes(item.type)) throw new Error(`unknown type "${item?.type}"; use one of ${ITEM_TYPES.join(', ')}`);
      if (item.type !== 'symbol') return null;
      const sym = placeSymbol(item.symbol, map(item.at, 'at'), { rotation: item.rotation ?? 0, size: 12 * scaleOf(item), mirror: item.mirror === true });
      const id = item.id == null ? '' : String(item.id);
      if (id && placed.has(id)) throw new Error(`the id "${id}" is used twice`);
      if (id) placed.set(id, sym);
      parts.set(item, { sym, obstacle: item.symbol !== 'node' });
      return { sym };
    } catch (err) { return { error: err.message }; }
  });

  const pinAt = (ref) => {
    if (isPoint(ref)) return { at: map(ref), dir: null };
    const m = /^(.+)\.([^.]+)$/.exec(String(ref ?? ''));
    const sym = m && placed.get(m[1]);
    if (!sym) throw new Error(`"${ref}" is not a pin; use "<symbol id>.<pin>", e.g. "R1.2", or [x, y]`);
    const name = Object.hasOwn(sym.pins, m[2]) ? m[2] : m[2].toLowerCase();
    if (!Object.hasOwn(sym.pins, name)) throw new Error(`${m[1]} has no pin "${m[2]}"; its pins are ${Object.keys(sym.pins).join(', ')}`);
    return sym.pins[name];
  };

  const draw = (item, pre) => {
    switch (item.type) {
      case 'axes': {
        map(item.origin, 'origin');
        if (!isNum(item.x_to) || !isNum(item.y_to)) throw new Error('axes need x_to and y_to (where the arrows end)');
        const [ox, oy] = item.origin;
        const x0 = map([isNum(item.x_from) ? item.x_from : ox, oy], 'x_from'), x1 = map([item.x_to, oy], 'x_to');
        const y0 = map([ox, isNum(item.y_from) ? item.y_from : oy], 'y_from'), y1 = map([ox, item.y_to], 'y_to');
        if (Math.hypot(x1[0] - x0[0], x1[1] - x0[1]) < 8 || Math.hypot(y1[0] - y0[0], y1[1] - y0[1]) < 8) throw new Error('the axes are too short');
        return {
          strokes: [arrowStroke(x0, x1), arrowStroke(y0, y1)],
          texts: [label(item.x_label, x1, 'sw'), label(item.y_label, y1, 'e')],
        };
      }
      case 'line': return { strokes: lineStrokes([map(item.from, 'from'), map(item.to, 'to')], item.dashed), texts: [] };
      case 'polyline': {
        const pts = pointsOf(item);
        if (item.closed) pts.push(pts[0]);
        return { strokes: lineStrokes(pts, item.dashed), texts: [] };
      }
      case 'curve': {
        const pts = pointsOf(item);
        spend(4 * pts.length + Math.ceil(lengthOf(pts) * 1.6 / 1.5), 0); // the curve's own samples, before making them
        return { strokes: lineStrokes(catmullRom(pts, { closed: !!item.closed }), item.dashed), texts: [] };
      }
      case 'arrow': {
        const a = map(item.from, 'from'), b = map(item.to, 'to');
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 4) throw new Error('the arrow is too short');
        return { strokes: [arrowStroke(a, b)], texts: [label(item.label, a, positionOf(item.position, compassOf([a[0] - b[0], a[1] - b[1]])))] };
      }
      case 'point': {
        const p = map(item.at, 'at');
        const position = positionOf(item.position, 'ne');
        const r = Math.max(1.4, pen * 1.4);
        const dot = Array.from({ length: 13 }, (_, i) => [p[0] + r * Math.cos((i / 12) * 2 * Math.PI), p[1] + r * Math.sin((i / 12) * 2 * Math.PI)]);
        return { strokes: [stroke(dot, { width: round2(pen * 0.8), fill: true })], texts: [label(item.label, p, position)] };
      }
      case 'text': {
        if (!String(item.text ?? '').trim()) throw new Error('text is empty');
        return { strokes: [], texts: [label(item.text, map(item.at, 'at', frame.labels), positionOf(item.position, 'c'), item.size)] };
      }
      case 'symbol': {
        const { sym } = pre;
        const width = round2(clamp(pen * Math.sqrt(scaleOf(item)), 0.8, 2));
        const { box } = sym;
        const position = positionOf(item.position, box.x1 - box.x0 >= box.y1 - box.y0 ? 'n' : 'e');
        const side = OFFSETS[position];
        const anchor = [
          side[0] < 0 ? box.x0 : side[0] > 0 ? box.x1 : (box.x0 + box.x1) / 2,
          side[1] < 0 ? box.y0 : side[1] > 0 ? box.y1 : (box.y0 + box.y1) / 2,
        ];
        return {
          strokes: [...sym.paths.filter((p) => p.length > 1).map((p) => stroke(p, { width })),
            ...sym.fills.map((p) => stroke(p, { width: round2(width * 0.6), fill: true }))],
          texts: [label(item.label, anchor, position)],
        };
      }
      case 'wire': {
        const from = pinAt(item.from), to = pinAt(item.to);
        if (item.via != null && (!Array.isArray(item.via) || item.via.length > 50)) throw new Error('via is a list of [x, y] corner points');
        const stops = [from, ...(item.via || []).map((p) => ({ at: map(p, 'via'), dir: null })), to];
        const obstacles = [...parts.values()].filter((part) => part.obstacle && part.drawn).map((part) => part.sym.box);
        const pts = [stops[0].at];
        for (let i = 1; i < stops.length; i++) {
          const a = stops[i - 1], b = stops[i];
          pts.push(...routeWire(a.at, i === 1 ? a.dir : null, b.at, i === stops.length - 1 ? b.dir : null, { obstacles, bounds: region }).slice(1));
        }
        if (!pts.every((p) => within(region, p))) throw new Error(outside);
        return { strokes: lineStrokes(pts, item.dashed), texts: [] };
      }
      default: throw new Error('unknown type');
    }
  };

  const strokes = [], texts = [];
  const inside = (st) => {
    for (let i = 0; i < st.p.length; i += 3) if (!within(region, [st.p[i], st.p[i + 1]])) return false;
    return true;
  };
  let drawn = 0;
  // Symbols before wires, so a wire never ends at a symbol that is left out.
  const order = items.map((_, i) => i).sort((a, b) => (items[b]?.type === 'symbol') - (items[a]?.type === 'symbol') || a - b);
  const failed = new Map();
  for (const index of order) {
    const item = items[index], pre = results[index];
    pending = { points: 0, strokes: 0 };
    try {
      if (pre?.error) throw new Error(pre.error);
      const out = draw(item, pre);
      if (!out.strokes.every(inside)) throw new Error(outside);
      strokes.push(...out.strokes);
      texts.push(...out.texts.filter(Boolean));
      used.points += pending.points;
      used.strokes += pending.strokes;
      if (parts.has(item)) parts.get(item).drawn = true;
      drawn++;
    } catch (err) {
      if (pre?.sym && item.id != null && placed.get(String(item.id)) === pre.sym) placed.delete(String(item.id));
      failed.set(index, `item ${index + 1}${item && item.type ? ` (${item.type})` : ''}: ${err.message}`);
    }
  }
  const problems = [...failed.keys()].sort((a, b) => a - b).map((i) => failed.get(i));
  return { strokes, texts, problems, drawn };
}

module.exports = { ITEM_TYPES, POSITIONS, MAX_STROKES, MAX_POINTS, compassOf, SYMBOL_NAMES, drawFrame, areaDrawInfo, catmullRom, densify, dashes, routeWire, buildDrawing };
