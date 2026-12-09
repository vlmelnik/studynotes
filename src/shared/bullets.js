'use strict';
// Bullets of text boxes. A bulleted paragraph simply starts with the text "• "
// (that is what is stored, searched and exported); there are no list levels or
// numbers. These helpers decide where the bullets go: one per paragraph, never
// inside a line break, never by cutting through an inline tag.
//
// A paragraph is what the editor shows as one block:
//   - each <div> block (Enter in the box) and each loose line separated by <br>;
//   - a <br> *inside* a <div> is only a line break (Shift+Enter) of that paragraph
//     (`soft: false` makes every <br> a paragraph break: the plain-text model, in
//     which a box without formatting keeps its lines in `text`).
// Works on the stored HTML subset (<b> <i> <u> <br> <div> <span data-…>), without a DOM.

const { decode, inlineOf } = require('./richtext');

const BULLET = '• ';
const BULLET_RE = /^•[  ]/;
// the same at the start of raw markup: "•" followed by a space, a no-break space or its entity
const RAW_BULLET_RE = /^•(?: | |&nbsp;|&#160;|&#xa0;)/i;

const TOKEN = /<(\/?)(b|i|u|br|div|span)\b([^>]*)>|<\/?[a-z][^>]*>|([^<]+)|(<)/gi;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// -> { toks: [{ raw, kind: 'text' | 'ext' | 'other' }], paras: [{ text, at }], found }
// `at` = index of the token before which a bullet goes (the paragraph's first text,
// or the opening tag of its first inline element), -1 while the paragraph is empty.
// `marks`: strings put into the markup to show where a selection starts and ends. They
// take no part in the text (a bullet is still found right behind one); `found` tells
// the paragraph and the column each one stands in.
function scan(html, soft, marks = []) {
  const toks = [];
  const paras = [{ text: '', at: -1 }];
  const found = {};
  const markSplit = marks.length ? new RegExp('(' + marks.map(escapeRe).join('|') + ')') : null;
  let cur = paras[0];
  let depth = 0; // open <div>s
  let ended = false; // a block just closed: whatever follows is a new paragraph
  let inline = false; // inside an extension's inline element (its text is atomic)
  const breakPara = () => { cur = { text: '', at: -1 }; paras.push(cur); ended = false; };
  const begin = (i) => { if (ended) breakPara(); if (cur.at < 0) cur.at = i; };
  const re = new RegExp(TOKEN.source, 'gi');
  let m;
  while ((m = re.exec(String(html || '')))) {
    if (m[4] !== undefined || m[5] !== undefined) {
      const parts = (m[4] ?? m[5]).split('\n'); // (a raw new line is a paragraph break)
      parts.forEach((part, k) => {
        if (k > 0) { toks.push({ raw: '\n', kind: 'other' }); if (!inline) breakPara(); }
        if (!part) return;
        const i = toks.length;
        toks.push({ raw: part, kind: 'text' });
        if (inline) { cur.text += decode(part); return; }
        (markSplit ? part.split(markSplit) : [part]).forEach((piece, n) => {
          if (n % 2) { // a mark
            if (ended) breakPara();
            found[piece] = { index: paras.length - 1, column: cur.text.length };
          } else if (piece) {
            begin(i);
            cur.text += decode(piece);
          }
        });
      });
      continue;
    }
    const i = toks.length;
    const tag = m[2] && m[2].toLowerCase();
    const close = m[1] === '/';
    if (inline) {
      toks.push({ raw: m[0], kind: 'other' });
      if (tag === 'span' && close) inline = false;
      continue;
    }
    if (tag === 'span' && !close && inlineOf(m[3] || '')) {
      toks.push({ raw: m[0], kind: 'ext' });
      begin(i);
      inline = true;
      continue;
    }
    toks.push({ raw: m[0], kind: 'other' });
    if (tag === 'br') {
      if (ended) breakPara();
      if (depth === 0 || !soft) breakPara();
      else if (cur.at >= 0) cur.text += '\n';
    } else if (tag === 'div') {
      if (close) { depth = Math.max(0, depth - 1); ended = true; }
      else {
        if (cur.at >= 0 || depth > 0 || ended) breakPara();
        depth++;
      }
    }
  }
  return { toks, paras, found };
}

/** The paragraphs of stored HTML: [{ text }] (text decoded, markup removed). */
function paragraphsOf(html, { soft = true, marks = [] } = {}) {
  return scan(html, soft, marks).paras.map((p) => ({ text: p.text, at: p.at }));
}

const inRange = (i, range) => !range || (i >= range.first && i <= range.last);
const hasBullet = (text) => BULLET_RE.test(text);

/** Is every non-empty paragraph in `range` (default: all) bulleted – and is there one? */
function bulletsState(html, range = null, opts = {}) {
  const list = scan(html, opts.soft !== false, opts.marks).paras.filter((p, i) => inRange(i, range) && p.text.trim());
  return list.length > 0 && list.every((p) => hasBullet(p.text));
}

/**
 * Puts a bullet in front of each non-empty paragraph in `range` (default: all), or
 * takes the bullets away. Returns the new HTML. Selection marks in it stay where they are
 * (a bullet goes behind a mark that opens a paragraph).
 */
function setBullets(html, on, range = null, opts = {}) {
  const marks = opts.marks || [];
  const { toks, paras } = scan(html, opts.soft !== false, marks);
  const lead = marks.length ? new RegExp('^(?:' + marks.map(escapeRe).join('|') + ')*') : null;
  paras.forEach((p, i) => {
    if (p.at < 0 || !inRange(i, range)) return;
    const t = toks[p.at];
    const k = lead && t.kind === 'text' ? lead.exec(t.raw)[0].length : 0;
    if (on) {
      if (p.text.trim() && !hasBullet(p.text)) t.raw = t.raw.slice(0, k) + BULLET + t.raw.slice(k);
    } else if (hasBullet(p.text) && t.kind === 'text') {
      t.raw = t.raw.slice(0, k) + t.raw.slice(k).replace(RAW_BULLET_RE, '');
    }
  });
  return toks.map((t) => t.raw).join('');
}

/** The same for a box without formatting: its `text`, one paragraph per line. */
function setBulletLines(text, on, range = null) {
  return String(text || '').split('\n').map((line, i) => {
    if (!inRange(i, range)) return line;
    if (on) return line.trim() && !hasBullet(line) ? BULLET + line : line;
    return line.replace(BULLET_RE, '');
  }).join('\n');
}

function bulletLinesState(text, range = null) {
  const list = String(text || '').split('\n').filter((l, i) => inRange(i, range) && l.trim());
  return list.length > 0 && list.every(hasBullet);
}

/**
 * Which paragraphs a text selection covers. `html` carries the marker strings `a`
 * (selection start) and `b` (its end). Like a word processor, a selection that ends at
 * the very start of a paragraph does not include that paragraph. -> { first, last } or null.
 */
function selectedParagraphs(html, a, b, opts = {}) {
  const { found } = scan(html, opts.soft !== false, [a, b]);
  const from = found[a], to = found[b];
  if (!from || !to) return null;
  return { first: from.index, last: to.index - (to.column === 0 && to.index > from.index ? 1 : 0) };
}

module.exports = { BULLET, BULLET_RE, paragraphsOf, bulletsState, setBullets, setBulletLines, bulletLinesState, selectedParagraphs };
