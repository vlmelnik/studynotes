'use strict';
// Worksheet geometry from PDF.js, in the same page units as notebook objects.
const { imageRects, mul } = require('./pdf-images');
const { contentBoxes } = require('./notes-layout');

const PAD = 4;
const point = ([a, b, c, d, x, y], u, v) => [a * u + c * v + x, b * u + d * v + y];
const bounds = (points) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of points) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y);
    x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return { x0, y0, x1, y1 };
};
const inset = (r, n) => ({ x0: r.x0 + n, y0: r.y0 + n, x1: r.x1 - n, y1: r.y1 - n });
const overlaps = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const close = (a, b, tolerance = 0.6) => Math.abs(a - b) <= tolerance;
const samePoint = (a, b, tolerance) => close(a[0], b[0], tolerance) && close(a[1], b[1], tolerance);

// PDF.js 6 packs paths, including PDF's re operator, into constructPath.
function pathsOf(buffer, ctm) {
  const paths = [];
  let path;
  for (let i = 0; i < buffer.length;) {
    const op = buffer[i++];
    if (op === 0) { // moveTo
      path = { points: [point(ctm, buffer[i++], buffer[i++])], closed: false, curved: false };
      paths.push(path);
    } else if (op === 4) { // closePath
      if (path) path.closed = true;
    } else {
      const count = op === 1 ? 1 : op === 2 ? 3 : op === 3 ? 2 : 0;
      if (!count) break;
      for (let p = 0; p < count; p++) {
        const pt = point(ctm, buffer[i++], buffer[i++]);
        if (path) path.points.push(pt);
      }
      if (path && count > 1) path.curved = true;
    }
  }
  return paths;
}

function rectangle(points, closed, r) {
  const loop = samePoint(points[0], points.at(-1));
  if ((!closed && !loop) || points.length - Number(loop) !== 4) return false;
  const corners = points.slice(0, 4);
  return [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]].every((p) => corners.some((q) => samePoint(p, q)))
    && corners.every((p, i) => close(p[0], corners[(i + 1) % 4][0]) || close(p[1], corners[(i + 1) % 4][1]));
}

const isVisibleColor = (color) => !['#ffffff', '#fff', 'white', 'transparent'].includes(String(color).toLowerCase());

function pageGraphics({ fnArray, argsArray }, OPS, viewport) {
  const marks = imageRects(fnArray, argsArray, OPS, viewport.transform, { minSide: 0 });
  const boxes = [], lines = [], stack = [];
  const fillStroke = new Set([OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  let state = { ctm: viewport.transform, width: 1, fill: true, stroke: true, fillAlpha: 1, strokeAlpha: 1 };
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i], args = argsArray[i];
    if (fn === OPS.save || fn === OPS.paintFormXObjectBegin) stack.push(state);
    if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) state = stack.pop() || state;
    const transform = fn === OPS.transform ? args : fn === OPS.paintFormXObjectBegin ? args?.[0] : null;
    if (transform?.length === 6) state = { ...state, ctm: mul(state.ctm, transform) };
    if (fn === OPS.setLineWidth) state = { ...state, width: args[0] };
    if (fn === OPS.setFillRGBColor) state = { ...state, fill: isVisibleColor(args[0]) };
    if (fn === OPS.setStrokeRGBColor) state = { ...state, stroke: isVisibleColor(args[0]) };
    if (fn === OPS.setFillTransparent || fn === OPS.setStrokeTransparent) {
      state = { ...state, [fn === OPS.setFillTransparent ? 'fill' : 'stroke']: false };
    }
    if (fn === OPS.setFillColorN || fn === OPS.setStrokeColorN) {
      state = { ...state, [fn === OPS.setFillColorN ? 'fill' : 'stroke']: true };
    }
    if (fn === OPS.setGState) for (const [key, value] of args[0]) {
      if (key === 'ca' || key === 'CA') state = { ...state, [key === 'ca' ? 'fillAlpha' : 'strokeAlpha']: value };
    }
    if (fn !== OPS.constructPath) continue;

    const [paint, [buffer]] = args;
    if (!buffer || paint === OPS.endPath) continue;
    const { ctm, width } = state;
    const radius = Math.max(0.5, width * Math.max(Math.hypot(ctm[0], ctm[1]), Math.hypot(ctm[2], ctm[3])) / 2);
    const stroke = state.stroke && state.strokeAlpha > 0 && (paint === OPS.stroke || paint === OPS.closeStroke || fillStroke.has(paint));
    const fill = state.fill && state.fillAlpha > 0 && (paint === OPS.fill || paint === OPS.eoFill || fillStroke.has(paint));
    if (!stroke && !fill) continue;
    const edge = (a, b, shaft, mark = { ...inset(bounds([a, b]), -radius), stroke: true }) => {
      lines.push({ a, b, shaft, mark });
      return mark;
    };
    for (const { points, curved, closed } of pathsOf(buffer, ctm)) {
      if (points.length < 2) continue;
      const r = bounds(points);
      const w = r.x1 - r.x0, h = r.y1 - r.y0;
      if (stroke && !fill && !curved) {
        const edges = [];
        for (let j = 1; j < points.length; j++) edges.push(edge(points[j - 1], points[j], true));
        if (closed && !samePoint(points[0], points.at(-1))) edges.push(edge(points.at(-1), points[0], true));
        for (const mark of edges) marks.push(mark);
        if (w >= 60 && h >= 20 && rectangle(points, closed, r)
          && !(w > viewport.width * 0.85 && h > viewport.height * 0.8)) boxes.push({ ...r, radius, edges });
      } else {
        const mark = inset(r, stroke ? -radius : 0);
        marks.push(mark);
        // A small filled arrowhead contributes wings, but never a shaft.
        const n = points.length - Number(samePoint(points[0], points.at(-1)));
        if (fill && !curved && n >= 3 && n <= 4 && w <= 24 && h <= 24) {
          for (let j = 0; j < n; j++) edge(points[j], points[(j + 1) % n], false, mark);
        }
      }
    }
  }
  return { marks, boxes, lines };
}

