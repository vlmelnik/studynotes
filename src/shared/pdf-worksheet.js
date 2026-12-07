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

function pageGraphics({ fnArray, argsArray }, OPS, viewport) {
  const marks = imageRects(fnArray, argsArray, OPS, viewport.transform, { minSide: 0 });
  const boxes = [], lines = [], stack = [];
  let state = { ctm: viewport.transform, width: 1 };
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i], args = argsArray[i];
    if (fn === OPS.save || fn === OPS.paintFormXObjectBegin) stack.push(state);
    if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) state = stack.pop() || state;
    const transform = fn === OPS.transform ? args : fn === OPS.paintFormXObjectBegin ? args?.[0] : null;
    if (transform?.length === 6) state = { ...state, ctm: mul(state.ctm, transform) };
    if (fn === OPS.setLineWidth) state = { ...state, width: args[0] };
    if (fn !== OPS.constructPath) continue;

    const [paint, [buffer]] = args;
    if (!buffer || paint === OPS.endPath) continue;
    const { ctm, width } = state;
    const radius = Math.max(0.5, width * Math.max(Math.hypot(ctm[0], ctm[1]), Math.hypot(ctm[2], ctm[3])) / 2);
    const stroke = paint === OPS.stroke || paint === OPS.closeStroke;
    const edge = (a, b, shaft, mark = inset(bounds([a, b]), -radius)) => {
      lines.push({ a, b, shaft, mark });
      return mark;
    };
    for (const { points, curved, closed } of pathsOf(buffer, ctm)) {
      if (points.length < 2) continue;
      const r = bounds(points);
      const w = r.x1 - r.x0, h = r.y1 - r.y0;
      if (stroke && !curved && w >= 60 && h >= 20 && rectangle(points, closed, r)
        && !(w > viewport.width * 0.85 && h > viewport.height * 0.8)) boxes.push({ ...r, radius });
      if (stroke && !curved) {
        for (let j = 1; j < points.length; j++) marks.push(edge(points[j - 1], points[j], true));
        if (closed) marks.push(edge(points.at(-1), points[0], true));
      } else {
        const mark = inset(r, -radius);
        marks.push(mark);
        // A filled triangular arrowhead contributes edges, but never a shaft.
        if (!curved && points.length === 3) {
          for (let j = 0; j < 3; j++) edge(points[j], points[(j + 1) % 3], false, mark);
        }
      }
    }
  }
  return { marks, boxes, lines };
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
    y0: Math.min(...parts.map((p) => p.y0)), y1: Math.max(...parts.map((p) => p.y1)), size,
    text: parts.sort((a, b) => a.x0 - b.x0).map((p) => p.text).join(' '),
  }));
}

function figuresOf(lines, marks) {
  // Only short diagonals can be the two wings of an arrowhead.
  const wings = lines.filter(({ a, b }) => {
    const dx = Math.abs(a[0] - b[0]), dy = Math.abs(a[1] - b[1]);
    return dx >= 1 && dy >= 1 && dx <= 22 && dy <= 22;
  });
  const headed = (axis, sign) => lines.flatMap((line) => {
    if (!line.shaft) return [];
    const other = 1 - axis;
    const [start, tip] = sign * line.a[axis] < sign * line.b[axis] ? [line.a, line.b] : [line.b, line.a];
    if (!close(start[other], tip[other]) || sign * (tip[axis] - start[axis]) < (axis === 0 ? 50 : 30)) return [];
    const points = wings.flatMap((l) => {
      const end = samePoint(tip, l.a, 2) ? l.b : samePoint(tip, l.b, 2) ? l.a : null;
      return end && sign * (tip[axis] - end[axis]) >= 2 ? [{ end, mark: l.mark }] : [];
    });
    const sides = [points.find((p) => p.end[other] < tip[other] - 1), points.find((p) => p.end[other] > tip[other] + 1)];
    return sides.every(Boolean) ? [{ start, tip, marks: [line.mark, ...sides.map((s) => s.mark)] }] : [];
  });
  const horizontal = headed(0, 1), vertical = headed(1, -1), figures = [];
  for (const x of horizontal) for (const y of vertical) {
    const origin = [y.tip[0], x.tip[1]];
    if (origin[0] < x.start[0] - 2 || origin[0] >= x.tip[0] - 25 || origin[1] > y.start[1] + 2 || origin[1] <= y.tip[1] + 20) continue;
    const r = bounds([x.start, x.tip, y.start, y.tip]);
    const interior = inset(r, PAD);
    const axes = new Set([...x.marks, ...y.marks]);
    if (marks.some((m) => !axes.has(m) && overlaps(interior, m))) continue;
    figures.push({ ...r, kind: 'figure', origin, axes: { x: [x.start, x.tip], y: [y.start, y.tip] }, label: '' });
  }
  return figures;
}

