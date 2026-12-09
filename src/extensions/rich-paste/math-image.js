// Pictures of formulas for the PDF export (desktop, web and Android: renderer only).
// The formula is set by KaTeX exactly as on the page (same CSS, font size
// inherited), measured, and its laid-out boxes are painted onto a canvas: the
// letters with the page's own (already loaded) KaTeX fonts, rules and boxes as
// rectangles, KaTeX's SVG pieces (roots, arrows, big delimiters) as SVG images.
// Nothing is fetched and the canvas stays readable.

const PAD = 0.5; // page units round the formula: anti-aliasing and overhanging glyphs
const MAX_SIDE = 8192; // canvas pixels

/**
 * The picture's geometry from the laid-out formula (px, relative to its host):
 * height from KaTeX's struts (the .base boxes include line height), width from
 * the bases, baseline from a marker. Sizes in page units (px / scale).
 */
export function formulaBox({ struts, bases, baseline, scale, pad = PAD }) {
  const p = pad * scale;
  const top = Math.min(...struts.map((r) => r.top)) - p;
  const left = Math.min(...bases.map((r) => r.left)) - p;
  const width = Math.ceil(Math.max(...bases.map((r) => r.right)) + p - left);
  const height = Math.ceil(Math.max(...struts.map((r) => r.bottom)) + p - top);
  return { px: { left, top, width, height }, width: width / scale, height: height / scale, baseline: (baseline - top) / scale, pad };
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
        ops.push({ clip: clipOf(n.parentElement), text: n.nodeValue, at: rel(range.getBoundingClientRect()), color: cs.color, font: `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}` });
        continue;
      }
      if (n.nodeType !== 1) continue;
      const cs = getComputedStyle(n);
      if (cs.display === 'none') continue;
      const clip = clipOf(n.parentElement);
      const r = rel(n.getBoundingClientRect());
      if (n instanceof SVGSVGElement) {
        if (cs.visibility === 'visible' && r.width > 0 && r.height > 0) ops.push({ clip, svg: svgImage(n, r), at: r });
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
  host.style.cssText = `position:absolute;left:0;top:0;white-space:nowrap;font-size:${px}px;line-height:normal;color:${color || '#000'}`;
  const el = document.createElement('span');
  el.className = 'rich-paste-math';
  if (display) el.dataset.display = '1';
  host.append(el);
  outer.append(host);
  document.body.append(outer);
  try {
    render(el);
    for (const m of el.querySelectorAll('.katex-mathml')) m.remove(); // (hidden; only for screen readers)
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
    const box = formulaBox({ struts, bases, baseline: rel(marker.getBoundingClientRect()).bottom, scale });
    if (!(box.px.width > 0 && box.px.height > 0)) return null;

    const ops = paintList(el, rel);
    await Promise.all([...new Set(ops.filter((o) => o.text).map((o) => o.font))].map((f) => document.fonts.load(f)));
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
      else if (op.svg) g.drawImage(await op.svg, op.at.left, op.at.top, op.at.width, op.at.height);
      else {
        g.font = op.font;
        g.fillStyle = op.color;
        // the baseline: the text box is the font's ascent + descent (rounded by the layout)
        const m = g.measureText(op.text);
        const asc = m.fontBoundingBoxAscent, desc = m.fontBoundingBoxDescent;
        const base = Math.abs(op.at.height - (Math.round(asc) + Math.round(desc))) < 0.01 ? Math.round(asc) : (op.at.height * asc) / (asc + desc);
        g.fillText(op.text, op.at.left, op.at.top + base);
      }
      g.restore();
    }
    const blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('no PNG'))), 'image/png'));
    return { png: new Uint8Array(await blob.arrayBuffer()), width: box.width, height: box.height, baseline: box.baseline, pad: box.pad };
  } finally {
    outer.remove();
  }
}
