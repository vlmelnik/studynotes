'use strict';
// Export a notebook to a PDF: original PDF pages are copied unchanged and the
// notes are drawn on top as vectors (ink, shapes, text, tables) plus the
// embedded images – sharp at any zoom, small files.

const { PDFDocument, rgb, BlendMode, degrees, pushGraphicsState, popGraphicsState, setCharacterSqueeze, moveTo, lineTo, closePath, clipEvenOdd, endPath, concatTransformationMatrix, setGraphicsState, drawObject: doXObject } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const { fillFormInPlace } = require('./pdf-form');
// Ligatures would be drawn as one glyph that PDF readers can't copy/search ("ti" in "Wichtig" vanished).
const NO_LIGATURES = { liga: false, clig: false, calt: false, rlig: false, dlig: false };
const { getOutline, getSizedOutline, outlineToSvgPath, strokeLook, lighten, isClosedShape } = require('../shared/ink');
const { paperGeometry, pageBackground, exportDark, cellInk } = require('../shared/paper');
const { boxWarp, applyH, colourAt, validStops } = require('../shared/warp');
const { boxStyle, roundedRect, softOf, textMaxWidth, BOX_PAD_X, BOX_PAD_Y, BOX_BORDER } = require('../shared/textbox');
const { stacked } = require('../shared/stacking');
const { parseRich, plainToHtml, layoutRich, lineBox, inlineKey } = require('../shared/richtext');
const { listItem, LEVEL_INDENT } = require('../shared/bullets');
const { fontFiles, FALLBACK_FILE } = require('../shared/fonts');
const { strokeBBox, capsulePolygon } = require('../shared/geometry');
const { LINE_H } = require('../shared/util');

const CELL_PAD = 4;
const MAX_PDF_SIDE = 14400; // PDF page size limit (200 inches)

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const n = m ? parseInt(m[1], 16) : 0;
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

function normRotation(r) {
  return (((Math.round((r || 0) / 90) * 90) % 360) + 360) % 360;
}

// Map a point from screen/page space (origin top-left, y down, rotation
// applied, size = displayed page) to PDF user space (y up) for a page with
// the given crop box and /Rotate. Matches pdf.js viewport.convertToPdfPoint.
function makeMapper(box, rotation) {
  const { x: cx, y: cy, width: cw, height: ch } = box;
  switch (normRotation(rotation)) {
    case 90: return (x, y) => [cx + y, cy + x];
    case 180: return (x, y) => [cx + cw - x, cy + y];
    case 270: return (x, y) => [cx + cw - y, cy + ch - x];
    default: return (x, y) => [cx + x, cy + ch - y];
  }
}

// Plain-text wrapper (kept for compatibility and tests).
function wrapText(text, font, size, maxWidth) {
  const lines = layoutRich(parseRich(plainToHtml(text)), maxWidth, (t) => font.widthOfTextAtSize(t, size));
  return lines.map((l) => l.runs.map((r) => r.t).join('').trimEnd());
}

// ---------- fonts ----------
class FontBox {
  constructor(doc, readFont) {
    this.doc = doc;
    this.readFont = readFont; // (fileName) => Uint8Array
    this.fkCache = new Map();
    this.pdfCache = new Map();
  }

  async loadFk(spec) {
    let base = this.fkCache.get(spec.file);
    if (!base) {
      const bytes = await this.readFont(spec.file);
      const fk = fontkit.create(bytes);
      base = { bytes, fk, metrics: { asc: fk.ascent / fk.unitsPerEm, desc: fk.descent / fk.unitsPerEm } };
      this.fkCache.set(spec.file, base);
    }
    return {
      file: spec.file, fk: base.fk, metrics: base.metrics,
      synthBold: spec.synthBold, synthItalic: spec.synthItalic, subset: spec.subset,
    };
  }

  async embed(entry) {
    let pdfFont = this.pdfCache.get(entry.file);
    if (!pdfFont) {
      const base = this.fkCache.get(entry.file);
      pdfFont = await this.doc.embedFont(base.bytes, { subset: entry.subset, features: NO_LIGATURES });
      this.pdfCache.set(entry.file, pdfFont);
    }
    entry.pdfFont = pdfFont;
    return entry;
  }

  // Ordered fallback chain (primary → kind fallback → DejaVuSans).
  // Call embed(entry) on entries actually used so unused fallback fonts are not embedded.
  async get(ff, b, i) {
    const chain = [];
    for (const spec of fontFiles(ff, b, i)) chain.push(await this.loadFk(spec));
    return chain;
  }
}

// Split text into runs using the first font in `chain` that has each glyph
// (matching CSS per-glyph fallback: primary → kind fallback → DejaVuSans).
function splitByGlyphs(text, chain) {
  const parts = [];
  const lastFont = chain[chain.length - 1];
  for (const ch of text) {
    let font;
    if (/\s/.test(ch)) {
      font = chain[0];
    } else {
      const cp = ch.codePointAt(0);
      font = chain.find((entry) => entry.fk.hasGlyphForCodePoint(cp)) || lastFont;
    }
    const prev = parts[parts.length - 1];
    if (prev && prev.font === font) prev.t += ch; else parts.push({ t: ch, font });
  }
  return parts;
}

function measureWithChain(text, chain, size) {
  let width = 0;
  for (const part of splitByGlyphs(text, chain)) {
    width += part.font.pdfFont.widthOfTextAtSize(part.t, size);
  }
  return width;
}

/**
 * Draw rich text (html or plain) into a box.
 * map: page→pdf point mapper; k: scale factor (boards); rot: page rotation.
 */