const QUESTION = /^(\([a-z0-9]+\)|(?:[a-z]|\d+)[.)])(?:\s|$)/i;

/** Detect in reading orientation before rotating the resulting editor geometry. */
function detectWorksheet(operators, text, OPS, viewport, rotation = 0) {
  const { marks, boxes, lines } = pageGraphics(operators, OPS, viewport);
  const words = textMarks(text, viewport.transform);
  const areas = [];
  for (const { radius, ...r } of boxes) {
    const inside = inset(r, Math.max(radius + 1, PAD));
    if (inside.x0 < 0 || inside.y0 < 0 || inside.x1 > viewport.width || inside.y1 > viewport.height
      || inside.y1 - inside.y0 < 12 || inside.x1 - inside.x0 < 24
      || marks.some((m) => overlaps(inside, m))) continue;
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
    if (!areas.some((a) => samePoint([a.x0, a.y0], [r.x0, r.y0]) && samePoint([a.x1, a.y1], [r.x1, r.y1]))) {
      areas.push({ ...r, kind: 'box', inside, label });
    }
  }
  areas.push(...figuresOf(lines, [...marks, ...words]));
  areas.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const outside = words.filter((t) => !areas.some((a) => overlaps(t, a)));
  let previousBottom = 0;
  for (let i = 0; i < areas.length;) {
    const first = areas[i];
    const row = [];
    while (i < areas.length && areas[i].y0 - first.y0 <= 8) row.push(areas[i++]);
    row.sort((a, b) => a.x0 - b.x0);
    const above = outside.filter((t) => t.y0 >= previousBottom - 2 && t.y1 <= first.y0 + 2);
    for (const a of row) {
      const nearby = row.length > 1 ? rowsOf(above.filter((t) => t.x0 >= a.x0 - 6 && t.x1 <= a.x1 + 6)) : [];
      let question = nearby.some((l) => QUESTION.test(l.text)) ? nearby : rowsOf(above);
      const start = question.findLastIndex((l) => QUESTION.test(l.text));
      if (start >= 0) question = question.slice(start);
      else if (question.length > 1 && question[0].size > question[1].size * 1.2) question = question.slice(1);
      a.question = question.map((l) => l.text).join('\n');
      a.label ||= QUESTION.exec(a.question)?.[1] || '';
    }
    areas.splice(i - row.length, row.length, ...row);
    previousBottom = Math.max(previousBottom, ...row.map((a) => a.y1));
  }
  const turn = ((rotation % 360) + 360) % 360;
  const rotate = ([x, y]) => turn === 90 ? [viewport.height - y, x]
    : turn === 180 ? [viewport.width - x, viewport.height - y] : turn === 270 ? [y, viewport.width - x] : [x, y];
  const rotateRect = (r) => bounds([rotate([r.x0, r.y0]), rotate([r.x1, r.y1])]);
  const result = areas.map((a) => !turn ? a : {
    ...a, ...rotateRect(a),
    ...(a.inside ? { inside: rotateRect(a.inside) } : { origin: rotate(a.origin), axes: { x: a.axes.x.map(rotate), y: a.axes.y.map(rotate) } }),
  });
  return { areas: result, marks: [...marks, ...words].map((r) => turn ? rotateRect(r) : r) };
}

function areaFilled(area, data) {
  return contentBoxes(data).some((b) => overlaps(inset(area, 1), b));
}

const areaId = (page, index) => `p${page}:a${index + 1}`;
const answerColor = (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : '#000000';

module.exports = { detectWorksheet, areaFilled, areaId, answerColor };
