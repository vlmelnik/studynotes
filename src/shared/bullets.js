'use strict';
// Lists of text boxes. A list paragraph simply starts with its marker as text
// (that is what is stored, searched and exported): a bullet "• ", "◦ ", "▪ " or a
// number "1. ", "a. ", "i. ". Its level (1..5) is the block's attribute:
// <div data-li="2">◦ item</div>. Older versions drop the attribute and keep the text;
// a "• " paragraph without it is a list item of level 1 (lists before levels).
// These helpers decide where the markers go: one per paragraph, never inside a line
// break, never by cutting through an inline tag.
//
// A paragraph is what the editor shows as one block:
//   - each <div> block (Enter in the box) and each loose line separated by <br>;
//   - a <br> *inside* a <div> is only a line break (Shift+Enter) of that paragraph
//     (`soft: false` makes every <br> a paragraph break: the plain-text model, in
//     which a box without formatting keeps its lines in `text`).
// Works on the stored HTML subset (<b> <i> <u> <br> <div> <span data-…>), without a DOM.

const { decode, inlineOf, listLevelOf } = require('./richtext');

const TOKEN = /<(\/?)(b|i|u|br|div|span)\b([^>]*)>|<\/?[a-z][^>]*>|([^<]+)|(<)/gi;
const MAX_LEVEL = 5;
const LEVEL_INDENT = 1.5; // em of the box's text per level (the editor and the export)
const BULLETS = ['•', '◦', '▪']; // by level, then again from the first
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// -> { toks: [{ raw, kind: 'text' | 'ext' | 'other' }], paras: [{ text, at, div, li }], found }
// `at` = index of the token before which a marker goes (the paragraph's first text,
// or the opening tag of its first inline element), -1 while the paragraph is empty;
// `div` = index of the opening tag of its block (-1: a loose line), `li` its list level.
// `marks`: strings put into the markup to show where a selection starts and ends. They
// take no part in the text (a bullet is still found right behind one); `found` tells
// the paragraph and the column each one stands in.
function scan(html, soft, marks = []) {
  const toks = [];
  const divs = []; // open <div>s: { at: token index, li: level or 0 }
  const paras = [{ text: '', at: -1, div: -1, li: 0 }];
  const found = {};
  const markSplit = marks.length ? new RegExp('(' + marks.map(escapeRe).join('|') + ')') : null;
  let cur = paras[0];
  let depth = 0; // open <div>s
  let ended = false; // a block just closed: whatever follows is a new paragraph
  let inline = false; // inside an extension's inline element (its text is atomic)
  const breakPara = () => { cur = { text: '', at: -1, div: -1, li: 0 }; paras.push(cur); ended = false; };
  const begin = (i) => {
    if (ended) breakPara();
    if (cur.at < 0) {
      cur.at = i;
      const d = divs[divs.length - 1];
      if (d) { cur.div = d.at; cur.li = d.li; }
    }
  };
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
      if (close) { depth = Math.max(0, depth - 1); divs.pop(); ended = true; }
      else {
        if (cur.at >= 0 || depth > 0 || ended) breakPara();
        depth++;
        divs.push({ at: i, li: listLevelOf(m[3]) });
      }
    }
  }
  return { toks, paras, found };
}

/** The paragraphs of stored HTML: [{ text, li }] (text decoded, markup removed; li: list level, 0 = none). */
function paragraphsOf(html, { soft = true, marks = [] } = {}) {
  return scan(html, soft, marks).paras.map((p) => ({ text: p.text, at: p.at, li: p.li }));
}

const inRange = (i, range) => !range || (i >= range.first && i <= range.last);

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

// ---- list levels and numbers ----
// A paragraph is a list item when it starts with a marker: any bullet glyph, or – in a
// block with a level – a number. A number counts per level: 1. 2. … at levels 1 and 4,
// a. b. … at levels 2 and 5, i. ii. … at level 3.
const BULLET_ANY_RE = /^[•◦▪][  ]/;
// the number of a level has its own style, so a word with a dot ("ca. 5 kg") is none
const NUMBER_BY_STYLE = [/^\d{1,4}\.[  ]/, /^(?:[a-z]|a[a-z])\.[  ]/, /^[ivxl]{1,7}\.[  ]/];
const ABBREVIATION_RE = /^(?:z\.[  ]?[BT]|d\.[  ]?h|u\.[  ]?a|v\.[  ]?a|s\.[  ]?[ou]|i\.[  ]?d)\./;
const RAW_SP = '(?: | |&nbsp;|&#160;|&#xa0;)';
const RAW_BULLET_ANY_RE = new RegExp('^[•◦▪]' + RAW_SP, 'i');
const RAW_NUMBER_RE = new RegExp('^(?:\\d{1,4}|[a-z]{1,6})\\.' + RAW_SP);

function roman(n) {
  let s = '';
  for (const [v, r] of [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]) {
    for (; n >= v; n -= v) s += r;
  }
  return s;
}

