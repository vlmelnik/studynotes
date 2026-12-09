// Lists while typing, like a word processor (a list item is a paragraph that starts with
// its marker as text – "• ", "◦ ", "1. ", "a. " … – and has its level on its block,
// <div data-li="2">; see shared/bullets.js):
//   Enter in a list item starts the next one with the marker of its level (numbers are
//     counted again);
//   Enter at the very start of an item puts an empty item above it;
//   Enter in an item that holds only its marker moves it one level up; at level 1 the
//     marker goes away (the list ends);
//   Backspace right after the marker takes it away;
//   Tab / Shift+Tab move the items one level deeper / higher;
//   "1. text" typed in a plain paragraph and Enter: a numbered list.
// Paragraphs without a marker are left to the browser. Splitting a paragraph goes through
// execCommand (the browser's own undo); what changes levels and numbers is made from the
// markup by the editor (one undo step of its own, see box-history.js).
//
// A paragraph is what shared/bullets.js calls one: a <div> block (a line break inside it is
// a soft one, Shift+Enter), or a line at the top level of the box, between line breaks
// (<br> or "\n" – a box without formatting is one text node with "\n" between its lines);
// a raw "\n" ends a paragraph inside a block, too. So Enter splits a block with
// insertParagraph and a top-level line with insertLineBreak: the next line is never pulled
// into the new paragraph.
import { listItem, markerFor, LEVEL_INDENT } from '../shared/bullets.js';

// The caret as a point. One standing between the box's own children right after a <div>
// belongs at the end of that paragraph.
function caretPoint(range) {
  let node = range.startContainer, off = range.startOffset;
  while (node.nodeType === 1 && off > 0 && node.childNodes[off - 1].nodeName === 'DIV') {
    node = node.childNodes[off - 1];
    off = node.childNodes.length;
  }
  return [node, off];
}

const isBlock = (n) => n.nodeName === 'DIV';
const isAtomic = (n) => n.nodeType === 1 && n.dataset && n.dataset.x; // an inline formula …

// The paragraph around the caret point as a range, and its block (or null for a loose line).
function paragraphAt(el, [node, off]) {
  let block = null;
  for (let n = node; n && n !== el; n = n.parentNode) if (isBlock(n)) { block = n; break; }
  const root = block || el;
  const r = document.createRange();
  r.selectNodeContents(root);
  const caret = document.createRange();
  caret.setStart(node, off);
  caret.collapse(true);
  // the breaks, in order: the last one before the caret starts the paragraph, the first
  // one after it ends it (in a block only raw "\n"s break: its <br>s are soft)
  let done = false;
  const brk = (n0, a, n1, b) => { // a break from point (n0, a) to point (n1, b)
    if (caret.comparePoint(n1, b) <= 0) r.setStart(n1, b);
    else if (caret.comparePoint(n0, a) >= 0) { r.setEnd(n0, a); done = true; }
  };
  const walk = (parent) => {
    for (let i = 0; i < parent.childNodes.length && !done; i++) {
      const n = parent.childNodes[i];
      if ((n.nodeName === 'BR' && !block) || isBlock(n)) brk(parent, i, parent, i + 1);
      else if (n.nodeType === 3) {
        for (let k = n.nodeValue.indexOf('\n'); k >= 0 && !done; k = n.nodeValue.indexOf('\n', k + 1)) brk(n, k, n, k + 1);
      } else if (n.nodeType === 1 && !isAtomic(n)) walk(n);
    }
  };
  walk(root);
  return { range: r, block };
}

// The marker (`len` characters) at the start of a paragraph as a range, or null when its
// first text does not hold all of it.
function markerOf(paragraph, len) {
  const { startContainer: sc, startOffset: so } = paragraph;
  const root = paragraph.commonAncestorContainer;
  const tw = document.createTreeWalker(root.nodeType === 3 ? root.parentNode : root, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    if (!paragraph.intersectsNode(n)) continue;
    const from = n === sc ? so : 0;
    if (from >= n.nodeValue.length) continue;
    if (n.nodeValue.length - from < len) return null;
    const r = document.createRange();
    r.setStart(n, from);
    r.setEnd(n, from + len);
    return r;
  }
  return null;
}

function select(range) {
  const s = window.getSelection();
  s.removeAllRanges();
  s.addRange(range); // (setting the selection also starts a new undo step)
}

const TYPED_NUMBER = /^1\.[  ]\S/; // "1. text" typed in a plain paragraph

