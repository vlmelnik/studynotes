// Pictures of formulas for the PDF export (desktop, web and Android: renderer only).
// The formula is set by KaTeX exactly as on the page (same CSS, font size
// inherited), measured, and its laid-out boxes are painted onto a canvas: the
// letters with the page's own (already loaded) KaTeX fonts, rules and boxes as
// rectangles, KaTeX's SVG pieces (roots, arrows, big delimiters) as SVG images.
// Nothing is fetched and the canvas stays readable.

const PAD = 0.5; // page units of clear margin round the formula's ink (anti-aliasing)
const MAX_SIDE = 8192; // canvas pixels

/**
 * The picture's geometry from the laid-out formula (px, relative to its host):
 * height from KaTeX's struts (the .base boxes include line height), width from
 * the bases, baseline from a marker. Sizes in page units (px / scale).
 * `ink` (px): the bounds of everything painted. Glyphs may overhang the layout
 * box (vectors, accents, italics, swash capitals), so the clear margin `pad` is
 * `pad` plus the worst overhang on any side; the layout ignores the margin.
 */
export function formulaBox({ struts, bases, baseline, scale, pad = PAD, ink = null }) {
  const L = { left: Math.min(...bases.map((r) => r.left)), right: Math.max(...bases.map((r) => r.right)), top: Math.min(...struts.map((r) => r.top)), bottom: Math.max(...struts.map((r) => r.bottom)) };
  const over = ink ? Math.max(0, L.left - ink.left, ink.right - L.right, L.top - ink.top, ink.bottom - L.bottom) : 0;
  pad += over / scale;
  const p = pad * scale;
  const top = L.top - p;
  const left = L.left - p;
  const width = Math.ceil(L.right + p - left);
  const height = Math.ceil(L.bottom + p - top);
  return { px: { left, top, width, height }, width: width / scale, height: height / scale, baseline: (baseline - top) / scale, pad };
}

const meet = (a, b) => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });

/** The bounds (px) of everything the operations paint: text by its real glyph extents, boxes, SVG pieces; clipped like they are painted. */
export function inkBounds(ops) {
  let all = null;
  for (const op of ops) {
    let b = op.ink || (op.rect ? { left: op.rect[0], top: op.rect[1], right: op.rect[0] + op.rect[2], bottom: op.rect[1] + op.rect[3] } : { left: op.at.left, top: op.at.top, right: op.at.right, bottom: op.at.bottom });
    if (op.clip) b = meet(b, op.clip);
    if (!(b.right > b.left && b.bottom > b.top)) continue;
    all = all ? { left: Math.min(all.left, b.left), top: Math.min(all.top, b.top), right: Math.max(all.right, b.right), bottom: Math.max(all.bottom, b.bottom) } : b;
  }
  return all;
}

const SIDES = [['Top', (r, w) => [r.left, r.top, r.width, w]], ['Right', (r, w) => [r.right - w, r.top, w, r.height]],
  ['Bottom', (r, w) => [r.left, r.bottom - w, r.width, w]], ['Left', (r, w) => [r.left, r.top, w, r.height]]];
const visible = (c) => c && c !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(c);
const SVG_STYLE = ['fill', 'fill-rule', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit'];

// What to paint, in document order: { clip, rect | text | svg } in px relative to the host.
function paintList(el, rel) {
  const ops = [];
  const clips = new Map([[el, null]]);
  const clipOf = (e) => {
    if (clips.has(e)) return clips.get(e);
    let c = clipOf(e.parentElement);
    const cs = getComputedStyle(e);
    if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
      const r = rel(e.getBoundingClientRect());
      c = c ? { left: Math.max(c.left, r.left), top: Math.max(c.top, r.top), right: Math.min(c.right, r.right), bottom: Math.min(c.bottom, r.bottom) } : r;
    }
    clips.set(e, c);
    return c;
  };
  const walk = (node) => {
    for (const n of node.childNodes) {
      if (n.nodeType === 3) {
        if (!n.nodeValue.trim()) continue;
        const cs = getComputedStyle(n.parentElement);
        if (cs.visibility !== 'visible' || !visible(cs.color)) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        ops.push({ clip: clipOf(n.parentElement), text: n.nodeValue, at: rel(range.getBoundingClientRect()), color: cs.color, size: parseFloat(cs.fontSize) || 16, font: `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}` });
        continue;
      }
      if (n.nodeType !== 1) continue;
      const cs = getComputedStyle(n);
      if (cs.display === 'none') continue;
      const clip = clipOf(n.parentElement);
      const r = rel(n.getBoundingClientRect());
      if (n instanceof SVGSVGElement) {
        if (cs.visibility === 'visible' && r.width > 0 && r.height > 0) ops.push({ clip, svg: n, at: r });
        continue;
      }
      if (cs.visibility === 'visible') {
        if (visible(cs.backgroundColor)) ops.push({ clip, rect: [r.left, r.top, r.width, r.height], color: cs.backgroundColor });
        for (const [side, box] of SIDES) {
          const w = parseFloat(cs[`border${side}Width`]);
          if (w > 0 && !/none|hidden/.test(cs[`border${side}Style`]) && visible(cs[`border${side}Color`])) ops.push({ clip, rect: box(r, w), color: cs[`border${side}Color`] });
        }
      }
      walk(n);
    }
  };
  walk(el);
  return ops;
}