function letters(n) {
  let s = '';
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(97 + ((k - 1) % 26)) + s;
  return s;
}

/** The marker text of an item: kind 'bullet' | 'number', its level, its number. */
function markerFor(kind, level, n = 1) {
  if (kind !== 'number') return BULLETS[(level - 1) % BULLETS.length] + ' ';
  const style = (level - 1) % 3;
  return (style === 0 ? String(n) : style === 1 ? letters(n) : roman(n)) + '. ';
}

/** The list item a paragraph is (`li`: its block's level, 0 = none): { kind, level, len } or null. */
function listItem(text, li = 0) {
  if (BULLET_ANY_RE.test(text)) return { kind: 'bullet', level: li || 1, len: 2 };
  const m = li && !ABBREVIATION_RE.test(text) ? NUMBER_BY_STYLE[(li - 1) % 3].exec(text) : null;
  return m ? { kind: 'number', level: li, len: m[0].length } : null;
}

// a number typed in front of a paragraph without a level ("1. "): replaced when it becomes a numbered item
const TYPED_RE = /^\d{1,3}\.[  ]/;
const RAW_TYPED_RE = new RegExp('^\\d{1,3}\\.' + RAW_SP);
const rawMarkerRe = (kind) => (kind === 'number' ? RAW_NUMBER_RE : RAW_BULLET_ANY_RE);

// The raw text `raw` (a paragraph's first text) with its marker matched by `strip` (or
// none) replaced by `add`. Selection marks inside keep their place: one at the very
// start stays in front of the marker, one inside the old marker goes behind the new one.
// Null when `strip` does not match (the marker is not in this text alone).
function withMarker(raw, marks, strip, add) {
  const found = [];
  let clean = raw;
  if (marks.length) {
    const re = new RegExp(marks.map(escapeRe).join('|'), 'g');
    let out = '', last = 0, m;
    while ((m = re.exec(raw))) { out += raw.slice(last, m.index); found.push([out.length, m[0]]); last = m.index + m[0].length; }
    clean = out + raw.slice(last);
  }
  const old = strip ? strip.exec(clean) : null;
  if (strip && !old) return null;
  const len = old ? old[0].length : 0;
  let res = add + clean.slice(len);
  const place = (pos) => (pos === 0 ? 0 : pos <= len ? add.length : pos - len + add.length);
  for (const [pos, mark] of found.reverse()) { const at = place(pos); res = res.slice(0, at) + mark + res.slice(at); }
  return res;
}

/**
 * Numbers every numbered item again and gives every bullet the glyph of its level. Each
 * level counts on its own; an item of a higher level (smaller number) or a paragraph that
 * is no list item starts the deeper levels again. Paragraphs without a level (bullets
 * from before list levels) are counted but left as they are. -> the new HTML (the same
 * string when nothing changed).
 */
function renumber(html, opts = {}) {
  const marks = opts.marks || [];
  const { toks, paras } = scan(html, opts.soft !== false, marks);
  const count = new Array(MAX_LEVEL + 2).fill(0);
  let changed = false;
  for (const p of paras) {
    const item = p.at >= 0 ? listItem(p.text, p.li) : null;
    if (!item) { count.fill(0); continue; }
    const level = item.level;
    for (let k = level + 1; k < count.length; k++) count[k] = 0;
    if (item.kind === 'number') count[level]++;
    else count[level] = 0;
    if (!p.li) continue;
    const want = markerFor(item.kind, level, count[level]);
    if (p.text.startsWith(want) || toks[p.at].kind !== 'text') continue;
    const raw = withMarker(toks[p.at].raw, marks, rawMarkerRe(item.kind), want);
    if (raw === null) continue;
    toks[p.at].raw = raw;
    changed = true;
  }
  return changed ? toks.map((t) => t.raw).join('') : html;
}

// Loose lines (outside any block) become blocks of their own; inline tags are closed at
// the end of each and opened again in the next: <b>a<br>b</b> ->
// <div><b>a</b></div><div><b>b</b></div>. The paragraphs stay the same.
function blockify(html) {
  const out = [];
  const open = []; // inline tags open at the top level: [name, raw]
  let depth = 0, inPara = false, atomic = false;
  const closing = () => open.map(([name]) => `</${name}>`).reverse();
  const startPara = () => { if (!inPara) { out.push('<div>', ...open.map(([, raw]) => raw)); inPara = true; } };
  const endPara = () => { if (inPara) { out.push(...closing(), '</div>'); inPara = false; } };
  const lineBreak = () => { if (inPara) endPara(); else out.push('<div><br></div>'); };
  const re = new RegExp(TOKEN.source, 'gi');
  let m;
  while ((m = re.exec(String(html || '')))) {
    const raw = m[0], tag = m[2] && m[2].toLowerCase(), close = m[1] === '/';
    if (atomic) { out.push(raw); if (tag === 'span' && close) atomic = false; continue; }
    if (depth > 0) { // inside a block: as it is
      if (tag === 'div') depth += close ? -1 : 1;
      if (tag === 'div' && close && depth === 0) out.push(...closing());
      out.push(raw);
      continue;
    }
    if (m[4] !== undefined || m[5] !== undefined) {
      (m[4] ?? m[5]).split('\n').forEach((part, k) => {
        if (k > 0) lineBreak();
        if (part) { startPara(); out.push(part); }
      });
    } else if (tag === 'br') lineBreak();
    else if (tag === 'div') { // (close: a stray one)
      endPara();
      if (!close) { out.push(raw, ...open.map(([, r]) => r)); depth = 1; }
    } else if (tag === 'span' && !close && inlineOf(m[3] || '')) { startPara(); out.push(raw); atomic = true; }
    else if (tag) {
      if (close) { const k = open.map(([name]) => name).lastIndexOf(tag); if (k >= 0) open.splice(k, 1); } else open.push([tag, raw]);
      if (inPara) out.push(raw);
    } else if (inPara) out.push(raw);
  }
  endPara();
  return out.join('');
}