function boxesWithoutTables(boxes) {
  const neighbors = boxes.map(() => ({}));
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      if (close(a.y0, b.y0) && close(a.y1, b.y1)) {
        if (close(a.x1, b.x0)) { neighbors[i].right = j; neighbors[j].left = i; }
        if (close(a.x0, b.x1)) { neighbors[i].left = j; neighbors[j].right = i; }
      }
      if (close(a.x0, b.x0) && close(a.x1, b.x1)) {
        if (close(a.y1, b.y0)) { neighbors[i].down = j; neighbors[j].up = i; }
        if (close(a.y0, b.y1)) { neighbors[i].up = j; neighbors[j].down = i; }
      }
    }
  }
  const table = new Set();
  for (const [i, { left, right, down }] of neighbors.entries()) {
    if ((left != null && right != null)
      || (right != null && down != null && neighbors[right].down != null && neighbors[right].down === neighbors[down].right)) {
      const queue = [i];
      for (const cell of queue) {
        if (table.has(cell)) continue;
        table.add(cell);
        queue.push(...Object.values(neighbors[cell]));
      }
    }
  }
  return boxes.filter((_, i) => !table.has(i));
}

function textMarks({ items, styles }, transform) {
  return items.filter((it) => it.str?.trim() && it.width > 0).map((it) => {
    const tx = mul(transform, it.transform);
    const [a, b, c, d, x, y] = tx;
    const scale = Math.hypot(a, b) || 1;
    const w = it.width * Math.hypot(transform[0], transform[1]) / scale;
    const style = styles?.[it.fontName];
    const asc = style?.ascent || 0.88, desc = style?.descent || -0.22;
    return {
      ...bounds([desc, asc].flatMap((f) => [[x + c * f, y + d * f], [x + a * w + c * f, y + b * w + d * f]])),
      base: y, size: Math.hypot(c, d), text: it.str.trim(),
    };
  });
}

function rowsOf(text) {
  const rows = [];
  for (const t of text.slice().sort((a, b) => a.base - b.base || a.x0 - b.x0)) {
    const row = rows.at(-1);
    if (row && close(row.base, t.base, 2)) row.parts.push(t);
    else rows.push({ base: t.base, size: t.size, parts: [t] });
  }
  return rows.map(({ parts, size }) => ({
    y0: Math.min(...parts.map((p) => p.y0)), y1: Math.max(...parts.map((p) => p.y1)), size, parts,
    text: parts.sort((a, b) => a.x0 - b.x0).map((p) => p.text).join(' '),
  }));
}

