// Text boxes (rich text), pictures, tables, clipboard paste, drag & drop and
// the insert dialogs. Installed on Editor.prototype.
import { h, toast, modal, promptDialog, parseRange } from './ui.js';
import { libUrl } from './lib-url.js';
import { uid, textBBox, itemBBox } from './tools.js';
import { drawStrokes } from './inkrender.js';
import { PdfDoc } from './pdfdoc.js';
import { round2 } from '../shared/geometry.js';
import { parseRich, richToPlain, editedPlain, plainToHtml } from '../shared/richtext.js';
import { selectedParagraphs, paragraphsOf, listItem, listsState, setList, shiftLevels, renumber, historyKey } from '../shared/bullets.js';
import { listKey, layoutLists } from './text-list.js';
import { BoxHistory } from './box-history.js';
import { headingSize, notesStyle } from '../shared/notes-layout.js';
import { LINE_H, escHtml } from '../shared/util.js';
import { FONTS, DEFAULT_FONT, fontCss } from '../shared/fonts.js';
import { stacked } from '../shared/stacking.js';
import { PAPER_COLORS, isDark, tableInk } from '../shared/paper.js';

// SVG code in copied text (alone, maybe in a ``` block or after an XML line)
export function svgSource(text) {
  const m = /^\s*(?:```[a-z]*\s*)?(?:<\?xml[^>]*>\s*)?(<svg[\s>][\s\S]*<\/svg>)\s*(?:```)?\s*$/i.exec(String(text || ''));
  return m ? m[1] : null;
}

async function svgToPng(svg) {
  if (!/xmlns=/.test(svg)) svg = svg.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error('The SVG could not be read')); img.src = url; });
    let w = img.naturalWidth || 600, h = img.naturalHeight || 400;
    const k = Math.min(4, 2400 / Math.max(w, h), Math.max(2, 1200 / Math.max(w, h)));
    const c = document.createElement('canvas');
    c.width = Math.round(w * k); c.height = Math.round(h * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/png' };
  } finally { URL.revokeObjectURL(url); }
}

const darkPaper = (page) => !!page && page.kind !== 'pdf' && !!PAPER_COLORS[page.pc] && isDark(PAPER_COLORS[page.pc].bg);
import { clipPlan } from '../shared/clip-plan.js';
import { boxWarp, cssMatrix3d, validStops } from '../shared/warp.js';
import { boxStyle, docLook, softOf, BOX_PAD_X, BOX_PAD_Y, BOX_BORDER, textMaxWidth } from '../shared/textbox.js';
import { renderFormFields } from './fill-sign.js';
import { extensions } from './extensions.js';

const MARKER = '⁣StudyNotes-clip:';
const MAX_IMAGE_SIDE = 3200;

// A matched text box's perspective, light and blur grow with its font size.
function scaleLookBy(t, s) {
  const r2 = (v) => Math.round(v * 100) / 100;
  if (Array.isArray(t.q)) Object.assign(t, { q: t.q.map((v) => r2(v * s)), qw: r2(t.qw * s), qh: r2(t.qh * s) });
  if (Array.isArray(t.cg)) t.cg = t.cg.map(([u, c]) => [r2(u * s), c]);
}

export { fontCss };