// Rich text: per-run bold/italic/underline plus optional size, font and colour
// (<span data-fs data-ff data-c>). Lines are as tall as their largest run, like
// in the browser. `al` = left | center | right.
// What an extension's inline element gives when it is copied from the PDF: a formula its
// LaTeX in $…$ like in the app, others their own fallback text; on one line (a line break
// would be drawn as a second line over the next paragraph).
const sourceOf = (run) => {
  const t = run.ix === 'rich-paste:math' ? (run.disp ? '$$' + run.iv + '$$' : '$' + run.iv + '$') : (run.t || run.iv || '');
  return String(t).replace(/\s+/g, ' ').trim();
};

// The source of an inline picture as invisible text over its width. The gaps between words
// stay wide enough for text extraction to keep them (\cdot d ≠ \cdotd). The letters are
// squeezed at most to 60 % and otherwise set smaller: squeezed harder, two equal letters
// in a row ("rr", "}}") overlap and text extraction drops one as a duplicate.
const MIN_SQUEEZE = 0.6, WORD_GAP = 0.3;
function drawSource(page, run, chain, rfs, x0, by, map, rot, turn, k) {
  const words = sourceOf(run).split(' ').filter(Boolean);
  const iw = run.img.width - 2 * run.img.pad;
  if (!words.length || !(iw > 0)) return;
  const parts = words.map((w) => splitByGlyphs(w, chain));
  const widthOf = (ps) => ps.reduce((sum, part) => sum + part.font.pdfFont.widthOfTextAtSize(part.t, rfs), 0);
  const tw = parts.reduce((sum, ps) => sum + widthOf(ps), 0);
  if (!(tw > 0)) return;
  // at full size: iw = squeeze·tw + gaps; below MIN_SQUEEZE the size f shrinks instead
  const gaps = WORD_GAP * rfs * (words.length - 1);
  const fit = iw / (tw + gaps);
  let squeeze, f;
  if (fit >= 1) { f = 1; squeeze = (iw - gaps) / tw; } else { squeeze = Math.max(MIN_SQUEEZE, fit); f = iw / (squeeze * tw + gaps); }
  const size = rfs * f, gap = WORD_GAP * size;
  page.pushOperators(pushGraphicsState(), setCharacterSqueeze(100 * squeeze));
  let cx = x0;
  for (const ps of parts) {
    for (const part of ps) {
      const [u, v] = map(cx, by);
      page.drawText(part.t, { x: u, y: v, size: size * k, font: part.font.pdfFont, opacity: 0, rotate: degrees(normRotation(rot) - (turn || 0)) });
      cx += part.font.pdfFont.widthOfTextAtSize(part.t, size) * squeeze;
    }
    cx += gap;
  }
  page.pushOperators(popGraphicsState());
}

// List paragraphs (shared/bullets.js) like the editor: a level indents the paragraph by
// LEVEL_INDENT em of the box's text, its other lines start after the marker.
function listIndents(paras, fs, measure) {
  let cur = { indent: 0, hang: 0 };
  for (const para of paras) {
    if (!para.li) continue;
    if (!para.cont) {
      const item = para.length && !para[0].ix ? listItem(para.map((r) => r.t).join(''), para.li) : null;
      // (the marker in the paragraph's first run, as the editor measures it)
      cur = item && para[0].t.length >= item.len
        ? { indent: (para.li - 1) * LEVEL_INDENT * fs, hang: measure(para[0].t.slice(0, item.len), para[0]) }
        : { indent: 0, hang: 0 };
    }
    para.indent = cur.indent;
    para.hang = cur.hang;
  }
}

