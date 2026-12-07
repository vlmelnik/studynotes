'use strict';
// Text box look shared by the screen and the PDF export.
// A box has an optional fill (bg), border colour (bc) and corner radius (br).
// Version 1.2 stored only bx: '' | 'border' | 'fill' – still understood.

const BOX_PAD_X = 6;
const BOX_PAD_Y = 4;
const BOX_BORDER = 1.5;

// Presets of the "Text box style" popup (first entry = no box).
const BOX_PRESETS = [
  null,
  { bg: '#3c4150', br: 8 }, { bg: '#b4ff52', br: 8 }, { bg: '#ffd9cf', br: 8 }, { bg: '#ffffff', br: 8 },
  { bg: '#f25a5a', br: 0 }, { bg: '#ffff5c', br: 0 }, { bg: '#eef4ff', br: 0 }, { bg: '#4a5a85', br: 0 }, { bc: '#1c1c1e', br: 0 },
];

/** { bg, bc, br } or null when the text has no box. */
function boxStyle(t) {
  let bg = t.bg || null, bc = t.bc || null, br = t.br != null ? t.br : 6;
  if (!bg && !bc) {
    if (t.bx === 'border') { bc = '#6f7785'; br = 0; }
    else if (t.bx === 'fill') { bg = '#fff6c8'; br = 3; }
  }
  return bg || bc ? { bg, bc, br } : null;
}

/** Outline of a rounded rectangle as a polygon (for the PDF). */
function roundedRect(x, y, w, h, r, seg = 6) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  if (!r) return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  const pts = [];
  const corner = (cx, cy, a0) => {
    for (let i = 0; i <= seg; i++) {
      const a = a0 + (Math.PI / 2) * (i / seg);
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  };
  corner(x + w - r, y + r, -Math.PI / 2);
  corner(x + w - r, y + h - r, 0);
  corner(x + r, y + h - r, Math.PI / 2);
  corner(x + r, y + r, Math.PI);
  return pts;
}


// "Match the document": how soft (blur radius, page units) a text box is drawn
// so it looks like the scanned text around it. Its own measured look first
// (set by "Make text editable"), else the nearest measured box on the page,
// else a light default that suits most scans.
const DEFAULT_SOFT = 0.3;
function docLook(page, t) {
  if (t.look > 0) return t.look;
  let best = null, bd = Infinity;
  for (const o of (page && page.texts) || []) {
    if (!(o.look > 0) || o.id === t.id) continue;
    const d = Math.hypot((o.x || 0) - (t.x || 0), (o.y || 0) - (t.y || 0));
    if (d < bd) { bd = d; best = o; }
  }
  // (blur comes from the camera or scanner: the same for big and small letters)
  return best ? softLimit(best.look, t.fs) : DEFAULT_SOFT;
}

const softLimit = (v, fs) => Math.min(v, 3, 0.15 * (fs || 14));

/** The blur a text box is drawn with (0 = sharp). Framed boxes stay sharp:
 *  only letters are made soft, never a box's fill or border. */
function softOf(t) {
  if (!(t && t.fx > 0) || boxStyle(t)) return 0;
  return softLimit(t.fx, t.fs);
}

/** Max width of an auto-width (`aw: true`) text box on a page (matches CSS `max-width`). */
function textMaxWidth(page, x) {
  if (!page || page.kind === 'board') return 640;
  return Math.max(40, page.w - (x - (page.ox || 0)) - 12);
}

module.exports = { BOX_PAD_X, BOX_PAD_Y, BOX_BORDER, BOX_PRESETS, boxStyle, roundedRect, docLook, softOf, DEFAULT_SOFT, textMaxWidth };