// Sets the list state of paragraphs: edit(paragraph, item, index) -> undefined (leave
// it), null (no list item), or { kind, level }. When a loose line (outside a block) gets a
// level, the box's loose lines become blocks first. Renumbers afterwards.
function relist(html, edit, opts = {}) {
  const marks = opts.marks || [];
  let { toks, paras } = scan(html, opts.soft !== false, marks);
  if (paras.some((p, i) => p.at >= 0 && p.div < 0 && edit(p, listItem(p.text, p.li), i))) {
    ({ toks, paras } = scan(blockify(html), opts.soft !== false, marks));
  }
  let run = 0; // numbered items of the first level in a row, this one included
  paras.forEach((p, i) => {
    if (p.at < 0) { run = 0; return; }
    const item = listItem(p.text, p.li);
    const want = edit(p, item, i);
    const now = want === undefined ? item : want;
    if (!now) run = 0;
    else if (now.level === 1) run = now.kind === 'number' ? run + 1 : 0;
    if (want === undefined) return;
    const t = toks[p.at];
    if (want === null) {
      if (item && t.kind === 'text') t.raw = withMarker(t.raw, marks, rawMarkerRe(item.kind), '') ?? t.raw;
      if (p.li && p.div >= 0) toks[p.div].raw = '<div>';
      return;
    }
    if (!item || item.kind !== want.kind || item.level !== want.level) {
      const add = markerFor(want.kind, want.level);
      if (t.kind !== 'text') { if (!item) t.raw = add + t.raw; }
      else {
        const strip = item ? rawMarkerRe(item.kind) : want.kind === 'number' && TYPED_RE.test(p.text) && parseInt(p.text, 10) === run ? RAW_TYPED_RE : null;
        t.raw = withMarker(t.raw, marks, strip, add) ?? withMarker(t.raw, marks, null, add);
      }
    }
    if (p.div >= 0) toks[p.div].raw = `<div data-li="${want.level}">`;
  });
  return renumber(toks.map((t) => t.raw).join(''), opts);
}

/** Is every non-empty paragraph in `range` (default: all) a list item of `kind` – and is there one? */
function listsState(html, kind, range = null, opts = {}) {
  const list = scan(html, opts.soft !== false, opts.marks).paras.filter((p, i) => inRange(i, range) && p.text.trim());
  return list.length > 0 && list.every((p) => { const item = listItem(p.text, p.li); return item && item.kind === kind; });
}

/** Makes the non-empty paragraphs in `range` list items of `kind` (keeping their levels), or (on = false) plain paragraphs. */
function setList(html, kind, on, range = null, opts = {}) {
  return relist(html, (p, item, i) => {
    if (!inRange(i, range) || !p.text.trim()) return undefined;
    if (!on) return item ? null : undefined;
    return { kind, level: item ? item.level : 1 };
  }, opts);
}

/** Moves the list items in `range` `delta` levels deeper (+1) or higher (-1), within 1..MAX_LEVEL. */
function shiftLevels(html, delta, range = null, opts = {}) {
  return relist(html, (p, item, i) => {
    if (!inRange(i, range) || !item) return undefined;
    const level = Math.max(1, Math.min(MAX_LEVEL, item.level + delta));
    return level === item.level ? undefined : { kind: item.kind, level };
  }, opts);
}

/** 'undo' | 'redo' | null for a key press: by the letter of the layout, by the key position only without a Latin one. */
function historyKey(e) {
  if (!e.ctrlKey || e.altKey) return null;
  const key = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : String(e.code || '').replace(/^Key/, '').toLowerCase();
  if (key === 'y' || (key === 'z' && e.shiftKey)) return 'redo';
  return key === 'z' ? 'undo' : null;
}

module.exports = {
  historyKey,
  BULLETS, MAX_LEVEL, LEVEL_INDENT,
  paragraphsOf, selectedParagraphs,
  markerFor, listItem, renumber, listsState, setList, shiftLevels,
};