async function drawRich(page, fonts, { html, text, ff, b, i, u, fs, color, x, y, w, al, lh = LINE_H, dry = false, turn = 0, soft = 0, look = {}, inline = null, aw = false }, map, rot, k = 1) {
  const paras = parseRich(html || plainToHtml(text || ''), { b, i, u });
  // extensions' inline elements (formulas …): pictures from the renderer, else their text
  if (inline) for (const para of paras) for (const run of para) if (run.ix) run.img = await inline(inlineKey(run.ix, run.iv, run.disp, run.fs || fs, run.c || color));
  // layoutRich needs a synchronous measure: load every variant's fallback chain
  // and embed only the fonts actually hit by glyphs in this box.
  const variants = new Map();
  const vkey = (st) => `${st.ff || ff}|${!!st.b}|${!!st.i}`;
  for (const para of paras) for (const run of para) {
    const key = vkey(run);
    if (!variants.has(key)) variants.set(key, await fonts.get(run.ff || ff, !!run.b, !!run.i));
    const t = run.img ? sourceOf(run) : run.t;
    if (t) {
      for (const part of splitByGlyphs(t, variants.get(key))) {
        if (!part.font.pdfFont) await fonts.embed(part.font);
      }
    }
  }
  if (!variants.has(vkey({}))) variants.set(vkey({}), await fonts.get(ff, false, false));
  const measureCache = new Map();
  const sizeOf = (st) => st.fs || fs;
  const mSync = (t, st) => {
    if (st.img) return st.img.width - 2 * st.img.pad; // (its clear margin may overhang)
    const key = `${vkey(st)}|${sizeOf(st)}|${t}`;
    let v = measureCache.get(key);
    if (v === undefined) { v = measureWithChain(t, variants.get(vkey(st)), sizeOf(st)); measureCache.set(key, v); }
    return v;
  };
  const maxW = Math.max(4, w - 1);
  listIndents(paras, fs, mSync);
  const lines = layoutRich(paras, maxW, mSync);
  // Auto-width boxes match CSS `width: max-content; max-width: maxW`: when no
  // line wrapped, the box is only as wide as its longest line.
  const wrapped = lines.some((l, idx) => idx > 0 && l.joinBefore !== '\n');
  const alignW = aw && !wrapped ? Math.min(maxW, Math.max(0, ...lines.map((l) => l.x0 + l.width))) : maxW;
  // Like CSS line boxes: the strut is never smaller than the box's own font
  // size; pictures (formulas) sit on its baseline and grow the line only by
  // what sticks out above or below it.
  const lm = variants.get(vkey({}))[0].metrics;
  const boxOf = (line) => lineBox({ size: Math.max(fs, ...line.runs.map(sizeOf), 1), lh, asc: lm.asc, desc: lm.desc, imgs: line.runs.filter((r) => r.img).map((r) => r.img) });
  if (dry) return { h: lines.reduce((sum, line) => sum + boxOf(line).h, 0), w: alignW };
  // "Match the document": soft letters like the scan. A PDF has no blur, so
  // the letters' outlines are collected into one form that is placed several
  // times, a little shifted and faint (≈ a Gaussian blur); the real text is
  // drawn invisible on top, for search and copying.
  const acc = soft > 0 ? { ops: '', xobj: {} } : null;
  let ly = y;
  for (const line of lines) {
    const { h: lineH, base } = boxOf(line);
    const by = ly + base;
    // a display formula alone on its line is centred
    const alone = line.runs.some((r) => r.disp && r.img) && line.runs.every((r) => r.disp || !r.t.trim());
    const free = alignW - line.x0 - line.width;
    const dx = line.x0 + (al === 'center' || alone ? free / 2 : al === 'right' ? free : 0);
    for (const run of line.runs) {
      if (run.img) {
        const ix = x + dx + run.x - run.img.pad, top = by - run.img.baseline;
        const [u0, v0] = map(ix, top + run.img.height);
        page.drawImage(run.img.pdfImage, { x: u0, y: v0, width: run.img.width * k, height: run.img.height * k, rotate: degrees(normRotation(rot) - (turn || 0)) });
        // its source, invisible on top: selecting and copying the formula gives its LaTeX, search finds it
        drawSource(page, run, variants.get(vkey(run)), sizeOf(run), x + dx + run.x, by, map, rot, turn, k);
        continue;
      }
      if (!run.t.trim()) continue;
      const chain = variants.get(vkey(run));
      const rfs = sizeOf(run);
      const rcol = run.c || color;
      let cx = x + dx + run.x;
      for (const part of splitByGlyphs(run.t, chain)) {
        const pf = part.font;
        const pw = pf.pdfFont.widthOfTextAtSize(part.t, rfs);
        const [u0, v0] = map(cx, by);
        const opts = { x: u0, y: v0, size: rfs * k, font: pf.pdfFont, color: hexToRgb(rcol), rotate: degrees(normRotation(rot) - (turn || 0)) };
        if (pf.synthItalic) opts.ySkew = degrees(12); // shear x by y: slanted letters
        if (acc) {
          for (const sb of pf.synthBold ? [0, rfs * 0.035] : [0]) softWord(acc, page.doc.context, pf.fk, part.t, rfs, cx + sb, by, map, pf.synthItalic, rcol, run.c ? { warp: look.warp } : look);
          page.drawText(part.t, { ...opts, opacity: 0 });
          cx += pw;
          continue;
        }
        page.drawText(part.t, opts);
        if (pf.synthBold) {
          const [u1, v1] = map(cx + rfs * 0.035, by);
          page.drawText(part.t, { ...opts, x: u1, y: v1 });
        }
        cx += pw;
      }
      if (run.u) {
        const uy = by + rfs * 0.12;
        if (acc) {
          const t2 = Math.max(0.5 / k, rfs * 0.06) / 2, x0 = x + dx + run.x, x1 = x0 + run.w;
          const c = hexToRgb(rcol);
          acc.ops += `${c.red.toFixed(3)} ${c.green.toFixed(3)} ${c.blue.toFixed(3)} rg\n` + [[x0, uy - t2], [x1, uy - t2], [x1, uy + t2], [x0, uy + t2]]
            .map(([px, py], n) => { const [u, v] = map(...(look.warp ? look.warp(px, py) : [px, py])); return `${u.toFixed(2)} ${v.toFixed(2)} ${n ? 'l' : 'm'}\n`; }).join('') + 'h f\n';
        } else drawPolyline(page, [[x + dx + run.x, uy], [x + dx + run.x + run.w, uy]], map, rcol, Math.max(0.5, rfs * 0.06) * k);
      }
    }
    ly += lineH;
  }
  if (acc && acc.ops) {
    const ctx = page.doc.context;
    const form = page.node.newXObject('SnSoftText', ctx.register(ctx.flateStream(acc.ops, { Type: 'XObject', Subtype: 'Form', BBox: [-1e5, -1e5, 1e5, 1e5], Resources: { XObject: acc.xobj } })));
    const states = softStates(page);
    const [bu, bv] = map(0, 0);
    SOFT_RINGS.forEach(([r, n], ri) => {
      for (let q = 0; q < n; q++) {
        const ang = (q / n) * Math.PI * 2 + (r ? 0.4 : 0);
        const [u1, v1] = map(Math.cos(ang) * r * soft, Math.sin(ang) * r * soft);
        page.pushOperators(pushGraphicsState(), setGraphicsState(states[ri]), concatTransformationMatrix(1, 0, 0, 1, u1 - bu, v1 - bv), doXObject(form), popGraphicsState());
      }
    });
  }
  return ly - y;
}