// Where a run of text is painted and what ink it covers: the baseline inside
// its text box (the font's ascent + descent, rounded by the layout), and the
// glyphs' real extents (they overhang the box: accents, italics, scripts).
function placeText(g, op) {
  g.font = op.font;
  const m = g.measureText(op.text);
  // (old WebViews have no font metrics: the usual proportions)
  const asc = m.fontBoundingBoxAscent ?? m.emHeightAscent ?? op.size * 0.8, desc = m.fontBoundingBoxDescent ?? m.emHeightDescent ?? op.size * 0.2;
  const base = Math.abs(op.at.height - (Math.round(asc) + Math.round(desc))) < 0.01 ? Math.round(asc) : (op.at.height * asc) / (asc + desc);
  const x = op.at.left, y = op.at.top + base;
  op.pos = [x, y];
  op.ink = { left: x - m.actualBoundingBoxLeft, right: x + m.actualBoundingBoxRight, top: y - m.actualBoundingBoxAscent, bottom: y + m.actualBoundingBoxDescent };
}

// KaTeX's SVG piece as a stand-alone image: the size it has on the page and
// the colours the page's CSS gives it
function svgImage(svg, r) {
  const copy = svg.cloneNode(true);
  const from = [svg, ...svg.querySelectorAll('*')], to = [copy, ...copy.querySelectorAll('*')];
  from.forEach((e, k) => {
    const cs = getComputedStyle(e);
    to[k].setAttribute('style', SVG_STYLE.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(';'));
  });
  copy.setAttribute('width', r.width);
  copy.setAttribute('height', r.height);
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
  return img.decode().then(() => img);
}

/**
 * render(el) sets the formula into `el`. Returns { png, width, height, baseline, pad }
 * in page units, the formula drawn at fontSize·scale px in `color` on a
 * transparent background with a clear margin `pad` round it.
 */
export async function formulaImage(render, { display, color, fontSize, scale = 4 }) {
  const px = fontSize * scale;
  const outer = document.createElement('div');
  // (laid out but not seen; opacity is not inherited, so the formula itself stays "visible")
  outer.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;overflow:visible;opacity:0;pointer-events:none;z-index:-1;contain:layout style';
  const host = document.createElement('div');
  host.style.cssText = `position:absolute;left:0;top:0;width:max-content;white-space:nowrap;font-size:${px}px;line-height:normal;color:${color || '#000'}`;
  const el = document.createElement('span');
  el.className = 'rich-paste-math';
  if (display) el.dataset.display = '1';
  host.append(el);
  outer.append(host);
  document.body.append(outer);
  try {
    render(el);
    for (const m of el.querySelectorAll('.katex-mathml')) m.remove(); // (hidden; only for screen readers)
    for (const e of el.querySelectorAll('.katex-error')) e.style.whiteSpace = 'pre'; // (an invalid formula stays on one line: the page's CSS wraps it)
    const marker = document.createElement('span');
    marker.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
    // (on the bases' line: in display mode .katex and .katex-html are blocks)
    (el.querySelector('.katex-html') || el).append(marker);
    host.getBoundingClientRect();
    await document.fonts.ready; // the KaTeX fonts this formula needs (requested by the layout)
    const at = host.getBoundingClientRect();
    const rel = (r) => ({ left: r.left - at.left, right: r.right - at.left, top: r.top - at.top, bottom: r.bottom - at.top, width: r.width, height: r.height });
    const rects = (sel) => [...el.querySelectorAll(sel)].map((e) => rel(e.getBoundingClientRect()));
    let struts = rects('.katex-html > .base > .strut'), bases = rects('.katex-html > .base');
    if (!struts.length || !bases.length) struts = bases = [rel(el.getBoundingClientRect())]; // (an invalid formula: its text)
    const ops = paintList(el, rel);
    await Promise.all([...new Set(ops.filter((o) => o.text).map((o) => o.font))].map((f) => document.fonts.load(f)));
    const meter = document.createElement('canvas').getContext('2d');
    meter.textBaseline = 'alphabetic';
    for (const op of ops) if (op.text) placeText(meter, op);
    await Promise.all(ops.filter((o) => o.svg).map(async (o) => { o.image = await svgImage(o.svg, o.at); }));
    const box = formulaBox({ struts, bases, baseline: rel(marker.getBoundingClientRect()).bottom, scale, ink: inkBounds(ops) });
    if (!(box.px.width > 0 && box.px.height > 0)) return null;
    const { width: w, height: h } = box.px;
    const f = Math.min(1, MAX_SIDE / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * f));
    canvas.height = Math.max(1, Math.round(h * f));
    const g = canvas.getContext('2d');
    g.scale(f, f);
    g.translate(-box.px.left, -box.px.top);
    g.textBaseline = 'alphabetic';
    for (const op of ops) {
      g.save();
      if (op.clip) { g.beginPath(); g.rect(op.clip.left, op.clip.top, op.clip.right - op.clip.left, op.clip.bottom - op.clip.top); g.clip(); }
      if (op.rect) { g.fillStyle = op.color; g.fillRect(...op.rect); }
      else if (op.svg) g.drawImage(op.image, op.at.left, op.at.top, op.at.width, op.at.height);
      else {
        g.font = op.font;
        g.fillStyle = op.color;
        g.fillText(op.text, ...op.pos);
      }
      g.restore();
    }
    const blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('no PNG'))), 'image/png'));
    return { png: new Uint8Array(await blob.arrayBuffer()), width: box.width, height: box.height, baseline: box.baseline, pad: box.pad };
  } finally {
    outer.remove();
  }
}