// ---------- HTML sanitising (to <b> <i> <u> <br> <div> only) ----------
const BLOCK = new Set(['div', 'p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'blockquote', 'pre', 'section', 'article', 'header', 'footer', 'ul', 'ol', 'table', 'dt', 'dd']);
const SKIP = new Set(['script', 'style', 'head', 'title', 'meta', 'link', 'noscript', 'template', 'svg', 'img', 'iframe', 'object', 'video', 'audio', 'canvas', 'button', 'input', 'select', 'textarea']);

// A styled span whose only content is another styled span becomes one span
// (inner values win). Keeps markup flat when a word is styled several times.
export function flattenSpans(root) {
  let changed = true;
  while (changed) {
    changed = false;
    for (const sp of root.querySelectorAll('span')) {
      const kids = [...sp.childNodes].filter((n) => !(n.nodeType === 3 && n.nodeValue === ''));
      if (sp.dataset.x) continue;
      if (kids.length === 1 && kids[0].nodeType === 1 && kids[0].tagName === 'SPAN' && !kids[0].dataset.x) {
        const inner = kids[0];
        for (const k of ['fs', 'ff', 'c', 'heading']) if (inner.dataset[k]) sp.dataset[k] = inner.dataset[k];
        inner.replaceWith(...inner.childNodes);
        changed = true;
        break;
      }
      if (!sp.dataset.fs && !sp.dataset.ff && !sp.dataset.c && !sp.dataset.heading) { sp.replaceWith(...sp.childNodes); changed = true; break; }
    }
  }
}

// <span data-…> with the matching inline style so the browser shows it.
export function spanOpen({ fs, ff, c, heading }) {
  const attrs = [], css = [];
  const n = parseFloat(fs);
  if (n > 0 && n < 1000) { attrs.push(`data-fs="${round2(n)}"`); css.push(`font-size:${round2(n)}px`); }
  if (ff && FONTS[ff]) { attrs.push(`data-ff="${ff}"`); css.push(`font-family:${fontCss(ff).replace(/"/g, "'")}`); }
  if (c && /^#[0-9a-f]{6}$/i.test(c)) { attrs.push(`data-c="${c.toLowerCase()}"`); css.push(`color:${c.toLowerCase()}`); }
  // StudyNotes 1.8.0 drops this level on edit and keeps the ordinary size, colour and bold.
  if (/^[123]$/.test(heading || '')) attrs.push(`data-heading="${heading}"`);
  if (!attrs.length) return '';
  return `<span ${attrs.join(' ')}${css.length ? ` style="${css.join(';')}"` : ''}>`;
}

// HTML stored in page files can come from another PC (Drive sync) or be
// edited by hand, so it is always cleaned before it reaches the DOM.
// Cached because pages re-render often and the HTML rarely changes.
const safeCache = new Map();
export function safeHtml(html) {
  let out = safeCache.get(html);
  if (out === undefined) {
    out = sanitizeHtml(html);
    if (safeCache.size > 2000) safeCache.clear();
    safeCache.set(html, out);
  }
  return out;
}

// external: HTML from another program (line breaks in its source are just
// spaces). Our own text boxes use pre-wrap: a "\n" there is a real new line.
// Character positions of a range inside a text box (text + <br> = 1 char),
// and back – survives re-rendering the box's markup.
function textOffset(root, node, off) {
  let n = 0;
  const walk = (x) => {
    if (x === node) {
      if (x.nodeType === 3) { n += off; return true; }
      for (let i = 0; i < off && i < x.childNodes.length; i++) n += textLen(x.childNodes[i]);
      return true;
    }
    if (x.nodeType === 3) { n += x.nodeValue.length; return false; }
    if (x.nodeName === 'BR') { n += 1; return false; }
    for (const c of x.childNodes) if (walk(c)) return true;
    return false;
  };
  walk(root);
  return n;
}
function textLen(x) {
  if (x.nodeType === 3) return x.nodeValue.length;
  if (x.nodeName === 'BR') return 1;
  let n = 0;
  for (const c of x.childNodes) n += textLen(c);
  return n;
}
function rangeOffsets(root, range) {
  if (!range || !root.contains(range.startContainer)) return null;
  return [textOffset(root, range.startContainer, range.startOffset), textOffset(root, range.endContainer, range.endOffset)];
}
function rangeAt(root, start, end) {
  const r = document.createRange();
  let n = 0, set = 0;
  const place = (x, which, at) => (which === 0 ? r.setStart(x, at) : r.setEnd(x, at));
  const walk = (x) => {
    if (set === 2) return;
    if (x.nodeType === 3) {
      const len = x.nodeValue.length;
      if (set === 0 && start <= n + len) { place(x, 0, start - n); set = 1; }
      if (set === 1 && end <= n + len) { place(x, 1, end - n); set = 2; return; }
      n += len;
      return;
    }
    if (x.nodeName === 'BR') {
      const parent = x.parentNode, idx = [...parent.childNodes].indexOf(x);
      if (set === 0 && start <= n) { r.setStart(parent, idx); set = 1; }
      if (set === 1 && end <= n) { r.setEnd(parent, idx); set = 2; return; }
      n += 1;
      if (set === 0 && start === n) { r.setStart(parent, idx + 1); set = 1; }
      return;
    }
    for (const c of x.childNodes) walk(c);
  };
  walk(root);
  if (set === 1) r.setEnd(root, root.childNodes.length);
  return set ? r : null;
}

// trimEnd: false keeps the line breaks at the very end (the empty last line of a box being edited).
export function sanitizeHtml(html, external = false, { keepHeadings = !external, trimEnd = true } = {}) {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const out = [];
  const walk = (node) => {
    if (node.nodeType === 3) {
      out.push(external ? escHtml(node.nodeValue.replace(/[\r\n]+/g, ' ')) : node.nodeValue.replace(/\r/g, '').split('\n').map(escHtml).join('<br>'));
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();
    if (SKIP.has(tag)) return;
    if (tag === 'br') { out.push('<br>'); return; }
    // An extension's inline element: kept as <span data-x data-v [data-display]>
    // with its plain-text fallback inside (what older versions and search see).
    if (tag === 'span' && node.dataset && node.dataset.x && /^[a-z0-9-]+(?::[a-z0-9-]+)?$/.test(node.dataset.x)) {
      const display = node.dataset.display === '1';
      const fallback = extensions.fallbackText(node.dataset.x, node.dataset.v || '', display, node.dataset.rendered ? null : node);
      out.push(`<span data-x="${escHtml(node.dataset.x)}" data-v="${escHtml(node.dataset.v || '').replace(/"/g, '&quot;')}"${display ? ' data-display="1"' : ''}>${escHtml(fallback)}</span>`);
      return;
    }
    const st = node.style || {};
    const bold = tag === 'b' || tag === 'strong' || /^(bold|[6-9]00)$/.test(st.fontWeight || '');
    const ital = tag === 'i' || tag === 'em' || st.fontStyle === 'italic';
    const under = tag === 'u' || /underline/.test(st.textDecoration || st.textDecorationLine || '');
    const block = BLOCK.has(tag);
    // Our own per-word size / font / colour (see shared/richtext.js).
    const { fs, ff, c, heading } = node.dataset || {};
    const span = tag === 'span' ? spanOpen({ fs, ff, c, heading: keepHeadings ? heading : undefined }) : '';
    // (a list level: shared/bullets.js)
    if (block) out.push(tag === 'div' && !external && /^[1-5]$/.test(node.dataset.li || '') ? `<div data-li="${node.dataset.li}">` : '<div>');
    if (tag === 'li') out.push('• ');
    if (span) out.push(span);
    if (bold) out.push('<b>');
    if (ital) out.push('<i>');
    if (under) out.push('<u>');
    for (const c of node.childNodes) walk(c);
    if (tag === 'td' || tag === 'th') out.push(' ');
    if (under) out.push('</u>');
    if (ital) out.push('</i>');
    if (bold) out.push('</b>');
    if (span) out.push('</span>');
    if (block) out.push('</div>');
  };
  for (const c of doc.body.childNodes) walk(c);
  const clean = out.join('').replace(/<div(?: data-li="\d")?><\/div>/g, '');
  return trimEnd ? clean.replace(/(<br>)+$/, '') : clean;
}

const hasFormatting = (html) => /<(b|i|u)>|<span data-|<div data-li/i.test(html || '');

// What an edited box or table cell stores: its markup, and its plain text. Without
// formatting the lines are counted from the markup (with the empty last line the caret may
// stand on), not by innerText, which counts an empty line typed with Enter twice.
function editedContent(node) {
  const full = sanitizeHtml(node.innerHTML, false, { trimEnd: false });
  const html = full.replace(/(<br>)+$/, '');
  const rich = hasFormatting(html);
  return { html, rich, text: rich ? richToPlain(html) : editedPlain(full) };
}

// ---------- table parsing ----------
function tableFromHtml(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const table = doc.querySelector('table');
  if (!table) return null;
  const rows = [];
  for (const tr of [...table.querySelectorAll('tr')].slice(0, 200)) {
    const cells = [];
    for (const td of [...tr.children].filter((c) => /^(td|th)$/i.test(c.tagName)).slice(0, 30)) {
      const text = td.innerText !== undefined && td.innerText !== '' ? td.innerText : td.textContent;
      const cell = { t: String(text || '').replace(/ /g, ' ').trim() };
      const bg = td.getAttribute('bgcolor') || (td.style && td.style.backgroundColor);
      if (bg && !/transparent|rgba\(0, 0, 0, 0\)/.test(bg)) cell.bg = toHex(bg);
      if (td.tagName.toLowerCase() === 'th' || td.querySelector('b,strong') || /bold|[6-9]00/.test((td.style && td.style.fontWeight) || '')) cell.b = true;
      const span = Math.min(10, parseInt(td.getAttribute('colspan') || '1', 10) || 1);
      cells.push(cell);
      for (let k = 1; k < span; k++) cells.push({ t: '' });
    }
    if (cells.length) rows.push(cells);
  }
  return rows.length ? rows : null;
}

function tableFromTsv(text) {
  const lines = String(text).replace(/\r/g, '').replace(/\n+$/, '').split('\n');
  if (!lines.length || !lines.some((l) => l.includes('\t'))) return null;
  const rows = lines.slice(0, 200).map((l) => l.split('\t').slice(0, 30).map((t) => ({ t: t.trim() })));
  return Math.max(...rows.map((r) => r.length)) >= 2 ? rows : null;
}

function toHex(c) {
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.fillStyle = '#000000';
  ctx.fillStyle = c;
  return ctx.fillStyle.startsWith('#') ? ctx.fillStyle : '#ffffff';
}

// ---------- images ----------
async function blobToImage(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Normalise any image to PNG/JPEG bytes the PDF export can embed, downscaling huge photos.
async function prepareImage(bytes, mime) {
  const type = (mime || '').toLowerCase();
  const blob = new Blob([bytes], { type: type || 'application/octet-stream' });
  const img = await blobToImage(blob);
  const w = img.naturalWidth, hgt = img.naturalHeight;
  const big = Math.max(w, hgt) > MAX_IMAGE_SIDE;
  if (!big && (type === 'image/png' || type === 'image/jpeg')) {
    return { bytes: new Uint8Array(bytes), ext: type === 'image/png' ? 'png' : 'jpg', w, h: hgt };
  }
  const k = big ? MAX_IMAGE_SIDE / Math.max(w, hgt) : 1;
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(hgt * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const asJpeg = type === 'image/jpeg';
  const out = await new Promise((r) => c.toBlob(r, asJpeg ? 'image/jpeg' : 'image/png', 0.9));
  c.width = c.height = 0;
  return { bytes: new Uint8Array(await out.arrayBuffer()), ext: asJpeg ? 'jpg' : 'png', w, h: hgt };
}

function mimeFromName(name) {
  const ext = String(name).split('.').pop().toLowerCase();
  return { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' }[ext] || '';
}

// Text box markup with the extensions' inline elements shown (docs/EXTENSIONS.md).
export function setBoxHtml(el, t) {
  if (t.html) {
    el.innerHTML = safeHtml(t.html);
    if (t.html.includes('data-x')) extensions.renderInline(el, { color: t.c, fontSize: t.fs });
    if (t.html.includes('data-li')) layoutLists(el);
  } else el.textContent = t.text;
}

// Insert selection markers in a clone so the sanitizer and rich-text parser
// count Enter, Shift+Enter and inline formulas the same way as they do on save.
// -> { html (sanitised, with the markers as text), a, b ('' for a caret) } or null
function markedSelection(el) {
  const selection = window.getSelection();
  const range = selection.rangeCount && selection.getRangeAt(0);
  if (!range || !el.contains(range.commonAncestorContainer)) return null;
  const copy = el.cloneNode(true);
  const counterpart = (node) => {
    const indexes = [];
    for (let n = node; n !== el; n = n.parentNode) indexes.push([...n.parentNode.childNodes].indexOf(n));
    return indexes.reverse().reduce((n, i) => n.childNodes[i], copy);
  };
  const insert = (node, offset, token) => {
    const point = document.createRange();
    point.setStart(node, offset);
    point.insertNode(document.createTextNode(token));
  };
  const start = counterpart(range.startContainer), end = counterpart(range.endContainer);
  const a = crypto.randomUUID(), b = range.collapsed ? '' : crypto.randomUUID();
  if (b) insert(end, range.endOffset, b);
  insert(start, range.startOffset, a);
  return { html: sanitizeHtml(copy.innerHTML), a, b };
}

function headingSelection(el) {
  const marked = markedSelection(el);
  if (!marked) return null;
  const { a, b } = marked;
  const paras = parseRich(marked.html);
  const positions = new Map();
  let offset = 0;
  paras.forEach((runs, index) => {
    let column = 0;
    for (const r of runs) {
      for (const token of (b ? [a, b] : [a])) {
        const at = r.t.indexOf(token);
        if (at < 0) continue;
        positions.set(token, { index, column: column + at, offset: offset + column + at });
        r.t = r.t.replace(token, '');
      }
      column += r.t.length;
    }
    offset += column + 1;
  });
  const from = positions.get(a), to = b ? positions.get(b) : from;
  if (!from || !to) return null;
  return { paras, first: from.index, last: to.index - (to.column === 0 && to.index > from.index ? 1 : 0), offsets: [from.offset, to.offset] };
}

// The lists of the box being edited, read from what is on screen: the markup with the
// selection marks, which paragraphs the selected words touch (null: no words selected –
// the whole box; with `caret`: the caret's paragraph), and the marks to hand to the list helpers.
function listView(el, caret = false) {
  const marked = markedSelection(el);
  const html = marked ? marked.html : sanitizeHtml(el.innerHTML);
  const marks = marked ? [marked.a, marked.b].filter(Boolean) : [];
  const range = marked && (marked.b || caret) ? selectedParagraphs(html, marked.a, marked.b || marked.a) : null;
  return { html, marks, range, marked };
}

// The box's markup made from `html` (with the selection marks of `marked` in it): the same
// words selected again, an emptied paragraph still a line, formulas drawn, lists laid out.
function applyMarkup(el, html, marked, box) {
  el.innerHTML = sanitizeHtml(html, false, { trimEnd: false });
  restoreMarks(el, marked);
  for (const div of el.querySelectorAll('div')) if (!div.firstChild) div.append(document.createElement('br'));
  if (box) extensions.renderInline(el, { color: box.c, fontSize: box.fs });
  layoutLists(el);
}

// The undo steps of list changes made by script, per box (see box-history.js).
const histories = new WeakMap();
const boxHistoryOf = (el) => histories.get(el);

// After the box's markup was replaced: select the same words again (the marks put in the
// markup stand where the selection began and ended) and take the marks out.
function restoreMarks(el, marked) {
  if (!marked) return;
  const take = (mark) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = n.nodeValue.indexOf(mark);
      if (at < 0) continue;
      n.nodeValue = n.nodeValue.replace(mark, '');
      if (n.nodeValue) return [n, at];
      const place = [n.parentNode, [...n.parentNode.childNodes].indexOf(n)]; // (no empty text node left behind)
      n.remove();
      return place;
    }
    return null;
  };
  const from = take(marked.a), to = marked.b ? take(marked.b) : from;
  if (!from || !to) return;
  const r = document.createRange();
  r.setStart(...from);
  r.setEnd(...to);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

function boxParagraphs(box) {
  return parseRich(box.html ? safeHtml(box.html) : plainToHtml(box.text || ''));
}

function headingLevel(paras) {
  const levels = new Set(paras.flat().filter((r) => r.t.trim()).map((r) => r.heading || 0));
  return levels.size === 1 ? [...levels][0] : 0;
}

function headingInParagraph(el, paragraph) {
  const spans = el.querySelectorAll('[data-heading]');
  const copy = el.cloneNode(true);
  const token = crypto.randomUUID();
  copy.querySelectorAll('[data-heading]').forEach((span, i) => span.prepend(token + i + ';'));
  const text = parseRich(sanitizeHtml(copy.innerHTML))[paragraph]?.map((run) => run.t).join('') || '';
  const mark = new RegExp(token + '(\\d+);').exec(text);
  return mark ? spans[Number(mark[1])] : null;
}

function headingHtml(paras, first, last, level, style) {
  const lines = paras.map((runs, index) => runs.filter((r) => r.t || r.ix).map((run) => {
    const r = index >= first && index <= last ? { ...run, ...style, heading: level, b: !!level } : run;
    let html = escHtml(r.t);
    if (r.ix) html = `<span data-x="${r.ix}" data-v="${escHtml(r.iv).replace(/"/g, '&quot;')}"${r.disp ? ' data-display="1"' : ''}>${html}</span>`;
    if (r.u) html = `<u>${html}</u>`;
    if (r.i) html = `<i>${html}</i>`;
    if (r.b) html = `<b>${html}</b>`;
    const tag = spanOpen(r);
    return tag ? tag + html + '</span>' : html;
  }).join(''));
  if (!paras.some((p) => p.li)) return lines.join('<br>');
  // list items keep their blocks and levels (a soft line break stays inside its block)
  let out = '';
  paras.forEach((p, i) => {
    if (p.cont && i > 0) { out += '<br>' + lines[i]; return; }
    out += (i ? '</div>' : '') + (p.li ? `<div data-li="${p.li}">` : '<div>') + (lines[i] || '<br>');
  });
  return out + '</div>';
}

// did the box change since te.before was taken (its measured size aside)?
const UNDO_KEYS = ['text', 'html', 'b', 'i', 'u', 'ff', 'fs', 'c', 'al', 'bx', 'bg', 'bc', 'br', 'fx'];
function textChanged(te, t) {
  const prev = te.before.texts.find((q) => q.id === te.id);
  return !prev || UNDO_KEYS.some((k) => prev[k] !== t[k]);
}

export const objectsMixin = {
  // ---------- text boxes ----------
  addText(pageId, t) {
    const before = this.pageData(pageId);
    this.setPageData(pageId, { ...before, texts: before.texts.concat([t]) });
    this.textEdit = { pageId, id: t.id, before };
    const v = this.viewer.viewById(pageId);
    const el = v && v.el.querySelector(`.textbox[data-id="${t.id}"]`);
    if (el) { el.setAttribute('contenteditable', 'true'); el.focus(); }
  },

  fitWorksheetText(page, original, inside, color) {
    const t = this.pageData(page.id).texts.find((t) => t.id === original.id);
    if (!t?.aw || t.x !== original.x || t.y !== original.y) return;
    const el = this.viewer.viewById(page.id)?.el.querySelector(`.textbox[data-id="${t.id}"]`);
    if (!el) return;
    const wrap = el.closest('.textbox-wrap');
    const layout = {
      x: round2(inside.x0), y: round2(inside.y0), w: round2(inside.x1 - inside.x0), aw: false,
      fs: Math.min(t.fs, Math.floor((inside.y1 - inside.y0) / LINE_H)), c: t.c === original.c ? color : t.c,
    };
    // Keep the contenteditable node and caret that the user is already typing into.
    Object.assign(wrap.style, { left: layout.x + 'px', top: layout.y + 'px' });
    Object.assign(el.style, { fontSize: layout.fs + 'px', color: layout.c });
    this.applyBoxLook(el, wrap, { ...t, ...layout }, page);
    this.syncTextFromDom(page.id, t.id, el, layout);
    this.textBar.update();
  },

  // Text boxes, pictures and tables in stacking order: back layer below the
  // ink, front layer above it (see shared/stacking.js).
  renderObjects(view) {
    const data = this.displayPageData(view.page.id);
    view.itemsLayer.replaceChildren();
    view.textLayer.replaceChildren();
    const dark = darkPaper(view.page);
    for (const [layer, host] of [['b', view.itemsLayer], ['f', view.textLayer]]) {
      for (const { kind, obj } of stacked(data, layer)) {
        const el = kind === 'text' ? this.textboxElement(view, obj) : this.itemElement(obj, dark);
        if (el) host.append(el);
      }
    }
    renderFormFields(this, view);
    this.measureTables(view);
    this.measureTexts(view);
    if (this.tools && this.tools.sel && this.tools.sel.pageId === view.page.id) this.tools.refreshSelectionEls();
  },
  renderTexts(view) { this.renderObjects(view); },
  renderItems(view) { this.renderObjects(view); },

  // The frame around a text box (selection, hit-testing, export) uses the
  // height the text really has on screen. It changes with the width, the
  // font, pasted text … so every text box is watched; a new height is only a
  // measurement (stored with the next real change, not marked as changed).
  textResizeObserver() {
    if (!this._textRO) {
      this._textRO = new ResizeObserver((entries) => {
        const touched = new Set();
        for (const en of entries) {
          const el = en.target, info = el._tb;
          if (!info || !el.isConnected || !el.offsetHeight) continue;
          const d = this.doc.pages[info.pageId];
          const t = d && d.texts.find((q) => q.id === info.id);
          if (!t) continue;
          const hgt = round2(el.offsetHeight);
          const lines = Math.max(1, Math.round(el.offsetHeight / (t.fs * (t.lh || LINE_H))));
          const wid = t.aw && el.offsetWidth ? round2(el.offsetWidth + 1) : t.w;
          if (Math.abs((t.h || 0) - hgt) < 0.5 && (t.lines || 1) === lines && Math.abs((t.w || 0) - wid) < 0.5) continue;
          this.doc.pages[info.pageId] = { ...d, texts: d.texts.map((q) => (q.id === t.id ? { ...q, h: hgt, lines, w: wid } : q)) };
          touched.add(info.pageId);
        }
        const sel = this.tools && this.tools.sel;
        if (sel && touched.has(sel.pageId)) this.tools.refreshSelectionEls();
      });
    }
    return this._textRO;
  },

  textboxElement(view, t) {
    const el = h('div', {
      class: 'textbox', dataset: { id: t.id }, spellcheck: 'true',
      style: {
        width: t.w + 'px', fontSize: t.fs + 'px', color: t.c, fontFamily: fontCss(t.ff),
        // the blinking caret: light on dark paper (the box's own colour may be dark under light words)
        caretColor: darkPaper(view.page) ? '#e6e7ea' : '',
        fontWeight: t.b ? '700' : '400', fontStyle: t.i ? 'italic' : 'normal', textDecoration: t.u ? 'underline' : 'none',
        textAlign: t.al || 'left',
        // (recognised paragraphs keep the scan's line spacing)
        ...(t.lh ? { lineHeight: String(t.lh), minHeight: t.lh + 'em' } : {}),
      },
    });
    setBoxHtml(el, t);
    const grip = h('div', { class: 'tb-handle grip', title: 'Drag to move' });
    const resizeL = h('div', { class: 'tb-handle resize left', title: 'Drag to change the width' });
    const resize = h('div', { class: 'tb-handle resize right', title: 'Drag to change the width' });
    const wrap = h('div', { class: 'textbox-wrap', dataset: { id: t.id }, style: { left: t.x + 'px', top: t.y + 'px', width: t.w + 'px' } }, el, grip, resizeL, resize);
    this.applyBoxLook(el, wrap, t, view.page);
    el._tb = { pageId: view.page.id, id: t.id };
    if (t.contents && typeof t.contentsLink?.pageId === 'string') {
      el.classList.add('contents-link');
      el.setAttribute('role', 'link');
      el.tabIndex = 0;
      el.addEventListener('pointerdown', (ev) => { ev.preventDefault(); ev.stopPropagation(); });
      el.addEventListener('click', () => this.goToContents(t.contentsLink));
      el.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); this.goToContents(t.contentsLink); }
      });
    }
    this.textResizeObserver().observe(el);
    this.setTextEditable(el);
    this.bindTextbox(view, t.id, el, grip, resize, wrap, resizeL);
    return wrap;
  },

  // Fill / border / corners, and the auto width of new boxes: they start thin
  // and grow while typing, up to the page edge, then the text wraps.
  applyBoxLook(el, wrap, t, page) {
    const box = boxStyle(t);
    Object.assign(el.style, box
      ? { background: box.bg || 'transparent', border: box.bc ? `${BOX_BORDER}px solid ${box.bc}` : 'none', borderRadius: box.br + 'px', padding: `${BOX_PAD_Y}px ${BOX_PAD_X}px` }
      : { background: '', border: '', borderRadius: '', padding: '' });
    wrap.classList.toggle('boxed', !!box);
    // "Match the document": as soft as the scanned text around it, in the
    // photo's perspective and light (straight, sharp and plain while editing)
    const soft = softOf(t);
    el.classList.toggle('fx', soft > 0);
    if (soft > 0) el.style.setProperty('--fx', soft + 'px'); else el.style.removeProperty('--fx');
    const H = soft > 0 ? boxWarp(t) : null;
    el.style.setProperty('--rot', (t.r || 0) + 'deg');
    // (rotation around the box centre, then the perspective from the top-left corner)
    el.style.transformOrigin = H ? '0 0' : '50% 50%';
    el.style.transform = H ? `translate(50%, 50%) rotate(${t.r || 0}deg) translate(-50%, -50%) ${cssMatrix3d(H)}` : (t.r ? `rotate(${t.r}deg)` : '');
    el.classList.toggle('warp', !!H);
    const grad = soft > 0 && validStops(t.cg) && !box;
    el.classList.toggle('grad', grad);
    if (grad) {
      el.style.setProperty('--c', t.c || '#000000');
      el.style.backgroundImage = `linear-gradient(90deg, ${t.cg.map(([u, c]) => `${c} ${u}px`).join(', ')})`;
      Object.assign(el.style, { color: 'transparent', webkitBackgroundClip: 'text', backgroundClip: 'text', textDecorationColor: t.c || '#000000' });
    } else if (el.style.backgroundClip === 'text') {
      Object.assign(el.style, { backgroundImage: '', webkitBackgroundClip: '', backgroundClip: '', color: t.c, textDecorationColor: '' });
    }
    if (t.aw) {
      const maxW = this.textMaxWidth(page, t.x);
      el.style.width = 'max-content';
      el.style.maxWidth = maxW + 'px';
      wrap.style.width = 'auto';
      wrap.dataset.aw = '1';
    } else {
      el.style.width = t.w + 'px';
      el.style.maxWidth = '';
      wrap.style.width = t.w + 'px';
      delete wrap.dataset.aw;
    }
  },

  textMaxWidth(page, x) {
    return textMaxWidth(page, x);
  },

  // Text sample from the current page (or notebook if the current page is empty),
  // used by font pickers when styling a brand-new empty text box.
  notebookSampleText() {
    const pageText = (pg) => {
      if (!pg) return '';
      const d = this.pageData(pg.id);
      const parts = [];
      for (const t of d.texts || []) { const s = t.text || richToPlain(t.html || ''); if (s && s.trim()) parts.push(s); }
      for (const it of d.items || []) {
        if (it.type !== 'table') continue;
        for (const row of it.cells || []) for (const c of row || []) {
          const s = (c && (c.t || richToPlain(c.h || ''))) || '';
          if (s.trim()) parts.push(s);
        }
      }
      if (pg.kind === 'pdf') {
        const idx = this.doc?.textIndexes?.[pg.src || 'main'];
        const raw = idx?.pages?.[pg.pdfPage]; // keyed by 1-based page number
        if (typeof raw === 'string' && raw.trim()) parts.push(raw.slice(0, 2000));
        else if (raw && typeof raw.text === 'string' && raw.text.trim()) parts.push(raw.text.slice(0, 2000));
      }
      return parts.join(' ').trim();
    };
    const cur = this.pages?.[this.viewer?.currentIndex || 0];
    const fromCur = pageText(cur);
    if (fromCur) return fromCur;
    for (const pg of this.pages || []) {
      if (pg === cur) continue;
      const s = pageText(pg);
      if (s) return s;
    }
    return this.doc?.nb?.title || '';
  },

  setTextEditable(el) {
    if (this.readOnly) {
      el.removeAttribute('contenteditable');
      if (document.activeElement === el) el.blur();
      return;
    }
    const editing = this.textEdit && this.textEdit.id === el.dataset.id;
    if (this.toolState.tool === 'text' || editing) el.setAttribute('contenteditable', 'true');
    else { el.removeAttribute('contenteditable'); if (document.activeElement === el) el.blur(); }
  },

  // Double-click with the select tool: edit an existing text box.
  // at: { x, y } of a double-click → that word is selected (not everything)
  editText(pageId, id, at = null) {
    if (this.readOnly) { this.notifyReadOnly(); return; }
    const v = this.viewer.viewById(pageId);
    const el = v && v.el.querySelector(`.textbox[data-id="${id}"]`);
    if (!el) return;
    this.textEdit = { pageId, id, before: this.pageData(pageId) };
    el.setAttribute('contenteditable', 'true');
    el.focus();
    const s = window.getSelection();
    const hit = at && document.caretRangeFromPoint && document.caretRangeFromPoint(at.x, at.y);
    const node = hit && hit.startContainer;
    if (node && node.nodeType === 3 && el.contains(node) && typeof Intl.Segmenter === 'function') {
      // the word under the pointer (caret positions sit between letters, so a
      // click on the left half of a letter lands before it: look at both sides)
      const off = hit.startOffset;
      const segs = [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(node.data)];
      const at = (o) => segs.find((g) => g.index <= o && o < g.index + g.segment.length);
      let w = at(off);
      if (!(w && w.isWordLike) && off > 0) { const p = at(off - 1); if (p && p.isWordLike) w = p; }
      if (w && w.isWordLike) {
        const r = document.createRange();
        r.setStart(node, w.index);
        r.setEnd(node, w.index + w.segment.length);
        s.removeAllRanges();
        s.addRange(r);
        return;
      }
    }
    const r = document.createRange();
    r.selectNodeContents(el);
    s.removeAllRanges();
    s.addRange(r);
  },

  bindTextbox(view, id, el, grip, resize, wrap, resizeL) {
    const pageId = view.page.id;
    const find = () => this.pageData(pageId).texts.find((t) => t.id === id);
    el.addEventListener('focus', () => {
      document.execCommand('styleWithCSS', false, false);
      if (!this.textEdit || this.textEdit.id !== id) this.textEdit = { pageId, id, before: this.pageData(pageId) };
      wrap.classList.add('editing');
      this.textBar.update();
    });
    const hist = new BoxHistory(el, {
      sig: (x) => sanitizeHtml(x.innerHTML, false, { trimEnd: false }),
      offsets: (x) => { const s = window.getSelection(); return s.rangeCount ? rangeOffsets(x, s.getRangeAt(0)) : null; },
      select: (x, o) => { const r = o && rangeAt(x, o[0], o[1]); if (r) { const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); } },
      changed: (x) => { layoutLists(x, true); this.syncTextFromDom(pageId, id, x); this.textBar.update(); },
    });
    histories.set(el, hist);
    el.addEventListener('input', (e) => {
      hist.input(e);
      // the numbers after an edit of the user's own (a deleted item …): counted again, undone with it
      if (!hist.busy && !e.isComposing && !/^history/.test(e.inputType || '') && el.querySelector('div[data-li]')) {
        const v = listView(el);
        const next = renumber(v.html, { marks: v.marks });
        if (next !== v.html) hist.afterNative(() => applyMarkup(el, next, v.marked, find()));
      }
      if (el.querySelector('div[data-li], div[style]')) layoutLists(el);
      this.syncTextFromDom(pageId, id, el);
      this.textBar.schedulePosition();
    });
    // An extension's inline element (a formula …) got a new value: show it, keep it (one undo step)
    const setInline = (sp, v) => {
      const t0 = find();
      if (v !== null && v !== sp.dataset.v) sp.dataset.v = v;
      delete sp.dataset.rendered;
      extensions.renderInline(el, { color: t0 && t0.c, fontSize: t0 && t0.fs });
      if (v === null) return;
      if (this.textEdit && this.textEdit.id === id) { this.syncTextFromDom(pageId, id, el); return; }
      const before = this.pageData(pageId);
      const html = sanitizeHtml(el.innerHTML);
      this.commit(pageId, before, { ...before, texts: before.texts.map((t) => (t.id === id ? { ...t, html, text: richToPlain(html) } : t)) });
    };
    // While the box is edited, one click on a formula edits it in place (the caret where it was
    // clicked); a double-click opens its source. (the click waits a moment for a second one)
    let clickTimer = 0;
    el.addEventListener('click', (e) => {
      const sp = e.target.closest && e.target.closest('span[data-x][data-rendered]');
      if (!sp || !el.contains(sp) || sp.dataset.inplace || !extensions.canEditInPlace(sp)) return;
      if (!this.textEdit || this.textEdit.id !== id || e.detail > 1) return;
      const at = { x: e.clientX, y: e.clientY };
      clearTimeout(clickTimer);
      clickTimer = setTimeout(async () => {
        // (the box may have stopped being edited in the meantime)
        if (this.destroyed || !sp.isConnected || !this.textEdit || this.textEdit.id !== id) return;
        sp.dataset.inplace = '1';
        const v = await extensions.editInlineInPlace(sp, at);
        // Enter / Esc (the focus is still in the formula, or elsewhere in the box): typing goes on in the box;
        // a click elsewhere: editing ends there
        const inside = el.contains(document.activeElement);
        delete sp.dataset.inplace;
        setInline(sp, v);
        if (inside) el.focus();
        else if (this.textEdit && this.textEdit.id === id) { wrap.classList.remove('editing'); this.finishTextEdit(); }
      }, 260);
    });
    el.addEventListener('dblclick', async (e) => {
      const sp = e.target.closest && e.target.closest('span[data-x][data-rendered]');
      if (!sp || !el.contains(sp) || sp.dataset.inplace) return;
      clearTimeout(clickTimer);
      e.preventDefault(); e.stopPropagation();
      const v = await extensions.editInline(sp);
      if (v !== null && v !== sp.dataset.v) setInline(sp, v);
    });
    el.addEventListener('blur', (e) => {
      // focus went into a formula being edited in place: the box is still being edited
      if (e.relatedTarget && el.contains(e.relatedTarget)) return;
      clearTimeout(clickTimer);
      wrap.classList.remove('editing');
      // Clicking into the text bar (e.g. the size field) keeps editing alive.
      if (e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.text-bar, .tool-options, .menu')) return;
      this.finishTextEdit();
    });
    el.addEventListener('keydown', (e) => {
      this.textBar.release(); // typing: the bar may follow the growing box again
      if (e.key === 'Escape') { e.preventDefault(); el.blur(); }
      else if (historyKey(e)) { if (hist[historyKey(e)]()) e.preventDefault(); }
      else if ((e.key === 'Enter' || e.key === 'Backspace' || e.key === 'Tab') && listKey(e, el, this.listApi(pageId, id, el))) e.preventDefault(); // lists like a word processor
      e.stopPropagation(); // don't trigger tool shortcuts while typing
    });
    el.addEventListener('paste', (e) => {
      if (e.target && e.target.closest && e.target.closest('[data-inplace]')) return; // into the formula being edited
      e.preventDefault();
      e.stopPropagation();
      const html = e.clipboardData.getData('text/html');
      const text = e.clipboardData.getData('text/plain');
      const ext = extensions.pasteTransform({ html, text, target: 'textbox' });
      if (ext) { document.execCommand('insertHTML', false, sanitizeHtml(ext.html, false, { keepHeadings: false })); extensions.renderInline(el); this.syncTextFromDom(pageId, id, el); }
      else if (this.settings.pasteFormatting && html) document.execCommand('insertHTML', false, sanitizeHtml(html, true));
      else document.execCommand('insertText', false, text.replace(/\u00a0/g, ' '));
    });
    // Move / resize with the handles (text tool, or select tool on a selected box).
    const drag = (handle, mode) => handle.addEventListener('pointerdown', (e) => {
      if (this.toolState.tool !== 'text' && this.toolState.tool !== 'select' && this.toolState.tool !== 'lasso') return;
      if (this.tools.sel) this.tools.clearSelection(true);
      e.preventDefault(); e.stopPropagation();
      handle.setPointerCapture(e.pointerId);
      const t0 = find();
      const before = this.pageData(pageId);
      const sx = e.clientX, sy = e.clientY, z = this.viewer.zoom;
      this.textBar.hold(true);
      const move = (ev) => {
        const dx = (ev.clientX - sx) / z, dy = (ev.clientY - sy) / z;
        if (mode === 'move') { wrap.style.left = t0.x + dx + 'px'; wrap.style.top = t0.y + dy + 'px'; }
        else if (mode === 'resizeL') {
          const w = Math.max(30, t0.w - dx);
          wrap.style.left = t0.x + t0.w - w + 'px'; wrap.style.width = w + 'px'; el.style.width = w + 'px'; el.style.maxWidth = '';
        } else { const w = Math.max(30, t0.w + dx); wrap.style.width = w + 'px'; el.style.width = w + 'px'; el.style.maxWidth = ''; }
      };
      const up = (ev) => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        setTimeout(() => this.textBar.hold(false), 0); // after the box landed: the bar comes back there
        const dx = (ev.clientX - sx) / z, dy = (ev.clientY - sy) / z;
        if (Math.abs(dx) + Math.abs(dy) < 0.5) return;
        // A width set by hand stays fixed (the box no longer grows by itself).
        const after = { ...before, texts: before.texts.map((t) => {
          if (t.id !== id) return t;
          if (mode === 'move') return { ...t, x: round2(t.x + dx), y: round2(t.y + dy) };
          if (mode === 'resizeL') { const w = Math.max(30, t.w - dx); return { ...t, x: round2(t.x + t.w - w), w: round2(w), aw: false }; }
          return { ...t, w: round2(Math.max(30, t.w + dx)), aw: false };
        }) };
        this.commit(pageId, before, after);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
    drag(grip, 'move');
    drag(resize, 'resize');
    if (resizeL) drag(resizeL, 'resizeL');
  },

  syncTextFromDom(pageId, id, el, bodyStyle = null) {
    const d = this.pageData(pageId);
    const t0 = d.texts.find((t) => t.id === id);
    if (!t0) return;
    const { html, rich, text } = editedContent(el);
    const layout = bodyStyle || t0;
    const lines = Math.max(1, Math.round(el.offsetHeight / (layout.fs * (layout.lh || LINE_H))));
    const hgt = round2(el.offsetHeight);
    const texts = d.texts.map((t) => {
      if (t.id !== id) return t;
      const n = { ...t, ...bodyStyle, text, lines, h: hgt };
      if (n.aw) n.w = round2(el.offsetWidth + 1); // layout px (the page layer is scaled by CSS)
      if (rich) n.html = html; else delete n.html;
      return n;
    });
    this.doc.pages[pageId] = { ...d, texts };
    this.markDirty(pageId);
    this.sidebar.invalidate(pageId, true);
  },

  finishTextEdit(blur = false) {
    const te = this.textEdit;
    if (!te) return;
    this.textEdit = null;
    const v = this.viewer && this.viewer.viewById(te.pageId);
    const el = v && v.el.querySelector(`.textbox[data-id="${te.id}"]`);
    if (el) {
      if (blur && document.activeElement === el) el.blur();
      if (this.toolState.tool !== 'text') el.removeAttribute('contenteditable');
      // The frame goes away as soon as editing ends – also when focus had moved
      // into the text bar (size field…) and the box itself never lost focus.
      const wrap = el.closest('.textbox-wrap');
      if (wrap) wrap.classList.remove('editing');
      // forget the text selection inside the box (it would catch later pastes)
      const s = window.getSelection();
      if (s && s.anchorNode && el.contains(s.anchorNode)) s.removeAllRanges();
    }
    const d = this.pageData(te.pageId);
    const t = d.texts.find((q) => q.id === te.id);
    if (t && !(t.text || '').trim()) {
      const after = { ...d, texts: d.texts.filter((q) => q.id !== te.id) };
      const existed = te.before.texts.some((q) => q.id === te.id);
      if (existed) { this.pushUndo(te.pageId, te.before, after, true); this.setPageData(te.pageId, after); }
      else this.setPageData(te.pageId, after);
      if (this.textBar) this.textBar.update();
      return;
    }
    if (t && textChanged(te, t)) this.pushUndo(te.pageId, te.before, d, true);
    if (this.textBar) this.textBar.update();
  },

  // What changed in the box being edited, so far, as an undo step of its own;
  // editing goes on.
  checkpointTextEdit() {
    const te = this.textEdit;
    if (!te) return;
    const d = this.pageData(te.pageId);
    const t = d.texts.find((q) => q.id === te.id);
    if (!t || !(t.text || '').trim() || !textChanged(te, t)) return;
    this.pushUndo(te.pageId, te.before, d, true);
    te.before = d;
  },

  finishEditing(blur = false) {
    this.finishTextEdit(blur);
    this.finishCellEdit();
  },

  // ---------- text styling ----------
  goToContents({ pageId, textId, paragraph }) {
    const index = this.pages.findIndex((p) => p.id === pageId);
    this.finishEditing(true);
    const box = textId && this.pageData(pageId).texts.find((t) => t.id === textId);
    if (textId && (index < 0 || !box)) { this.toast('This heading was deleted – update the contents page'); return; }
    if (index < 0) { this.toast('This contents entry needs updating.'); return; }
    this.viewer.scrollToPage(index, box ? box.y : null);
    if (!box) return;
    this.viewer.update();
    const view = this.viewer.view(index);
    const el = view?.el.querySelector(`.textbox[data-id="${CSS.escape(textId)}"]`);
    if (!el) return;
    const heading = headingInParagraph(el, paragraph);
    if (!heading) { this.toast('This heading was deleted – update the contents page'); return; }
    const pageRect = view.el.getBoundingClientRect(), rect = heading.getBoundingClientRect();
    const zoom = this.viewer.zoom;
    const y = (rect.top - pageRect.top) / zoom;
    this.viewer.scrollToPage(index, y);
    this.viewer.flash(index, [[(rect.left - pageRect.left) / zoom, y, rect.width / zoom, rect.height / zoom]]);
  },

  currentHeading(target, boxes) {
    if (!boxes.some((box) => box.html?.includes('data-heading') && !box.contents)) return 0;
    const el = target.editing && this.viewer.viewById(target.pageId)?.el.querySelector(`.textbox[data-id="${target.ids[0]}"]`);
    const selected = el && headingSelection(el);
    return headingLevel(selected ? selected.paras.slice(selected.first, selected.last + 1) : boxes.flatMap(boxParagraphs));
  },

  // Is the list of `kind` ('bullet' | 'number') on for what the bar shows: every non-empty
  // paragraph (of the selected words, else of the box / every selected box) is such an item?
  currentList(target, boxes, kind = 'bullet') {
    const el = target.editing && this.viewer.viewById(target.pageId)?.el.querySelector(`.textbox[data-id="${target.ids[0]}"]`);
    if (el && boxes.length === 1) { // what is on screen: the selected words, else the whole box
      const view = listView(el);
      return listsState(view.html, kind, view.range, { marks: view.marks });
    }
    const states = boxes.filter((box) => !box.contents).map((box) => listsState(box.html || plainToHtml(box.text || ''), kind));
    return states.length > 0 && states.every(Boolean);
  },

  applyHeading(target, level) {
    const { pageId, ids, editing } = target;
    const page = this.pages.find((p) => p.id === pageId);
    if (!page) return;
    const style = notesStyle(this.settings.notesStyle, this.doc.nb.notesStyle);
    const dark = darkPaper(page);
    const palette = dark ? style.dark : style.light;
    const look = level ? { fs: headingSize(style.fs, level), ff: style.ff,
      c: dark && style.marker && level < 3 ? palette.text : palette['h' + level] } : { fs: null, ff: null, c: null };
    const resetBoxStyle = (box, paras, first, last) => {
      if (level || box.lay !== 'f' || !headingLevel(paras)) return null;
      if (paras.some((runs, i) => (i < first || i > last) && runs.some((run) => run.t.trim()))) return null;
      return { fs: style.fs, b: false, c: palette.text, lh: undefined };
    };
    const before = this.pageData(pageId);
    if (editing) {
      const box = before.texts.find((t) => t.id === ids[0]);
      const el = this.viewer.viewById(pageId)?.el.querySelector(`.textbox[data-id="${ids[0]}"]`);
      if (!el || !box || box.contents) return;
      const { paras, first, last, offsets } = headingSelection(el) || { paras: boxParagraphs(box), first: 0, last: Infinity };
      const bodyStyle = resetBoxStyle(box, paras, first, last);
      el.innerHTML = headingHtml(paras, first, last, level, look);
      if (bodyStyle) Object.assign(el.style, {
        fontSize: bodyStyle.fs + 'px', fontWeight: '400', color: bodyStyle.c, lineHeight: '', minHeight: '',
      });
      if (offsets) {
        const r = rangeAt(el, ...offsets);
        if (r) { const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); }
      }
      const layout = bodyStyle || box;
      extensions.renderInline(el, { color: layout.c, fontSize: layout.fs });
      this.syncTextFromDom(pageId, box.id, el, bodyStyle);
      return;
    }
    const texts = before.texts.map((box) => {
      if (!ids.includes(box.id) || box.contents) return box;
      const paras = boxParagraphs(box);
      const html = headingHtml(paras, 0, Infinity, level, look);
      return { ...box, ...resetBoxStyle(box, paras, 0, Infinity), html: hasFormatting(html) ? html : undefined };
    });
    this.commit(pageId, before, { ...before, texts });
  },

  // change: { ff, size, color, b, i, u, al, list, box: { bg, bc, br } | null }
  // Applies to (1) the selected words while editing, (2) the whole box being
  // edited when nothing is selected, or (3) every selected text box. The text
  // tool's defaults for new boxes follow the last choice.
  applyTextStyle(change) {
    const ts = this.toolState.text;
    if (change.ff) ts.ff = change.ff;
    if (change.size) ts.size = change.size;
    if (change.color) this.toolState.pen.color = change.color;
    for (const k of ['b', 'i', 'u']) if (change[k] !== undefined) ts[k] = change[k];
    if (change.al) ts.al = change.al;

    const te = this.textEdit;
    const el = te && this.viewer.viewById(te.pageId)?.el.querySelector(`.textbox[data-id="${te.id}"]`);
    if (el && change.list !== undefined) {
      this.setListInBox(te.pageId, te.id, el, change.list);
      el.focus();
    } else if (el) {
      const range = this.textRangeIn(el);
      const inline = range && (change.ff || change.size || change.color || change.b !== undefined || change.i !== undefined || change.u !== undefined);
      if (inline) this.styleRange(el, change);
      else this.styleWholeBox(te.pageId, [te.id], change, el);
      this.syncTextFromDom(te.pageId, te.id, el);
      el.focus();
    } else if (this.tools.sel && this.tools.sel.textIds.size) {
      const sel = this.tools.sel;
      this.styleWholeBox(sel.pageId, [...sel.textIds], change, null, true);
    }
    this.renderOptions();
    if (this.textBar) this.textBar.update(); // the bar shows the new size / font … whoever asked for it
    this.app.saveToolState();
  },

  // A list ('bullet' | 'number', false: none) in the box being edited: on the paragraphs the
  // selected words touch, else on all. The selection stays (it still covers the same words).
  setListInBox(pageId, id, el, list) {
    const kind = list === true ? 'bullet' : list;
    this.relistBox(pageId, id, el, (v) => setList(v.html, kind || 'bullet', !!kind, v.range, { marks: v.marks }));
  },

  // A change of the lists in the box being edited, made from its markup: transform(view)
  // -> new html (view: see listView; `caret`: a caret stands for its paragraph). One undo
  // step of the box. False when nothing changed.
  relistBox(pageId, id, el, transform, caret = false) {
    const view = listView(el, caret);
    const next = transform(view);
    if (next === view.html) return false;
    const box = this.pageData(pageId).texts.find((q) => q.id === id);
    const run = (fn) => { const h = boxHistoryOf(el); if (h) h.run(fn); else fn(); };
    run(() => applyMarkup(el, next, view.marked, box));
    this.syncTextFromDom(pageId, id, el);
    return true;
  },

  // What list keys (text-list.js) ask of the box being edited.
  listApi(pageId, id, el) {
    const box = () => this.pageData(pageId).texts.find((q) => q.id === id);
    return {
      tab: (delta) => {
        const view = listView(el, true);
        const r = view.range || { first: 0, last: Infinity };
        const items = paragraphsOf(view.html, { marks: view.marks }).some((p, i) => i >= r.first && i <= r.last && listItem(p.text, p.li));
        if (!items) return false; // the browser's own Tab
        this.relistBox(pageId, id, el, (v) => shiftLevels(v.html, delta, v.range, { marks: v.marks }), true);
        return true;
      },
      relist: (mode) => {
        this.relistBox(pageId, id, el, (v) => (mode === 'up' ? shiftLevels(v.html, -1, v.range, { marks: v.marks }) : setList(v.html, 'bullet', false, v.range, { marks: v.marks })), true);
        return true;
      },
      split: (edit, typed) => {
        const recount = () => {
          const v = listView(el);
          const next = renumber(v.html, { marks: v.marks });
          if (next !== v.html) applyMarkup(el, next, v.marked, box());
        };
        const steps = (native) => {
          if (typed) {
            const v = listView(el, true);
            applyMarkup(el, setList(v.html, 'number', true, v.range, { marks: v.marks }), v.marked, box());
          }
          native(edit);
          recount();
        };
        const h = boxHistoryOf(el);
        if (h) h.run(steps); else steps((cb) => cb());
        layoutLists(el);
        this.syncTextFromDom(pageId, id, el);
      },
    };
  },

  // The current non-empty text selection inside `el`, or null.
  textRangeIn(el) {
    const s = window.getSelection();
    if (!s.rangeCount || s.isCollapsed) return null;
    const r = s.getRangeAt(0);
    return el.contains(r.commonAncestorContainer) ? r : null;
  },

  // Style only the selected characters.
  styleRange(el, change) {
    const offsets = rangeOffsets(el, this.textRangeIn(el));
    document.execCommand('styleWithCSS', false, false);
    for (const k of ['b', 'i', 'u']) {
      if (change[k] === undefined) continue;
      const cmd = { b: 'bold', i: 'italic', u: 'underline' }[k];
      if (document.queryCommandState(cmd) !== change[k]) document.execCommand(cmd);
    }
    const props = {};
    if (change.size) props.fs = change.size;
    if (change.ff) props.ff = change.ff;
    if (change.color) props.c = change.color;
    if (!Object.keys(props).length) return;
    // Mark the exact selection with a <font face> the browser splits for us,
    // then turn every marker into our <span data-…>.
    const MARK = 'sn-mark-' + Math.random().toString(36).slice(2, 8);
    document.execCommand('fontName', false, MARK);
    const marked = [...el.querySelectorAll(`font[face="${MARK}"]`)];
    for (const f of marked) {
      // Inner spans must not override the new value.
      for (const inner of f.querySelectorAll('span')) for (const k of Object.keys(props)) delete inner.dataset[k];
      const span = document.createElement('span');
      const ds = { ...props };
      // Keep the other properties of an enclosing span.
      const outer = f.parentElement && f.parentElement.closest('span[data-fs], span[data-ff], span[data-c]');
      if (outer && el.contains(outer)) for (const k of ['fs', 'ff', 'c']) if (!(k in ds) && outer.dataset[k]) ds[k] = outer.dataset[k];
      Object.assign(span.dataset, ds);
      span.append(...f.childNodes);
      f.replaceWith(span);
    }
    flattenSpans(el);
    // Re-render the markup cleanly, then select exactly the same characters
    // again (by position – other words with the same style stay unselected).
    el.innerHTML = sanitizeHtml(el.innerHTML);
    if (offsets) {
      const r = rangeAt(el, offsets[0], offsets[1]);
      const sel = window.getSelection();
      sel.removeAllRanges();
      if (r) sel.addRange(r);
    }
  },

  // Style whole text boxes; per-word values of the same property are removed
  // so the new value really applies to everything.
  styleWholeBox(pageId, ids, change, el, undoable = false) {
    const before = this.pageData(pageId);
    const idSet = new Set(ids);
    const strip = (html, keys) => {
      if (!html || !keys.length) return html;
      const tmp = document.createElement('div');
      tmp.innerHTML = safeHtml(html);
      for (const sp of tmp.querySelectorAll('span')) for (const k of keys) delete sp.dataset[k];
      return sanitizeHtml(tmp.innerHTML);
    };
    const keys = [change.size && 'fs', change.ff && 'ff', change.color && 'c'].filter(Boolean);
    const texts = before.texts.map((t) => {
      if (!idSet.has(t.id)) return t;
      const n = { ...t };
      if (change.ff) n.ff = change.ff;
      if (change.size) { if (t.fs > 0) scaleLookBy(n, change.size / t.fs); n.fs = change.size; }
      if (change.color) { n.c = change.color; delete n.cg; } // (a new colour replaces the photo's light)
      for (const k of ['b', 'i', 'u']) {
        if (change[k] === undefined) continue;
        n[k] = change[k];
        if (n.html) n.html = n.html.replace(new RegExp(`</?${k}>`, 'gi'), '');
      }
      if (change.al) n.al = change.al;
      if (change.fx !== undefined) {
        const v = change.fx ? docLook(before, n) : 0;
        if (v > 0) n.fx = v; else delete n.fx;
      }
      if (change.box !== undefined) {
        delete n.bx; delete n.bg; delete n.bc; delete n.br;
        if (change.box) {
          if (change.box.bg) n.bg = change.box.bg;
          if (change.box.bc) n.bc = change.box.bc;
          n.br = change.box.br || 0;
        }
      }
      if (change.list !== undefined) {
        // one marker per paragraph, not per line break
        const kind = change.list === true ? 'bullet' : change.list;
        n.html = setList(n.html || plainToHtml(n.text || ''), kind || 'bullet', !!kind);
        n.text = richToPlain(n.html);
      }
      if (n.html) {
        n.html = strip(n.html, keys);
        if (!hasFormatting(n.html)) { n.text = richToPlain(n.html); delete n.html; }
      }
      return n;
    });
    const after = { ...before, texts };
    if (undoable) {
      const s = this.tools.sel;
      const keep = s ? { index: s.index, pageId: s.pageId, strokeIds: s.strokeIds, textIds: s.textIds, itemIds: s.itemIds } : null;
      this.tools.clearSelection(true);
      this.commit(pageId, before, after);
      if (keep) this.tools.select(keep.index, keep.pageId, keep.strokeIds, keep.textIds, keep.itemIds);
    } else {
      // While editing: one undo step is recorded when editing finishes.
      this.doc.pages[pageId] = after;
      this.markDirty(pageId);
      if (el) {
        const t = texts.find((x) => x.id === ids[0]);
        Object.assign(el.style, {
          fontFamily: fontCss(t.ff), fontSize: t.fs + 'px', color: t.c, textAlign: t.al || 'left',
          fontWeight: t.b ? '700' : '400', fontStyle: t.i ? 'italic' : 'normal', textDecoration: t.u ? 'underline' : 'none',
        });
        const wrap = el.closest('.textbox-wrap');
        const view = this.viewer.viewById(pageId);
        if (wrap) this.applyBoxLook(el, wrap, t, view && view.page);
        setBoxHtml(el, t);
      }
    }
  },

  // ---------- pictures & tables ----------
  assetUrl(src) { return libUrl(this.rel, src, { rawFile: true }); },

  // Is (x, y) (page units) on a visible part of the picture? Transparent
  // pixels let clicks through to the ink / pictures behind it.
  imageHit(it, x, y, tol = 0) {
    const a = this.alphaMap(it.src);
    if (!a) return true; // not loaded yet: the whole rectangle counts
    let px = x - (it.x + it.w / 2), py = y - (it.y + it.h / 2);
    if (it.r) {
      const t = (-it.r * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
      [px, py] = [px * c - py * s, px * s + py * c];
    }
    const u = px / it.w + 0.5, v = py / it.h + 0.5;
    const r = Math.max(1, Math.round((tol / it.w) * a.w));
    const cx = Math.round(u * (a.w - 1)), cy = Math.round(v * (a.h - 1));
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const qx = cx + dx, qy = cy + dy;
        if (qx < 0 || qy < 0 || qx >= a.w || qy >= a.h) continue;
        if (a.data[qy * a.w + qx] > 24) return true;
      }
    }
    return false;
  },

  alphaMap(src) {
    this.alphaMaps ||= new Map();
    if (this.alphaMaps.has(src)) return this.alphaMaps.get(src);
    const img = this.loadedImage(src); // null until loaded
    if (!img) return null;
    const k = Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k)), hh = Math.max(1, Math.round(img.naturalHeight * k));
    const c = document.createElement('canvas'); c.width = w; c.height = hh;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, w, hh);
    let rgba;
    try { rgba = g.getImageData(0, 0, w, hh).data; } catch { this.alphaMaps.set(src, null); return null; }
    const data = new Uint8Array(w * hh);
    for (let i = 0; i < data.length; i++) data[i] = rgba[i * 4 + 3];
    const map = { w, h: hh, data };
    this.alphaMaps.set(src, map);
    return map;
  },

  // "Remove background": the picture is replaced by a new transparent PNG
  // (the original file stays, so undo brings it back).
  async removePictureBackground(pageId, id) {
    if (!this.app.hasCap('bgRemove')) return;
    if (!this.app.needPro('bgRemove')) return;
    const it = this.pageData(pageId).items.find((q) => q.id === id);
    if (!it || this.bgBusy) return;
    this.bgBusy = true;
    const isWeb = this.app.info?.platform === 'web' || this.app.info?.platform === 'android';
    const note = toast(
      isWeb ? 'Removing the background… (can take up to a minute)' : 'Removing the background… (a few seconds)',
      { timeout: isWeb ? 0 : 60000 },
    );
    try {
      this.loadedImage(it.src);
      const img = this.images.get(it.src);
      if (!img.complete) await new Promise((r) => { img.addEventListener('load', r, { once: true }); img.addEventListener('error', r, { once: true }); });
      if (!img.naturalWidth) throw new Error('picture could not be loaded');
      // Always hand over PNG (pictures can be WebP/GIF/BMP).
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      const png = new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/png'))).arrayBuffer());
      const out = await window.api.removeBackground(png);
      const src = await window.api.writeAsset(this.rel, out, 'png');
      const before = this.pageData(pageId);
      const after = { ...before, items: before.items.map((q) => (q.id === id ? { ...q, src } : q)) };
      const sel = this.tools.sel;
      const keep = sel && sel.pageId === pageId ? { index: sel.index, ids: sel.itemIds } : null;
      this.tools.clearSelection(true);
      this.commit(pageId, before, after);
      if (keep) this.tools.select(keep.index, pageId, new Set(), new Set(), keep.ids);
      toast('Background removed – Ctrl+Z brings it back', { timeout: 2500 });
    } catch (err) {
      toast('Could not remove the background: ' + (err && err.message || err), { error: true, timeout: 8000 });
    } finally {
      this.bgBusy = false;
      if (note && note.remove) note.remove();
    }
  },

  loadedImage(src) {
    let img = this.images.get(src);
    if (!img) {
      img = new Image();
      img.crossOrigin = 'anonymous'; // pixels readable (transparency hit test, background removal)
      img.src = this.assetUrl(src);
      img.onload = () => {
        for (const [pid, d] of Object.entries(this.doc.pages)) if (d.items && d.items.some((it) => it.src === src)) this.sidebar.invalidate(pid);
      };
      this.images.set(src, img);
    }
    return img.complete && img.naturalWidth ? img : null;
  },

  itemElement(it, dark = false) {
    if (it.type === 'img') {
      // Rotation and transparency are on the <img>, so moving/scaling the
      // selection (a transform on the outer box) combines with them.
      return h('div', { class: 'item img-item', dataset: { id: it.id }, style: { left: it.x + 'px', top: it.y + 'px', width: it.w + 'px', height: it.h + 'px' } },
        h('img', { src: this.assetUrl(it.src), draggable: 'false', alt: '', style: { transform: it.r ? `rotate(${it.r}deg)` : '', opacity: it.o != null && it.o < 1 ? String(it.o) : '' } }));
    }
    if (it.type === 'table') return this.tableElement(it, dark);
    return null; // unknown types (from newer versions) are kept in the data, not shown
  },

  // on dark paper the table is dark too (black text turns light; own colours stay)
  tableElement(it, dark = false) {
    const rows = it.cells || [];
    const ink = tableInk(it.c, dark);
    const table = h('table', { class: dark ? 'dark' : '', style: { fontFamily: fontCss(it.ff), fontSize: (it.fs || 12) + 'px', color: ink, width: it.cw.reduce((a, b) => a + b, 0) + 'px' } },
      h('colgroup', {}, ...it.cw.map((w) => h('col', { style: { width: w + 'px' } }))),
      ...rows.map((row, r) => h('tr', {}, ...it.cw.map((_, c) => {
        const cell = row[c] || {};
        const td = h('td', {
          dataset: { r, c },
          style: {
            background: cell.bg || (it.hdr && r === 0 ? (dark ? '#343842' : '#eef2f7') : ''),
            fontWeight: cell.b || (it.hdr && r === 0) ? '700' : '', fontStyle: cell.i ? 'italic' : '', textDecoration: cell.u ? 'underline' : '',
            color: cell.c && !(dark && isDark(cell.c)) ? cell.c : '',
          },
        });
        if (cell.h) { td.innerHTML = safeHtml(cell.h); if (cell.h.includes('data-x')) extensions.renderInline(td); } else td.textContent = cell.t || '';
        return td;
      }))));
    return h('div', { class: 'item table-item', dataset: { id: it.id }, style: { left: it.x + 'px', top: it.y + 'px' } }, table);
  },

  // Row heights depend on the text – measure them and store (needed for
  // selection boxes and the PDF export). Silent: not an undo step.
  // The real height of text boxes (wrapped lines), so selection frames and
  // handles cover the whole text – also for pasted text never edited by hand.
  measureTexts(view) {
    requestAnimationFrame(() => {
      const pageId = view.page.id;
      const d = this.pageData(pageId);
      if (!d.texts.length || (this.textEdit && this.textEdit.pageId === pageId)) return;
      const changed = new Set();
      const texts = d.texts.map((t) => {
        const el = view.el.querySelector(`.textbox[data-id="${t.id}"]`);
        if (!el || !el.offsetHeight || t.h > 0) return t;
        const lines = Math.max(1, Math.round(el.offsetHeight / (t.fs * (t.lh || LINE_H))));
        if (lines === (t.lines || 1)) return t;
        changed.add(t.id);
        return { ...t, lines };
      });
      if (changed.size) {
        // only a measurement: stored with the next real change, the page
        // isn't marked as changed just by looking at it
        this.doc.pages[pageId] = { ...d, texts };
        const sel = this.tools.sel;
        // a selected box turned out taller (a long pasted text wraps): the frame takes its real size
        if (sel && sel.pageId === pageId && [...changed].some((id) => sel.textIds.has(id)) && !this.tools.cur) this.tools.select(sel.index, pageId, sel.strokeIds, sel.textIds, sel.itemIds);
        else if (sel && sel.pageId === pageId) this.tools.refreshSelectionEls();
      }
    });
  },

  measureTables(view) {
    requestAnimationFrame(() => {
      const pageId = view.page.id;
      const d = this.pageData(pageId);
      let changed = false;
      const items = d.items.map((it) => {
        if (it.type !== 'table') return it;
        const el = view.el.querySelector(`.item[data-id="${it.id}"] table`);
        if (!el) return it;
        const rh = [...el.rows].map((tr) => round2(tr.offsetHeight));
        if (!it.rh || rh.length !== it.rh.length || rh.some((x, i) => Math.abs(x - it.rh[i]) > 0.6)) {
          changed = true;
          return { ...it, rh };
        }
        return it;
      });
      if (changed) {
        this.doc.pages[pageId] = { ...d, items };
        this.markDirty(pageId);
      }
    });
  },

  editCell(pageId, itemId, r, c) {
    if (this.readOnly) { this.notifyReadOnly(); return; }
    this.finishEditing();
    const v = this.viewer.viewById(pageId);
    const td = v && v.el.querySelector(`.item[data-id="${itemId}"] td[data-r="${r}"][data-c="${c}"]`);
    if (!td) return;
    this.cellEdit = { pageId, itemId, r, c, td, before: this.pageData(pageId) };
    td.setAttribute('contenteditable', 'true');
    td.classList.add('editing');
    td.focus();
    const range = document.createRange();
    range.selectNodeContents(td);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(range);
    const onKey = (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); td.blur(); }
      if (e.key === 'Tab') {
        e.preventDefault();
        const it = this.pageData(pageId).items.find((x) => x.id === itemId);
        const cols = it.cw.length, rows = it.cells.length;
        let nr = r, nc = c + (e.shiftKey ? -1 : 1);
        if (nc >= cols) { nc = 0; nr++; }
        if (nc < 0) { nc = cols - 1; nr--; }
        this.finishCellEdit();
        if (nr >= rows) { this.tableOp(pageId, itemId, 'addRow'); }
        if (nr >= 0) requestAnimationFrame(() => this.editCell(pageId, itemId, nr, nc));
      }
    };
    const onPaste = (e) => {
      e.preventDefault();
      e.stopPropagation();
      document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
    };
    td.addEventListener('keydown', onKey);
    td.addEventListener('paste', onPaste);
    td.addEventListener('blur', () => { td.removeEventListener('keydown', onKey); td.removeEventListener('paste', onPaste); this.finishCellEdit(); }, { once: true });
  },

  finishCellEdit() {
    const ce = this.cellEdit;
    if (!ce) return;
    this.cellEdit = null;
    ce.td.removeAttribute('contenteditable');
    ce.td.classList.remove('editing');
    const { html, rich, text } = editedContent(ce.td);
    const before = ce.before;
    const it = before.items.find((x) => x.id === ce.itemId);
    if (!it) return;
    const old = (it.cells[ce.r] || [])[ce.c] || {};
    if ((old.t || '') === text && (old.h || '') === (rich ? html : '')) return;
    const cells = it.cells.map((row, r) => (r !== ce.r ? row : it.cw.map((_, c) => {
      const cell = row[c] || {};
      if (c !== ce.c) return cell;
      const n = { ...cell, t: text };
      if (rich) n.h = html; else delete n.h;
      return n;
    })));
    const after = { ...before, items: before.items.map((x) => (x.id === ce.itemId ? { ...x, cells, rh: undefined } : x)) };
    this.commit(ce.pageId, before, after);
  },

  tableOp(pageId, itemId, op) {
    const before = this.pageData(pageId);
    const it = before.items.find((x) => x.id === itemId);
    if (!it) return;
    const n = { ...it, cells: it.cells.map((r) => r.slice()), cw: it.cw.slice(), rh: undefined };
    const avg = n.cw.reduce((a, b) => a + b, 0) / n.cw.length;
    if (op === 'addRow') n.cells.push(n.cw.map(() => ({ t: '' })));
    if (op === 'addCol') { n.cw.push(round2(avg)); n.cells = n.cells.map((r) => r.concat([{ t: '' }])); }
    if (op === 'delRow' && n.cells.length > 1) n.cells.pop();
    if (op === 'delCol' && n.cw.length > 1) { n.cw.pop(); n.cells = n.cells.map((r) => r.slice(0, n.cw.length)); }
    if (op === 'header') n.hdr = !n.hdr;
    const sel = this.tools.sel;
    const keep = sel && sel.itemIds.has(itemId) ? { index: sel.index } : null;
    this.tools.clearSelection(true);
    this.commit(pageId, before, { ...before, items: before.items.map((x) => (x.id === itemId ? n : x)) });
    if (keep) requestAnimationFrame(() => requestAnimationFrame(() => this.tools.select(keep.index, pageId, new Set(), new Set(), new Set([itemId]))));
  },

  makeTable(rows, point) {
    const cols = Math.max(...rows.map((r) => r.length));
    const fs = 12;
    // Column widths from content length, within sensible bounds.
    const cw = Array.from({ length: cols }, (_, c) => {
      const longest = Math.max(4, ...rows.map((r) => ((r[c] && r[c].t) || '').split('\n').reduce((m, l) => Math.max(m, l.length), 0)));
      return round2(Math.min(220, Math.max(56, longest * fs * 0.55 + 10)));
    });
    const cells = rows.map((r) => Array.from({ length: cols }, (_, c) => r[c] || { t: '' }));
    const total = cw.reduce((a, b) => a + b, 0);
    return {
      id: uid(), type: 'table', x: round2(point.x - total / 2), y: round2(point.y - 20), cw, cells, fs, ff: this.toolState.text.ff || DEFAULT_FONT,
      c: '#1c1c1e', hdr: rows.length > 1 && rows[0].every((c) => c.b),
    };
  },

  clampToPage(index, it) {
    const p = this.pages[index];
    if (p.kind === 'board') return it;
    const b = itemBBox(it);
    const w = b[2] - b[0], hh = b[3] - b[1];
    const ox = p.ox || 0, oy = p.oy || 0;
    it.x = round2(Math.max(ox + 8, Math.min(it.x, ox + p.w - w - 8)));
    it.y = round2(Math.max(oy + 8, Math.min(it.y, oy + p.h - hh - 8)));
    return it;
  },

  async insertImageBytes(bytes, mime, point) {
    const img = await prepareImage(bytes, mime);
    const src = await window.api.writeAsset(this.rel, img.bytes, img.ext);
    const page = this.pages[point.index];
    const vis = this.viewer.visibleWorldRect(point.index) || [0, 0, page.w, page.h];
    // Natural size in points (96 dpi screenshots → 0.75), fitted to the view and the page.
    let w = img.w * 0.75, hh = img.h * 0.75;
    const maxW = Math.min((vis[2] - vis[0]) * 0.7, page.kind === 'board' ? Infinity : page.w - 40);
    const maxH = (vis[3] - vis[1]) * 0.7;
    const k = Math.min(1, maxW / w, maxH / hh);
    w *= k; hh *= k;
    return this.clampToPage(point.index, { id: uid(), type: 'img', x: round2(point.x - w / 2), y: round2(point.y - hh / 2), w: round2(w), h: round2(hh), src });
  },

  async insertPictureDialog() {
    const files = await window.api.pickImages();
    if (!files.length) return;
    await this.placeImages(files.map((f) => ({ bytes: f.bytes, mime: mimeFromName(f.name) })), this.tools.pastePoint());
  },

  async placeImages(list, point) {
    const items = [];
    let p = { ...point };
    for (const f of list) {
      try {
        const it = await this.insertImageBytes(f.bytes, f.mime, p);
        items.push(it);
        p = { ...p, x: p.x + 20, y: p.y + 20 };
      } catch (err) {
        toast('Could not insert picture: ' + err.message, { error: true });
      }
    }
    if (items.length) this.tools.placeObjects(point.index, { items });
  },

  async insertTableDialog() {
    const v = await promptDialog('Insert table', '3 x 3', { label: 'Rows x columns', okLabel: 'Insert' });
    if (!v) return;
    const m = /^\s*(\d+)\s*[x×*,; ]\s*(\d+)\s*$/i.exec(v);
    if (!m) { toast('Write it like "3 x 4"', { error: true }); return; }
    const rows = Math.min(100, Math.max(1, +m[1])), cols = Math.min(20, Math.max(1, +m[2]));
    const point = this.tools.pastePoint();
    const t = this.makeTable(Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ t: '' }))), point);
    t.cw = t.cw.map(() => 90);
    t.x = round2(point.x - 45 * cols);
    this.tools.placeObjects(point.index, { items: [this.clampToPage(point.index, t)] });
  },

  // ---------- clipboard ----------
  onInternalCopy(clip) {
    this.app.clip = { ...clip, rel: this.rel };
  },

  // The system clipboard gets what other programs can use (clipPlan): a lone
  // picture as itself, anything else as a picture of how it looks, plus its
  // text. Our own paste recognises the clip by an HTML comment with its stamp.
  async writeClipboardMarker() {
    const c = this.app.clip;
    if (!c) return;
    const plan = clipPlan({ items: [...(c.strokes || []).map(() => ({ type: 'stroke' })), ...(c.texts || []).map((t) => ({ type: 'text', x: t.x, y: t.y, text: richToPlain(t.html || '') || t.text })), ...(c.items || [])], bbox: c.bbox && { w: c.bbox[2] - c.bbox[0], h: c.bbox[3] - c.bbox[1] }, zoom: this.viewer.zoom });
    const tag = `<!--${MARKER.slice(1)}${c.stamp}-->`;
    const out = { text: plan.text, html: tag };
    try {
      if (plan.png && plan.png.mode === 'original') {
        out.png = new Uint8Array(await (await fetch(this.assetUrl(c.items[0].src))).arrayBuffer());
      } else if (plan.png && c.strokes?.length && !c.items?.length && !c.texts?.length &&
                 ['web', 'android'].includes(this.app.info.platform)) {
        // The browser cannot capture the Electron window. Render the selected
        // strokes directly, including any parts outside the visible viewport.
        const { width, height, scale } = plan.png;
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        drawStrokes(canvas.getContext('2d'), c.strokes, scale, { ox: -c.bbox[0] * scale, oy: -c.bbox[1] * scale });
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (blob) out.png = new Uint8Array(await blob.arrayBuffer());
      } else if (plan.png) {
        // shortcut: a screenshot of the selection as shown (screen resolution, only its visible part); render off screen if sharper copies are wanted
        const index = this.pages.findIndex((p) => p.id === c.pageId);
        const pr = index >= 0 && this.viewer.pageClientRect(index), sr = this.viewer.scroller.getBoundingClientRect(), z = this.viewer.zoom, pad = 4;
        if (pr) {
          const x0 = Math.max(sr.left, pr.left + c.bbox[0] * z - pad), y0 = Math.max(sr.top, pr.top + c.bbox[1] * z - pad);
          const x1 = Math.min(sr.right, pr.left + c.bbox[2] * z + pad), y1 = Math.min(sr.bottom, pr.top + c.bbox[3] * z + pad);
          if (x1 > x0 && y1 > y0) out.rect = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
        }
        // (the selection frame was just removed: let the page draw without it)
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      }
    } catch { /* text only */ }
    await window.api.copyToClipboard(out).catch(() => navigator.clipboard.writeText(plan.text).catch(() => {}));
  },

  async onPaste(e) {
    if (this.readOnly) { e.preventDefault(); this.notifyReadOnly(); return; }
    const dt = e.clipboardData;
    if (!dt) return;
    e.preventDefault();
    const text = dt.getData('text/plain') || '';
    const html = dt.getData('text/html') || '';
    const files = [...dt.files];
    await this.pasteData({ text, html, files });
  },

  // "Paste" from the Insert menu (no paste event): use the async clipboard API.
  async pasteFromSystem() {
    if (this.readOnly) { this.notifyReadOnly(); return; }
    try {
      const items = await navigator.clipboard.read();
      let text = '', html = '';
      const files = [];
      for (const item of items) {
        for (const type of item.types) {
          const blob = await item.getType(type);
          if (type === 'text/plain') text = await blob.text();
          else if (type === 'text/html') html = await blob.text();
          else if (type.startsWith('image/')) files.push(new File([blob], 'pasted', { type }));
        }
      }
      await this.pasteData({ text, html, files });
    } catch (err) {
      toast('Nothing to paste: ' + err.message, { error: true });
    }
  },

  async pasteData({ text, html, files }) {
    const point = this.tools.pastePoint();
    // 1. Our own objects (copied in StudyNotes).
    // (older versions put the marker into the plain text)
    const mark = MARKER.slice(1) + (this.app.clip && this.app.clip.stamp);
    if (this.app.clip && (html.includes(`<!--${mark}-->`) || text.endsWith(MARKER + this.app.clip.stamp))) {
      await this.pasteInternalClip(this.app.clip);
      return;
    }
    // 2. Tables (Excel, Word, web pages).
    const rows = (html && /<table/i.test(html) && tableFromHtml(html)) || null;
    if (rows) return this.tools.placeObjects(point.index, { items: [this.clampToPage(point.index, this.makeTable(rows, point))] });
    // 3. Pictures (screenshots, copied images); SVG (also as code, e.g. from ChatGPT) becomes a sharp PNG
    const images = files.filter((f) => f.type.startsWith('image/'));
    if (images.length) {
      return this.placeImages(await Promise.all(images.map(async (f) => (f.type === 'image/svg+xml' ? svgToPng(await f.text()) : { bytes: new Uint8Array(await f.arrayBuffer()), mime: f.type }))), point);
    }
    const svg = svgSource(text);
    if (svg) {
      try { return this.placeImages([await svgToPng(svg)], point); } catch (err) { console.warn('svg paste', err); }
    }
    // 4. Files copied in Explorer (pictures / PDFs). Chromium puts them into
    // the paste event's file list; the main-process lookup is the fallback.
    const pdfFile = files.find((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
    if (pdfFile) {
      const p = window.api.pathForFile(pdfFile);
      if (p) return this.insertPdfFile(p);
    }
    if (!text) {
      const copied = await window.api.clipboardFiles().catch(() => []);
      const imgs = copied.filter((f) => f.kind === 'image');
      if (imgs.length) return this.placeImages(imgs.map((f) => ({ bytes: f.bytes, mime: mimeFromName(f.name) })), point);
      const pdf = copied.find((f) => f.kind === 'pdf');
      if (pdf) return this.insertPdfFile(pdf.path);
    }
    // 5. Tab-separated text (spreadsheet cells without HTML).
    const tsv = tableFromTsv(text);
    if (tsv) return this.tools.placeObjects(point.index, { items: [this.clampToPage(point.index, this.makeTable(tsv, point))] });
    // 6. Text → new text box (plain by default; formatting if enabled).
    const ext = extensions.pasteTransform({ html, text, target: 'page' });
    if (text.trim() || ext || (html && this.settings.pasteFormatting)) {
      const ts = this.toolState.text;
      const rich = ext ? sanitizeHtml(ext.html, false, { keepHeadings: false }) : this.settings.pasteFormatting && html ? sanitizeHtml(html, true) : '';
      const plain = rich && hasFormatting(rich) ? richToPlain(rich) : text.replace(/\r/g, '').trim();
      const page = this.pages[point.index];
      const w = Math.min(420, page.kind === 'board' ? 420 : page.w - 60);
      const t = {
        id: uid(), x: round2(point.x - w / 2), y: round2(point.y - ts.size), w: round2(w), fs: ts.size, c: this.toolState.pen.color,
        text: plain, ff: ts.ff || DEFAULT_FONT, b: !!ts.b, i: !!ts.i, u: !!ts.u, lines: plain.split('\n').length,
      };
      if (rich && hasFormatting(rich)) t.html = rich;
      if (page.kind !== 'board') {
        t.x = round2(Math.max((page.ox || 0) + 20, Math.min(t.x, (page.ox || 0) + page.w - w - 20)));
        t.y = round2(Math.max((page.oy || 0) + 20, t.y));
      }
      this.tools.placeObjects(point.index, { texts: [t] });
      return;
    }
    toast('The clipboard is empty or contains nothing StudyNotes can paste');
  },

  async pasteInternalClip(clip) {
    // Pictures copied from another notebook: copy their files over.
    if (clip.rel !== this.rel) {
      for (const it of clip.items || []) {
        if (it.type !== 'img') continue;
        const res = await fetch(libUrl(clip.rel, it.src, { rawFile: true }));
        const bytes = new Uint8Array(await res.arrayBuffer());
        await window.api.writeAsset(this.rel, bytes, it.src.split('.').pop());
      }
    }
    const index = this.tools.sel ? this.tools.sel.index : this.viewer.currentIndex;
    const samePage = clip.pageId === this.pages[index].id;
    // Same page: offset a little. Other page/notebook: same position, or under the pointer on boards.
    this.tools.pasteClip(clip, index, samePage ? 14 : 0);
  },

  // ---------- drag & drop onto the editor ----------
  installDrop() {
    const host = this.viewerHost;
    const over = (e) => {
      if (![...e.dataTransfer.types].includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
      host.classList.add('drop-target');
    };
    const leave = (e) => { if (!host.contains(e.relatedTarget)) host.classList.remove('drop-target'); };
    const drop = async (e) => {
      host.classList.remove('drop-target');
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      e.stopPropagation();
      if (this.readOnly) { this.notifyReadOnly(); return; }
      const hit = this.viewer.hit(e.clientX, e.clientY);
      const point = hit ? { index: hit.index, x: hit.x, y: hit.y } : this.tools.pastePoint();
      const files = [...e.dataTransfer.files];
      const imgs = files.filter((f) => f.type.startsWith('image/'));
      if (imgs.length) await this.placeImages(await Promise.all(imgs.map(async (f) => ({ bytes: new Uint8Array(await f.arrayBuffer()), mime: f.type }))), point);
      const pdf = files.find((f) => /\.pdf$/i.test(f.name));
      if (pdf) await this.insertPdfFile(window.api.pathForFile(pdf), hit ? hit.index : undefined);
    };
    host.addEventListener('dragover', over);
    host.addEventListener('dragleave', leave);
    host.addEventListener('drop', drop);
    this._dropCleanup = () => { host.removeEventListener('dragover', over); host.removeEventListener('dragleave', leave); host.removeEventListener('drop', drop); };
  },

  // ---------- insert pages from a PDF ----------
  async insertPdfDialog(afterIndex) {
    try {
      const src = await window.api.addSourceDialog(this.rel);
      if (src) await this.insertFromSource(src, afterIndex);
    } catch (err) { toast('Could not insert the PDF: ' + err.message, { error: true }); }
  },

  async insertPdfFile(path, afterIndex) {
    try {
      const src = await window.api.addSourceFile(this.rel, path);
      await this.insertFromSource(src, afterIndex);
    } catch (err) { toast('Could not insert the PDF: ' + err.message, { error: true }); }
  },

  async insertFromSource(src, afterIndex = this.viewer.currentIndex) {
    const pdf = await PdfDoc.open(this.rel, src.file);
    const n = pdf.numPages;
    const choice = await new Promise((resolve) => {
      const range = h('input', { class: 'input', type: 'text', value: `1-${n}` });
      const pos = h('select', { class: 'input' },
        h('option', { value: 'after' }, `After the current page (${afterIndex + 1})`),
        h('option', { value: 'start' }, 'At the beginning'),
        h('option', { value: 'end' }, 'At the end'));
      const all = h('input', { type: 'radio', name: 'pdfrange', checked: true });
      const some = h('input', { type: 'radio', name: 'pdfrange' });
      range.addEventListener('focus', () => { some.checked = true; });
      modal({
        title: `Insert “${src.name}”`,
        width: 460,
        body: h('div', { class: 'form' },
          h('p', { class: 'modal-text' }, `${n} page${n === 1 ? '' : 's'} in this PDF.`),
          h('label', { class: 'check' }, all, h('span', {}, 'All pages')),
          h('label', { class: 'check' }, some, h('span', {}, 'Only pages', h('small', {}, 'e.g. 1-3, 7, 10-12'))),
          range,
          this.isBoard ? h('small', { class: 'hint' }, 'On a board the pages are placed as pictures next to each other.')
            : h('label', { class: 'field' }, h('span', {}, 'Where'), pos)),
        actions: [
          { label: 'Cancel', result: null },
          { label: 'Insert', primary: true, value: () => {
            const nums = all.checked ? Array.from({ length: n }, (_, i) => i + 1) : parseRange(range.value, n);
            if (!nums || !nums.length) { toast('Invalid page range', { error: true }); return false; }
            return { nums, where: pos.value };
          } },
        ],
        onClose: resolve,
      });
    });
    if (!choice) { pdf.destroy(); return; }
    const t = toast(`Inserting ${choice.nums.length} page${choice.nums.length === 1 ? '' : 's'}…`, { timeout: 120000 });
    try {
      if (this.isBoard) await this.placePdfOnBoard(pdf, choice.nums);
      else await this.insertPdfPages(src, pdf, choice.nums, choice.where, afterIndex);
    } finally {
      t.remove();
    }
  },

  async insertPdfPages(src, pdf, nums, where, afterIndex) {
    const sizes = [];
    for (const n of nums) {
      const vp = await pdf.viewport(n, 1);
      sizes.push({ w: round2(vp.width), h: round2(vp.height) });
    }
    this.doc.pdfs.set(src.id, pdf);
    const newPages = nums.map((n, i) => ({ id: uid(), kind: 'pdf', src: src.id, pdfPage: n, w: sizes[i].w, h: sizes[i].h }));
    const before = this.pages;
    const after = before.slice();
    const at = where === 'start' ? 0 : where === 'end' ? after.length : afterIndex + 1;
    after.splice(at, 0, ...newPages);
    const sourcesBefore = { ...(this.doc.nb.sources || {}) };
    const sourcesAfter = { ...sourcesBefore, [src.id]: { file: src.file, name: src.name } };
    this.pushPagesUndo(before, after, at, { before: sourcesBefore, after: sourcesAfter });
    this.viewer.scrollToPage(at, null, true);
    this.startIndexing(src.id);
    toast(`Inserted ${nums.length} page${nums.length === 1 ? '' : 's'}`);
  },

  async placePdfOnBoard(pdf, nums) {
    const point = this.tools.pastePoint();
    const items = [];
    let x = point.x, y = point.y;
    for (const n of nums) {
      const vp = await pdf.viewport(n, 1);
      const canvas = await pdf.render(n, 2, 0).promise;
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
      canvas.width = canvas.height = 0;
      const src = await window.api.writeAsset(this.rel, new Uint8Array(await blob.arrayBuffer()), 'png');
      items.push({ id: uid(), type: 'img', x: round2(x), y: round2(y), w: round2(vp.width), h: round2(vp.height), src });
      x += vp.width + 24;
    }
    pdf.destroy();
    this.tools.placeObjects(point.index, { items });
  },
};

export { tableFromHtml, tableFromTsv };