// [radius in blur units, copies, opacity] – together about a Gaussian blur
const SOFT_RINGS = [[0, 1, 0.5], [0.7, 8, 0.18], [1.5, 8, 0.07]];

// The faint copies' opacities as graphics states, made once per page.
const softStateCache = new WeakMap();
function softStates(page) {
  let names = softStateCache.get(page);
  if (!names) {
    names = SOFT_RINGS.map(([, , a], k) => {
      const ref = page.doc.context.register(page.doc.context.obj({ Type: 'ExtGState', ca: a, CA: a }));
      return page.node.newExtGState(`SnSoft${k}`, ref);
    });
    softStateCache.set(page, names);
  }
  return names;
}

// Each letter's outline is stored once per document (font units) and the
// words place them: a soft page stays small.
const glyphForms = new WeakMap(); // PDF context → Map(fontkit font → Map(glyph id → ref))
function glyphForm(ctx, fk, g) {
  let byFont = glyphForms.get(ctx);
  if (!byFont) { byFont = new Map(); glyphForms.set(ctx, byFont); }
  let byId = byFont.get(fk);
  if (!byId) { byId = new Map(); byFont.set(fk, byId); }
  if (byId.has(g.id)) return byId.get(g.id);
  let ops = '', lx = 0, ly = 0;
  const n = (v) => Math.round(v);
  for (const c of g.path.commands) {
    const a = c.args;
    if (c.command === 'moveTo') { ops += `${n(a[0])} ${n(a[1])} m\n`; lx = a[0]; ly = a[1]; }
    else if (c.command === 'lineTo') { ops += `${n(a[0])} ${n(a[1])} l\n`; lx = a[0]; ly = a[1]; }
    else if (c.command === 'quadraticCurveTo') {
      // quadratic → cubic
      ops += `${n(lx + (2 / 3) * (a[0] - lx))} ${n(ly + (2 / 3) * (a[1] - ly))} ${n(a[2] + (2 / 3) * (a[0] - a[2]))} ${n(a[3] + (2 / 3) * (a[1] - a[3]))} ${n(a[2])} ${n(a[3])} c\n`;
      lx = a[2]; ly = a[3];
    } else if (c.command === 'bezierCurveTo') { ops += `${a.slice(0, 6).map(n).join(' ')} c\n`; lx = a[4]; ly = a[5]; }
    else if (c.command === 'closePath') ops += 'h\n';
  }
  const ref = ops ? ctx.register(ctx.flateStream(ops + 'f\n', { Type: 'XObject', Subtype: 'Form', BBox: [-1e4, -1e4, 1e4, 1e4], Resources: {} })) : null;
  byId.set(g.id, ref);
  return ref;
}

const fontNos = new WeakMap();
let fontCount = 0;
const fontNo = (fk) => { if (!fontNos.has(fk)) fontNos.set(fk, ++fontCount); return fontNos.get(fk); };

/** Adds the letters of `text` (filled in `color`, PDF space) to acc { ops, xobj }. */
function softWord(acc, ctx, fk, text, size, x, baseY, map, italic, color, look = {}) {
  let run;
  try { run = fk.layout(text, NO_LIGATURES); } catch { return; }
  const s = size / fk.unitsPerEm, sk = italic ? Math.tan((12 * Math.PI) / 180) : 0;
  // page → PDF is affine: its two axes
  const [ou, ov] = map(0, 0), [xu, xv] = map(1, 0), [yu, yv] = map(0, 1);
  const ax = [xu - ou, xv - ov], ay = [yu - ou, yv - ov];
  const { warp, colourOf } = look;
  let lastCol = '';
  const setCol = (c) => {
    if (c === lastCol) return;
    const col = hexToRgb(c);
    acc.ops += `${col.red.toFixed(3)} ${col.green.toFixed(3)} ${col.blue.toFixed(3)} rg\n`;
    lastCol = c;
  };
  setCol(color);
  let pen = 0;
  run.glyphs.forEach((g, k) => {
    const pos = run.positions[k];
    const ref = glyphForm(ctx, fk, g);
    if (ref) {
      const gx = x + (pen + pos.xOffset) * s, gy = baseY - pos.yOffset * s;
      // letter (font units, y up) → page: gx + (lx)·s + ly·s·sk, gy − ly·s;
      // in a perspective the page axes are the warp's local ones (per letter)
      let o = [gx, gy], ex = [1, 0], ey = [0, 1];
      if (warp) {
        const d = Math.max(0.25, size * 0.05);
        o = warp(gx, gy);
        const px = warp(gx + d, gy), py = warp(gx, gy + d);
        ex = [(px[0] - o[0]) / d, (px[1] - o[1]) / d]; ey = [(py[0] - o[0]) / d, (py[1] - o[1]) / d];
      }
      const lin = (v) => [ax[0] * v[0] + ay[0] * v[1], ax[1] * v[0] + ay[1] * v[1]]; // page vector → PDF
      const cx = lin([s * ex[0], s * ex[1]]), cy = lin([s * sk * ex[0] - s * ey[0], s * sk * ex[1] - s * ey[1]]);
      const [e, f] = map(o[0], o[1]);
      if (colourOf) setCol(colourOf(gx + (pos.xAdvance * s) / 2) || color);
      const name = `g${fontNo(fk)}_${g.id}`;
      acc.xobj[name] = ref;
      acc.ops += `q ${[cx[0], cx[1], cy[0], cy[1]].map((v) => v.toFixed(4)).join(' ')} ${e.toFixed(2)} ${f.toFixed(2)} cm /${name} Do Q\n`;
    }
    pen += pos.xAdvance;
  });
}