function figuresOf(lines, marks) {
  // Only short diagonals can be the two wings of an arrowhead.
  const wings = new Map(), shafts = [[], []];
  const bucket = (p) => p.map((c) => Math.floor(c / 4));
  const addWing = (tip, end, mark) => {
    const key = bucket(tip).join(',');
    if (!wings.has(key)) wings.set(key, []);
    wings.get(key).push({ tip, end, mark });
  };
  for (const l of lines) {
    const { a, b, shaft, mark } = l;
    const dx = Math.abs(a[0] - b[0]), dy = Math.abs(a[1] - b[1]);
    if (shaft && dx >= 50 && dy <= 0.6) shafts[0].push(l);
    if (shaft && dy >= 30 && dx <= 0.6) shafts[1].push(l);
    if (dx >= 1 && dy >= 1 && dx <= 22 && dy <= 22) {
      addWing(a, b, mark);
      addWing(b, a, mark);
    }
  }
  const headed = (axis, sign) => shafts[axis].flatMap((line) => {
    const other = 1 - axis;
    const [start, tip] = sign * line.a[axis] < sign * line.b[axis] ? [line.a, line.b] : [line.b, line.a];
    const [bx, by] = bucket(tip);
    let low, high;
    for (let x = bx - 1; x <= bx + 1; x++) for (let y = by - 1; y <= by + 1; y++) {
      for (const p of wings.get(`${x},${y}`) || []) {
        if (!samePoint(tip, p.tip, 2) || sign * (tip[axis] - p.end[axis]) < 2) continue;
        if (!low && p.end[other] < tip[other] - 1) low = p;
        if (!high && p.end[other] > tip[other] + 1) high = p;
        if (low && high) return [{ start, tip, marks: [line.mark, low.mark, high.mark] }];
      }
    }
    return [];
  });
  const horizontal = headed(0, 1), vertical = headed(1, -1), figures = [];
  for (const x of horizontal) for (const y of vertical) {
    const origin = [y.tip[0], x.tip[1]];
    if (origin[0] < x.start[0] - 2 || origin[0] >= x.tip[0] - 25 || origin[1] > y.start[1] + 2 || origin[1] <= y.tip[1] + 20) continue;
    const r = bounds([x.start, x.tip, y.start, y.tip]);
    const interior = inset(r, PAD);
    const axes = new Set([...x.marks, ...y.marks]);
    const axisDetail = (m) => {
      const mx = (m.x0 + m.x1) / 2, my = (m.y0 + m.y1) / 2;
      const nearAxis = close(mx, origin[0], 14) || close(my, origin[1], 14);
      return nearAxis && ((m.text && m.text.length <= 4 && m.size <= 16)
        || (m.stroke && m.x1 - m.x0 <= 12 && m.y1 - m.y0 <= 12));
    };
    if (marks.some((m) => !axes.has(m) && overlaps(interior, m) && !axisDetail(m))) continue;
    figures.push({ ...r, kind: 'figure', origin, axes: { x: [x.start, x.tip], y: [y.start, y.tip] }, label: '' });
  }
  return figures;
}

const QUESTION = /^(\([a-z0-9]+\)|(?:[a-z]|\d+)[.)])(?:\s|$)/i;
const LETTER_QUESTION = /^(?:\([a-z]+\)|[a-z][.)])(?:\s|$)/i;

const surface = (r) => (r.x1 - r.x0) * (r.y1 - r.y0);
const largelyOverlaps = (a, b) => {
  const w = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const h = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  return w * h >= 0.88 * Math.min(surface(a), surface(b));
};

