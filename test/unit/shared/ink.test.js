'use strict';
const test = require('node:test');
const assert = require('node:assert');

test('live stroke = finished stroke for normal pens (nothing jumps when the pen lifts)', () => {
  const ink = require('../../../src/shared/ink');
  const p = [];
  for (let i = 0; i < 40; i++) p.push(10 + i * 2, 20 + Math.sin(i / 4) * 6, 0.5 + 0.2 * Math.sin(i / 7));
  for (const ps of [undefined, 'fountain', 'pencil', 'marker']) {
    const st = { t: 'pen', ps, s: 3, c: '#000', p };
    assert.deepStrictEqual(ink.getLiveOutline(st), ink.getOutline({ ...st }), String(ps));
  }
});

// ---- 1.6.1: line engine ----
test('1.6.1: a line never changes while it is drawn (pieces stay as they were)', () => {
  const ink = require('../../../src/shared/ink');
  const p = [];
  for (let i = 0; i < 60; i++) { const t = i / 60; p.push(100 + 30 * Math.cos(t * 7) + t * 50, 100 + 25 * Math.sin(t * 7), 0.4 + 0.3 * Math.sin(t * 5)); }
  for (const ps of ['ball', 'fountain', 'pencil', 'marker', 'neon']) {
    const part = ink.getLiveOutline({ t: 'pen', ps, c: '#000', s: 3, p: p.slice(0, 30 * 3) });
    const full = ink.getOutline({ t: 'pen', ps, c: '#000', s: 3, p: p.slice() });
    const keep = part.filter((q) => !q.circle).length > 2 ? part.findIndex((q, i) => i > 0 && !q.circle && part.slice(i + 1).every((z) => z.circle) ) : 0; // all but the newest band (it still grows)
    assert.deepStrictEqual(JSON.parse(JSON.stringify(full.slice(0, keep))), JSON.parse(JSON.stringify(part.slice(0, keep))), ps);
  }
});

test('all drawing tools vary width with stored pressure while legacy np strokes stay uniform', () => {
  const ink = require('../../../src/shared/ink');
  const heightOf = (outline) => {
    let y0 = Infinity, y1 = -Infinity;
    for (const q of outline) {
      if (q.circle) { y0 = Math.min(y0, q.circle[1] - q.circle[2]); y1 = Math.max(y1, q.circle[1] + q.circle[2]); }
      else for (const pt of q) { y0 = Math.min(y0, pt[1]); y1 = Math.max(y1, pt[1]); }
    }
    return y1 - y0;
  };
  const line = (pr) => [10, 50, pr, 60, 50, pr, 110, 50, pr];

  // Highlighter: slow (high p) wider than fast (low p), within ~±25 % of base width; legacy np stays exact base width
  const hlSlow = heightOf(ink.getOutline({ t: 'hl', sp: 1, s: 12, c: '#ff0', p: line(0.88) }));
  const hlMid = heightOf(ink.getOutline({ t: 'hl', sp: 1, s: 12, c: '#ff0', p: line(0.5) }));
  const hlFast = heightOf(ink.getOutline({ t: 'hl', sp: 1, s: 12, c: '#ff0', p: line(0.12) }));
  const hlOld = heightOf(ink.getOutline({ t: 'hl', s: 12, c: '#ff0', np: 1, p: line(0.88) }));
  assert.ok(hlSlow > hlMid && hlMid > hlFast, `hl widths: ${hlSlow} > ${hlMid} > ${hlFast}`);
  assert.ok(Math.abs(hlMid - 12) < 0.1 && Math.abs(hlOld - 12) < 0.1, `hl mid=${hlMid} old=${hlOld}`);
  assert.ok(hlSlow <= 12 * 1.3 && hlFast >= 12 * 0.7, `hl gentle range: ${hlFast}..${hlSlow}`);

  // All pen styles (including marker and neon): high p wider than low p; legacy np stays uniform for ball/marker/neon/pencil
  for (const ps of ['ball', 'fountain', 'pencil', 'marker', 'brush', 'neon']) {
    const wide = heightOf(ink.getOutline({ t: 'pen', ps, sp: 1, s: 4, c: '#000', p: line(0.88) }));
    const thin = heightOf(ink.getOutline({ t: 'pen', ps, sp: 1, s: 4, c: '#000', p: line(0.12) }));
    assert.ok(wide > thin, `${ps}: wide ${wide} should exceed thin ${thin}`);
  }
  for (const ps of ['ball', 'pencil', 'marker', 'neon']) {
    const oldW = heightOf(ink.getOutline({ t: 'pen', ps, s: 4, c: '#000', np: 1, p: line(0.5) }));
    assert.ok(Math.abs(oldW - 4) < 0.1, `legacy np ${ps}: ${oldW}`);
  }
});

test('notebooks drawn before speed width look as before (highlighter, marker and neon with stored pen pressure)', () => {
  const ink = require('../../../src/shared/ink');
  const heightOf = (outline) => {
    let y0 = Infinity, y1 = -Infinity;
    for (const q of outline) {
      if (q.circle) { y0 = Math.min(y0, q.circle[1] - q.circle[2]); y1 = Math.max(y1, q.circle[1] + q.circle[2]); }
      else for (const pt of q) { y0 = Math.min(y0, pt[1]); y1 = Math.max(y1, pt[1]); }
    }
    return y1 - y0;
  };
  const line = (pr) => [10, 50, pr, 60, 50, pr, 110, 50, pr];
  // an old highlight drawn with a pen: pressure values stored, no flag – exactly its width
  assert.ok(Math.abs(heightOf(ink.getOutline({ t: 'hl', s: 12, c: '#ff0', p: line(0.9) })) - 12) < 0.1);
  for (const ps of ['marker', 'neon']) {
    const hi = heightOf(ink.getOutline({ t: 'pen', ps, s: 4, c: '#000', p: line(0.9) }));
    const lo = heightOf(ink.getOutline({ t: 'pen', ps, s: 4, c: '#000', p: line(0.2) }));
    assert.ok(Math.abs(hi - lo) < 0.01, `old ${ps} keeps one width: ${hi} vs ${lo}`);
  }
});