function svgPath(points, map, close) {
  return points.map(([px, py], idx) => {
    const [u, v] = map(px, py);
    return `${idx ? 'L' : 'M'}${u.toFixed(2)} ${(-v).toFixed(2)}`;
  }).join(' ') + (close ? ' Z' : '');
}

function drawPolyline(page, points, map, color, width) {
  page.drawSvgPath(svgPath(points, map, false), { x: 0, y: 0, borderColor: hexToRgb(color), borderWidth: width });
}

function fillRect(page, x0, y0, x1, y1, map, color) {
  page.drawSvgPath(svgPath([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], map, true), { x: 0, y: 0, color: hexToRgb(color), borderWidth: 0 });
}

// ---------- strokes ----------
function fillOutline(page, outline, map, color, opacity, blend) {
  if (!outline.multi && outline.length < 2) return;
  const pathData = outlineToSvgPath(outline, (x, y) => {
    const [u, v] = map(x, y);
    return [u, -v]; // drawSvgPath flips y
  });
  const opts = { x: 0, y: 0, color: hexToRgb(color), borderWidth: 0 };
  if (opacity < 1) opts.opacity = opacity;
  if (blend) opts.blendMode = blend;
  page.drawSvgPath(pathData, opts);
}

// Exact eraser cuts: clip the ink to outside each eraser capsule.
function withCuts(page, st, map, draw) {
  if (!Array.isArray(st.k) || !st.k.length) return draw();
  const ops = [pushGraphicsState()];
  for (const c of st.k) {
    const big = [[-1e5, -1e5], [1e5, -1e5], [1e5, 1e5], [-1e5, 1e5]];
    for (const poly of [big, capsulePolygon(c).map(([x, y]) => map(x, y))]) {
      poly.forEach(([x, y], i) => ops.push(i ? lineTo(x, y) : moveTo(x, y)));
      ops.push(closePath());
    }
    ops.push(clipEvenOdd(), endPath());
  }
  page.pushOperators(...ops);
  draw();
  page.pushOperators(popGraphicsState());
}

function drawStroke(page, st, map) {
  return withCuts(page, st, map, () => drawStrokeInk(page, st, map));
}

function drawStrokeInk(page, st, map) {
  if (st.f && isClosedShape(st)) {
    const pts = [];
    for (let i = 0; i < st.p.length; i += 3) pts.push([st.p[i], st.p[i + 1]]);
    const opts = { x: 0, y: 0, color: hexToRgb(st.f), borderWidth: 0 };
    if ((st.fa ?? 1) < 1) opts.opacity = st.fa;
    page.drawSvgPath(svgPath(pts, map, true), opts);
  }
  const look = strokeLook(st);
  if (st.t === 'hl') return fillOutline(page, getOutline(st), map, st.c, look.alpha, BlendMode.Multiply);
  if (look.glow) {
    fillOutline(page, getSizedOutline(st, 3.2), map, st.c, 0.12);
    fillOutline(page, getSizedOutline(st, 2.1), map, st.c, 0.25);
    fillOutline(page, getOutline(st), map, st.c, 1);
    fillOutline(page, getSizedOutline(st, 0.45), map, lighten(st.c, 0.65), 1);
    return;
  }
  fillOutline(page, getOutline(st), map, st.c, look.alpha);
}

// ---------- items ----------
async function drawImage(page, it, map, rot, k, images) {
  const img = await images(it.src);
  if (!img) return;
  // Bottom-left corner of the image as displayed → PDF point; rotate with the
  // page and with the picture's own rotation (it.r, clockwise on screen, about
  // its centre).
  let bx = it.x, by = it.y + it.h;
  const r = it.r || 0;
  if (r) {
    const a = (r * Math.PI) / 180, cx = it.x + it.w / 2, cy = it.y + it.h / 2;
    const dx = -it.w / 2, dy = it.h / 2;
    bx = cx + dx * Math.cos(a) - dy * Math.sin(a);
    by = cy + dx * Math.sin(a) + dy * Math.cos(a);
  }
  const [u, v] = map(bx, by);
  const opts = { x: u, y: v, width: it.w * k, height: it.h * k, rotate: degrees(normRotation(rot) - r) };
  if (it.o != null && it.o < 1) opts.opacity = it.o;
  page.drawImage(img, opts);
}

async function drawTable(page, it, map, rot, k, fonts, inline = null, dark = false) {
  const cw = it.cw || [];
  const rows = it.cells || [];
  const fs = it.fs || 12;
  const border = it.border || (dark ? '#5d6472' : '#9aa7b8');
  // Row heights: measured on screen; recompute if missing.
  let y = it.y;
  for (let r = 0; r < rows.length; r++) {
    let x = it.x;
    const rh = (it.rh && it.rh[r]) || fs * LINE_H + CELL_PAD * 2;
    for (let c = 0; c < cw.length; c++) {
      const cell = (rows[r] && rows[r][c]) || {};
      const bg = cell.bg || (it.hdr && r === 0 ? (dark ? '#343842' : '#eef2f7') : null);
      if (bg) fillRect(page, x, y, x + cw[c], y + rh, map, bg);
      if (cell.h || cell.t) {
        await drawRich(page, fonts, {
          html: cell.h, text: cell.t, ff: it.ff, b: cell.b || (it.hdr && r === 0), i: cell.i, u: cell.u,
          fs, color: cellInk(cell, it, dark), x: x + CELL_PAD, y: y + CELL_PAD, w: cw[c] - CELL_PAD * 2, inline,
        }, map, rot, k);
      }
      x += cw[c];
    }
    y += rh;
  }
  // Grid lines
  const total = cw.reduce((a, b) => a + b, 0);
  let gy = it.y;
  const lw = 0.7 * k;
  drawPolyline(page, [[it.x, gy], [it.x + total, gy]], map, border, lw);
  for (let r = 0; r < rows.length; r++) {
    gy += (it.rh && it.rh[r]) || fs * LINE_H + CELL_PAD * 2;
    drawPolyline(page, [[it.x, gy], [it.x + total, gy]], map, border, lw);
  }
  let gx = it.x;
  drawPolyline(page, [[gx, it.y], [gx, gy]], map, border, lw);
  for (const w of cw) { gx += w; drawPolyline(page, [[gx, it.y], [gx, gy]], map, border, lw); }
}