/** Detect in the displayed viewport, including the PDF's and the editor's rotation. */
function detectWorksheet(operators, text, OPS, viewport) {
  const { marks, boxes, lines } = pageGraphics(operators, OPS, viewport);
  const words = textMarks(text, viewport.transform);
  const areas = [];
  for (const { radius, edges, ...r } of boxesWithoutTables(boxes).sort((a, b) => surface(a) - surface(b))) {
    const inside = inset(r, Math.max(radius + 1, PAD));
    if (inside.x0 < 0 || inside.y0 < 0 || inside.x1 > viewport.width || inside.y1 > viewport.height
      || inside.y1 - inside.y0 < 12 || inside.x1 - inside.x0 < 24
      || areas.some((a) => largelyOverlaps(a, r))
      || marks.some((m) => overlaps(inside, m) && !edges.includes(m))) continue;
    const caption = words.filter((t) => overlaps(inset(r, 1), t));
    let label = '';
    if (caption.length) {
      const rows = rowsOf(caption);
      const left = Math.min(...caption.map((t) => t.x0));
      if (rows.length !== 1 || left < r.x0 - 1 || left > r.x0 + Math.min(24, (r.x1 - r.x0) * 0.24)
        || rows[0].y0 > r.y0 + 24 || rows[0].text.length > 70) continue;
      label = rows[0].text;
      inside.y0 = Math.max(inside.y0, rows[0].y1 + PAD);
      if (inside.y1 - inside.y0 < 12) continue;
    }
    areas.push({ ...r, kind: 'box', inside, label, border: radius, edges });
  }
  areas.push(...figuresOf(lines, [...marks, ...words]));
  areas.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const outside = words.filter((t) => !areas.some((a) => overlaps(t, a))).sort((a, b) => a.y0 - b.y0);
  let previousBottom = 0;
  for (let i = 0; i < areas.length;) {
    const first = areas[i];
    const row = [areas[i++]];
    while (i < areas.length && areas[i].y0 - first.y0 <= Math.min(28, (first.y1 - first.y0) / 2)
      && row.every((a) => a.x1 <= areas[i].x0 + 1 || a.x0 >= areas[i].x1 - 1)) row.push(areas[i++]);
    row.sort((a, b) => a.x0 - b.x0);
    const above = outside.filter((t) => t.y0 >= previousBottom - 2 && t.y1 <= Math.max(...row.map((a) => a.y0)) + 2);
    const inColumn = (t, a) => t.x0 >= a.x0 - 24 && t.x0 < a.x1 && t.x1 <= a.x1 + 24;
    // "Case one:" over one of several boxes in a row is that box's label. Over a
    // single box such a line is the question itself. Whole rows, so a header
    // set in several styles stays one label.
    const shared = row.filter((a) => a.kind === 'box').length > 1;
    const headers = row.map((a) => shared && a.kind === 'box' && !a.label
      && rowsOf(above.filter((t) => inColumn(t, a))).findLast((l) => l.y1 <= a.y0 + 2
        && l.y1 >= a.y0 - 26 && l.text.endsWith(':') && !QUESTION.test(l.text)));
    const used = new Set(headers.flatMap((l) => l?.parts || []));
    const stem = above.filter((t) => !used.has(t));
    const local = row.map((a) => rowsOf(stem.filter((t) => inColumn(t, a) && t.y1 <= a.y0 + 2)));
    const independent = local.filter((ls) => ls.some((l) => LETTER_QUESTION.test(l.text))).length > 1;
    for (const [j, a] of row.entries()) {
      let question = independent ? local[j] : rowsOf(stem.filter((t) => t.y1 <= a.y0 + 2));
      const letter = question.findLastIndex((l) => LETTER_QUESTION.test(l.text));
      const numbered = question.findIndex((l) => QUESTION.test(l.text));
      // A numbered list can be part of a question, including an unnumbered stem.
      const start = letter >= 0 ? letter : numbered > 0 && question[numbered - 1].size > question[numbered].size * 1.2 ? numbered : -1;
      if (start >= 0) question = question.slice(start);
      else if (question.length > 1 && question[0].size > question[1].size * 1.2) question = question.slice(1);
      a.question = question.map((l) => l.text).join('\n');
      a.label ||= headers[j]?.text || QUESTION.exec(a.question)?.[1] || '';
    }
    areas.splice(i - row.length, row.length, ...row);
    previousBottom = Math.max(previousBottom, ...row.map((a) => a.y1));
  }
  return { areas, marks: [...marks, ...words] };
}

function areaFilled(area, data) {
  return contentBoxes(data).some((b) => overlaps(inset(area, 1), b));
}

function cachedWorksheet(cache, key, read, limit = 48) {
  let job = cache.get(key);
  if (job) cache.delete(key);
  else job = read().catch((err) => {
    if (cache.get(key) === job) cache.delete(key);
    throw err;
  });
  cache.set(key, job);
  if (cache.size > limit) cache.delete(cache.keys().next().value);
  return job;
}

const areaId = (page, index) => `p${page}:a${index + 1}`;
const answerColor = (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : '#000000';

module.exports = { detectWorksheet, cachedWorksheet, areaFilled, areaId, answerColor };