/**
 * A key pressed in a text box being edited. True when it was handled here (the caller stops
 * the default). `api` (the editor) makes the changes of levels and numbers:
 *   tab(delta) – Tab / Shift+Tab; false when the selection holds no list item;
 *   relist(mode) – the caret's item: 'up' one level, 'off' no list item;
 *   split(edit, typed) – runs the execCommand `edit`, then counts the numbers again (typed:
 *     first makes the caret's "1. text" paragraph a numbered item).
 */
export function listKey(e, el, api) {
  if (e.target !== el) return false; // a formula edited in place (MathLive) has its own keys
  if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing || e.keyCode === 229) return false; // (229: an input method, e.g. Android keyboards without isComposing)
  if (e.key === 'Tab') return api.tab(e.shiftKey ? -1 : 1);
  if (e.shiftKey || (e.key !== 'Enter' && e.key !== 'Backspace')) return false;
  const sel = window.getSelection();
  if (!sel.rangeCount || !sel.isCollapsed || !el.contains(sel.anchorNode)) return false;
  const at = caretPoint(sel.getRangeAt(0));
  const { range: paragraph, block } = paragraphAt(el, at);
  if (paragraph.comparePoint(...at) !== 0) return false;
  const whole = paragraph.toString();
  const li = (block && Number(block.dataset.li)) || 0;
  const item = listItem(whole, li);
  const head = paragraph.cloneRange();
  head.setEnd(...at);
  const before = head.toString();
  const typed = !item && !li && e.key === 'Enter' && TYPED_NUMBER.test(whole) && before.length >= 3;
  if (!item && !typed) return false; // no list item: the browser's own key
  const len = item ? item.len : 3;
  const marker = markerOf(paragraph, len);
  if (e.key === 'Backspace') {
    if (before.length !== len || !marker) return false;
    if (li) return api.relist('off');
    select(marker);
    document.execCommand('delete');
    return true;
  }
  if (whole.length === len && marker) { // only the marker: one level up, or the list ends
    if (li) return api.relist(li > 1 ? 'up' : 'off');
    select(marker);
    document.execCommand('delete');
    return true;
  }
  if (before.length && before.length < len) return false; // (the caret inside the marker itself)
  const caret = document.createRange();
  // In front of the marker: split right after it instead – an empty item stays above,
  // this paragraph keeps its marker and the caret its place in front of the words.
  if (before.length) caret.setStart(...at);
  else if (marker) caret.setStart(marker.endContainer, marker.endOffset);
  else return false;
  caret.collapse(true);
  const next = item ? markerFor(item.kind, item.level) : markerFor('number', 1);
  api.split(() => {
    if (!typed) select(caret);
    document.execCommand(block || typed ? 'insertParagraph' : 'insertLineBreak');
    document.execCommand('insertText', false, next);
  }, typed);
  return true;
}

// ---- hanging indent ----
// A list item's block: its level indents it by LEVEL_INDENT em of the box's text, and its
// lines after the first start where the text after the marker starts. Set as inline style
// (not stored: the sanitizer keeps only data-li); the export does the same (core/export.js).
let measureCtx = null;
function textWidth(text, font) {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}

// The first content of a block, if it is a text node (not a formula, a line break or a block).
function firstText(div) {
  const tw = document.createTreeWalker(div, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    if (n.nodeType === 3) { if (n.nodeValue) return n; continue; }
    if (n.nodeName === 'BR' || isBlock(n) || isAtomic(n)) return null;
  }
  return null;
}

/** Lays out the list items of a text box (call after its markup changed). */
export function layoutLists(el, force = false) {
  if (!el.isConnected) { requestAnimationFrame(() => { if (el.isConnected) layoutLists(el, force); }); return; }
  for (const div of el.querySelectorAll('div')) {
    const li = Number(div.dataset.li) || 0;
    const t = li ? firstText(div) : null;
    const item = t && listItem(t.nodeValue, li);
    let pad = '', indent = '';
    if (item) {
      const font = getComputedStyle(t.parentElement).font;
      const mark = t.nodeValue.slice(0, item.len);
      if (document.fonts && !document.fonts.check(font, mark)) document.fonts.load(font, mark).then(() => layoutLists(el), () => {});
      const hang = Math.round(textWidth(mark, font) * 100) / 100;
      pad = `calc(${(li - 1) * LEVEL_INDENT}em + ${hang}px)`;
      indent = `${-hang}px`;
    }
    const key = item ? pad + '|' + indent : '';
    if (!force && (div.snList || '') === key && (key || !div.style.paddingLeft)) continue; // unchanged: the DOM is left alone
    div.snList = key;
    div.style.paddingLeft = pad;
    div.style.textIndent = indent;
    if (div.getAttribute('style') === '') div.removeAttribute('style');
  }
}