async function drawObject(page, kind, o, map, rot, ctx, k) {
  if (kind === 'item') {
    if (o.type === 'img') await drawImage(page, o, map, rot, k, ctx.images);
    else if (o.type === 'table') await drawTable(page, o, map, rot, k, ctx.fonts, ctx.inline, !!ctx.dark);
    // unknown item types (from newer versions) are skipped
    return;
  }
  if (!(o.html || (o.text && o.text.trim()))) return;
  const box = boxStyle(o);
  // Auto-width boxes use CSS `width: max-content; max-width: textMaxWidth` on screen,
  // so wrap at the page's max width rather than a potentially stale stored `o.w`.
  const w = o.aw
    ? (ctx.pageInfo ? textMaxWidth(ctx.pageInfo, o.x) : Math.max(o.w || 200, 640))
    : (o.w || 200);
  const rich = {
    html: o.html, text: o.text, ff: o.ff, b: o.b, i: o.i, u: o.u, fs: o.fs || 14, color: o.c,
    x: o.x, y: o.y, w, al: o.al, lh: o.lh || LINE_H, soft: softOf(o), inline: ctx.inline, aw: !!o.aw,
  };
  // "Match the document": the photo's perspective and light (see shared/warp.js)
  if (rich.soft > 0) {
    const H = boxWarp(o);
    if (H) rich.look = { ...rich.look, warp: (px, py) => { const [X, Y] = applyH(H, px - o.x, py - o.y); return [o.x + X, o.y + Y]; } };
    if (validStops(o.cg)) rich.look = { ...rich.look, colourOf: (px) => colourAt(o.cg, px - o.x) };
  }
  if (box) {
    // Same box model as the screen: padding inside the width, then the text.
    rich.x = o.x + BOX_PAD_X; rich.y = o.y + BOX_PAD_Y; rich.w = w - 2 * BOX_PAD_X;
  }
  let measured = null;
  if (o.r || box) measured = await drawRich(page, ctx.fonts, { ...rich, dry: true }, map, rot, k);
  const outerW = o.aw && measured ? measured.w + (box ? 2 * BOX_PAD_X : 0) : (o.w || 200);
  // A turned text box: turn every point around the box centre (like CSS rotate).
  if (o.r) {
    const bh = Math.max(o.h || 0, measured.h + (box ? 2 * BOX_PAD_Y : 0));
    const cx = o.x + outerW / 2, cy = o.y + bh / 2;
    const a = (o.r * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
    const base = map;
    map = (px, py) => base(cx + (px - cx) * ca - (py - cy) * sa, cy + (px - cx) * sa + (py - cy) * ca);
    rich.turn = o.r;
  }
  if (box) {
    const h = Math.max(o.h || 0, measured.h + 2 * BOX_PAD_Y);
    const pts = roundedRect(o.x, o.y, outerW, h, box.br);
    const path = svgPath(pts, map, true);
    if (box.bg) page.drawSvgPath(path, { x: 0, y: 0, color: hexToRgb(box.bg), borderWidth: 0 });
    if (box.bc) page.drawSvgPath(path, { x: 0, y: 0, borderColor: hexToRgb(box.bc), borderWidth: BOX_BORDER * k });
  }
  await drawRich(page, ctx.fonts, rich, map, rot, k);
}

// Same order as on screen: back objects, ink, front objects (shared/stacking.js).
async function drawContent(page, data, map, rot, ctx, k = 1) {
  for (const { kind, obj } of stacked(data, 'b')) await drawObject(page, kind, obj, map, rot, ctx, k);
  const strokes = data.strokes || [];
  for (const st of strokes) if (st.t === 'hl') drawStroke(page, st, map);
  for (const st of strokes) if (st.t !== 'hl') drawStroke(page, st, map);
  for (const { kind, obj } of stacked(data, 'f')) await drawObject(page, kind, obj, map, rot, ctx, k);
}

function drawPaper(page, pg, map, k) {
  const { paper: kind, w, h, pc, cover } = pg;
  // Cream paper is white in the PDF; dark paper and covers keep their colour.
  const bg = pageBackground({ kind: 'paper', ...pg }, true);
  if (bg.toLowerCase() !== '#ffffff') fillRect(page, 0, 0, w, h, map, bg);
  const { lines, dots, rects } = paperGeometry(kind, w, h, undefined, pc, cover);
  for (const [x, y, rw, rh, color] of rects) fillRect(page, x, y, x + rw, y + rh, map, color);
  for (const [x1, y1, x2, y2, color, width] of lines) {
    const [a, b] = map(x1, y1);
    const [c, d] = map(x2, y2);
    page.drawLine({ start: { x: a, y: b }, end: { x: c, y: d }, thickness: width * k, color: hexToRgb(color) });
  }
  for (const [x, y, r, color] of dots) {
    const [a, b] = map(x, y);
    page.drawCircle({ x: a, y: b, size: r * k, color: hexToRgb(color) });
  }
}

// Bounding box of everything on a page (for endless boards).
// sizes: optional Map text → {w, h} as laid out (auto-width boxes; the saved w can be stale).
function contentBBox(data, sizes) {
  let b = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (x0, y0, x1, y1) => { b = [Math.min(b[0], x0), Math.min(b[1], y0), Math.max(b[2], x1), Math.max(b[3], y1)]; };
  for (const st of data.strokes || []) add(...strokeBBox(st));
  for (const t of data.texts || []) {
    const s = sizes && sizes.get(t);
    add(t.x, t.y, t.x + (s ? s.w : t.w || 200), t.y + (s ? s.h : (t.lines || 1) * (t.fs || 14) * (t.lh || LINE_H)));
  }
  for (const it of data.items || []) {
    if (it.type === 'img') add(it.x, it.y, it.x + it.w, it.y + it.h);
    else if (it.type === 'table') add(it.x, it.y, it.x + (it.cw || []).reduce((a, c) => a + c, 0), it.y + (it.rh || []).reduce((a, c) => a + c, 0));
  }
  return Number.isFinite(b[0]) ? b : null;
}

/**
 * @param {object} args
 * @param {object} args.notebook   notebook.json content
 * @param {(src:string)=>Promise<Uint8Array|null>} args.readSource  bytes of a PDF source ('main' = source.pdf)
 * @param {(sources:Iterable<string>)=>Promise<void>} [args.checkSources] validates the required sources before reading any
 * @param {(name:string)=>Promise<Uint8Array>} args.readAsset       bytes of an image asset
 * @param {(file:string)=>Promise<Uint8Array>} args.readFont        bytes of a bundled font
 * @param {object} args.pages      map pageId -> { strokes, texts, items }
 * @param {string[]} [args.pageIds] subset/order of pages to export (default all)
 * Older call style ({ pdfBytes, fontBytes }) is still accepted.
 */
// Handwriting as invisible text over the ink: the PDF can be searched and the
// handwriting selected and copied as text.
const inkOf = (data) => data.strokes.filter((st) => st.t === 'pen' && !st.sh && st.p.length >= 6).map((st) => st.p.filter((_, i) => i % 3 !== 2));

// All pages in one go (the recognizer is slow to start): pageId → words.
async function recognizeInk(list, pages, inkTextAll) {
  const ids = [], groups = [];
  for (const pg of list) {
    const ink = inkOf(pages[pg.id] || { strokes: [] });
    if (ink.length) { ids.push(pg.id); groups.push(ink); }
  }
  const out = new Map();
  if (!groups.length) return out;
  try {
    const res = await inkTextAll(groups);
    ids.forEach((id, k) => out.set(id, (res[k] && res[k].words) || []));
  } catch { /* no recognizer: the export still works, without the text */ }
  return out;
}

async function drawInkText(page, words, map, ctx) {
  if (!words || !words.length) return;
  const chain = await ctx.fonts.get('sans', false, false);
  for (const w of words) {
    if (!w.text || w.w <= 0 || w.h <= 0) continue;
    const parts = splitByGlyphs(w.text, chain);
    for (const part of parts) if (!part.font.pdfFont) await ctx.fonts.embed(part.font);
    let width = 0;
    try { width = parts.reduce((s, p) => s + p.font.pdfFont.widthOfTextAtSize(p.t, 1), 0); } catch { continue; }
    if (!(width > 0)) continue;
    const size = Math.max(2, Math.min(w.w / width, w.h * 1.4));
    let cx = w.x;
    for (const part of parts) {
      const [x, y] = map(cx, w.y + w.h * 0.8);
      page.drawText(part.t, { x, y, size, font: part.font.pdfFont, opacity: 0 });
      cx += part.font.pdfFont.widthOfTextAtSize(part.t, size);
    }
  }
}

async function exportNotebook(args) {
  const { notebook, pages, pageIds } = args;
  const wanted = pageIds ? new Set(pageIds) : null;
  const list = notebook.pages.filter((p) => !wanted || wanted.has(p.id));
  if (wanted?.size && list.length !== wanted.size) throw new Error('Some selected pages are unavailable');
  if (!list.length) throw new Error('No pages to export');

  const readSource = args.readSource || (async () => args.pdfBytes);
  const readAsset = args.readAsset || (async () => null);
  const readFont = args.readFont || (async () => args.fontBytes);
  const out = await PDFDocument.create();
  out.registerFontkit(fontkit);
  out.setTitle(notebook.title || 'Notebook');
  out.setCreator('StudyNotes');
  const fonts = new FontBox(out, async (file) => {
    try { return await readFont(file); } catch { return readFont(FALLBACK_FILE); }
  });
  const imageCache = new Map();
  const images = async (src) => {
    if (!imageCache.has(src)) {
      imageCache.set(src, (async () => {
        try {
          const bytes = await readAsset(src);
          if (!bytes) return null;
          return /\.png$/i.test(src) ? await out.embedPng(bytes) : await out.embedJpg(bytes);
        } catch { return null; }
      })());
    }
    return imageCache.get(src);
  };
  // Pictures of extension inline elements (formulas …), drawn by the renderer:
  // { key: { png, width, height, baseline, pad } } in page units (pad: a clear
  // margin round the formula, outside its line box). Embedded once each.
  const inlineCache = new Map();
  const given = args.inline && typeof args.inline === 'object' ? args.inline : null;
  const inline = given ? async (key) => {
    const m = Object.prototype.hasOwnProperty.call(given, key) ? given[key] : null;
    if (!m || !m.png || !(m.width > 0) || !(m.height > 0)) return null;
    const pad = Math.min(Math.max(0, +m.pad || 0), m.width / 4, m.height / 4);
    if (!inlineCache.has(key)) inlineCache.set(key, out.embedPng(m.png).then((pdfImage) => ({ pdfImage, width: +m.width, height: +m.height, baseline: Math.min(+m.height, Math.max(0, +m.baseline || +m.height)), pad }), () => null));
    return inlineCache.get(key);
  } : null;
  const ctx = { fonts, images, inline };

  const inkWords = args.inkTextAll ? await recognizeInk(list, pages, args.inkTextAll) : new Map();
  const inkText = async (page, pg, map) => { if (inkWords.has(pg.id)) await drawInkText(page, inkWords.get(pg.id), map, ctx); };

  // Copy the PDF pages we need, per source; duplicates need their own copy.
  const copied = new Map(); // `${src}:${index}` -> [PDFPage]
  const bySource = new Map();
  for (const p of list) {
    if (p.kind !== 'pdf') continue;
    const src = p.src || 'main';
    if (!bySource.has(src)) bySource.set(src, []);
    bySource.get(src).push(p.pdfPage - 1);
  }
  if (args.checkSources) await args.checkSources(bySource.keys());
  for (const [src, idxs] of bySource) {
    const bytes = await readSource(src);
    if (!bytes) throw new Error(`PDF "${src}" is missing`);
    const fill = src === 'main' && notebook.form && Object.keys(notebook.form).length > 0;
    let doc;
    try {
      doc = await PDFDocument.load(bytes, { ignoreEncryption: !fill, updateMetadata: false });
      if (fill) {
        // copyPages flushes the form fonts without serializing the whole source.
        await fillFormInPlace(doc, notebook.form, await readFont('LiberationSans-Regular.ttf'), fontkit);
        doc.getForm().updateFieldAppearances();
      }
    } catch (err) {
      if (!fill) throw err;
      throw new Error('The form fields could not be filled (' + err.message + ')');
    }
    for (const index of idxs) {
      if (!Number.isInteger(index) || index < 0 || index >= doc.getPageCount()) {
        throw new Error(`PDF page ${index + 1} is unavailable in "${src}"`);
      }
    }
    const got = await out.copyPages(doc, idxs);
    idxs.forEach((i, k) => {
      const key = `${src}:${i}`;
      if (!copied.has(key)) copied.set(key, []);
      copied.get(key).push(got[k]);
    });
  }

  for (const pg of list) {
    const data = pages[pg.id] || { strokes: [], texts: [], items: [] };
    if (pg.kind === 'pdf') {
      const page = copied.get(`${pg.src || 'main'}:${pg.pdfPage - 1}`).shift();
      out.addPage(page);
      if (pg.rot) page.setRotation(degrees(normRotation(page.getRotation().angle + pg.rot)));
      const rotation = page.getRotation().angle;
      const box = page.getCropBox();
      const pageW = normRotation(rotation) % 180 ? box.height : box.width;
      const map = makeMapper(box, rotation);
      await drawContent(page, data, map, rotation, { ...ctx, pageInfo: { kind: 'pdf', w: pageW } });
      if (rotation === 0) await inkText(page, pg, map);
    } else if (pg.kind === 'board') {
      const sizes = new Map();
      for (const t of data.texts || []) {
        if (!t.aw || !(t.html || (t.text && t.text.trim()))) continue;
        const pad = boxStyle(t) ? 2 * BOX_PAD_X : 0, padY = boxStyle(t) ? 2 * BOX_PAD_Y : 0;
        const m = await drawRich(null, ctx.fonts, {
          html: t.html, text: t.text, ff: t.ff, b: t.b, i: t.i, u: t.u, fs: t.fs || 14, x: 0, y: 0,
          w: textMaxWidth({ kind: 'board' }, t.x) - pad, lh: t.lh || LINE_H, inline: ctx.inline, aw: true, dry: true,
        }, null, 0, 1);
        sizes.set(t, { w: m.w + pad, h: m.h + padY });
      }
      const bb = contentBBox(data, sizes) || [0, 0, 595, 842];
      const m = 36;
      const W = bb[2] - bb[0] + 2 * m, H = bb[3] - bb[1] + 2 * m;
      const k = Math.min(1, MAX_PDF_SIDE / W, MAX_PDF_SIDE / H);
      const page = out.addPage([W * k, H * k]);
      const map = (x, y) => [(x - bb[0] + m) * k, (H - (y - bb[1] + m)) * k];
      // Ink outlines are mapped point by point, so scaling is exact for them.
      await drawContent(page, data, map, 0, { ...ctx, pageInfo: { kind: 'board' } }, k);
    } else {
      const page = out.addPage([pg.w, pg.h]);
      const map = (x, y) => [x, pg.h - y];
      drawPaper(page, pg, map, 1);
      await drawContent(page, data, map, 0, { ...ctx, dark: exportDark(pg), pageInfo: { kind: 'paper', w: pg.w, ox: pg.ox || 0 } });
      await inkText(page, pg, map);
    }
  }
  if (args.beforeSave) await args.beforeSave(out);
  return out.save({ useObjectStreams: true });
}

module.exports = { exportNotebook, makeMapper, wrapText, normRotation, contentBBox };
