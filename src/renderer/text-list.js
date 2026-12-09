// Bullets while typing, like a word processor (a bullet is the text "• " at the start of
// a paragraph – see shared/bullets.js):
//   Enter in a bulleted paragraph starts the next one with "• ";
//   Enter in a paragraph that holds only the bullet takes the bullet away (the list ends);
//   Backspace right after the bullet takes it away.
// Everything goes through execCommand, so the browser's own undo keeps working.
import { BULLET, BULLET_RE } from '../shared/bullets.js';

const isBreak = (n) => n.nodeName === 'BR' || n.nodeName === 'DIV';

// A box without formatting keeps its lines as "\n" inside one text node: turn them into <br>,
// the form a typed box has, so a paragraph is always made of nodes. Keeps a collapsed caret.
function splitNewlines(el, caret) {
  const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes = [];
  for (let n = tw.nextNode(); n; n = tw.nextNode()) if (n.nodeValue.includes('\n')) nodes.push(n);
  let place = null;
  for (const node of nodes) {
    const parts = node.nodeValue.split('\n');
    const made = parts.map((part) => document.createTextNode(part));
    if (caret && caret.startContainer === node) {
      let rest = caret.startOffset;
      for (let k = 0; k < parts.length; k++) {
        if (rest <= parts[k].length || k === parts.length - 1) { place = [made[k], Math.min(rest, parts[k].length)]; break; }
        rest -= parts[k].length + 1;
      }
    }
    const fragment = document.createDocumentFragment();
    made.forEach((t, k) => { if (k) fragment.append(document.createElement('br')); fragment.append(t); });
    node.replaceWith(fragment);
  }
  if (place) {
    const r = document.createRange();
    r.setStart(...place);
    r.collapse(true);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  }
}

// The paragraph around the caret as a range: a <div> block, or the run of loose nodes
// between two <br> / blocks. null when it cannot be told (a <br> inside an inline tag …).
function paragraphAt(el, caret) {
  const r = document.createRange();
  for (let n = caret.startContainer; n && n !== el; n = n.parentNode) {
    if (n.nodeName === 'DIV') { r.selectNodeContents(n); return r; }
  }
  let top;
  if (caret.startContainer === el) {
    const prev = el.childNodes[caret.startOffset - 1], next = el.childNodes[caret.startOffset];
    top = prev && !isBreak(prev) ? prev : (next && !isBreak(next) ? next : null);
  } else {
    top = caret.startContainer;
    while (top && top.parentNode !== el) top = top.parentNode;
  }
  if (!top || isBreak(top)) return null;
  let first = top, last = top;
  while (first.previousSibling && !isBreak(first.previousSibling)) first = first.previousSibling;
  while (last.nextSibling && !isBreak(last.nextSibling)) last = last.nextSibling;
  r.setStartBefore(first);
  r.setEndAfter(last);
  return r.cloneContents().querySelector('br') ? null : r;
}

// Select the bullet itself (the first two characters of the paragraph's first text) and delete it.
function removeBullet(paragraph) {
  const tw = document.createTreeWalker(paragraph.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  let node = tw.nextNode();
  while (node && (!node.nodeValue || !paragraph.intersectsNode(node))) node = tw.nextNode();
  if (!node || !BULLET_RE.test(node.nodeValue)) return false;
  const r = document.createRange();
  r.setStart(node, 0);
  r.setEnd(node, BULLET.length);
  const s = window.getSelection();
  s.removeAllRanges();
  s.addRange(r);
  document.execCommand('delete');
  return true;
}

/** A key pressed in a text box being edited. True when it was handled here (the caller stops the default). */
export function listKey(e, el) {
  if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return false;
  const sel = window.getSelection();
  if (!sel.rangeCount || !sel.isCollapsed || !el.contains(sel.anchorNode) || !el.textContent.includes('•')) return false;
  splitNewlines(el, sel.getRangeAt(0));
  const caret = sel.getRangeAt(0);
  const paragraph = paragraphAt(el, caret);
  if (!paragraph || paragraph.comparePoint(caret.startContainer, caret.startOffset) !== 0) return false;
  const whole = paragraph.toString();
  if (!BULLET_RE.test(whole)) return false;
  const head = paragraph.cloneRange();
  head.setEnd(caret.startContainer, caret.startOffset);
  const before = head.toString();
  const afterBullet = before.length >= BULLET.length && BULLET_RE.test(before);
  if (e.key === 'Backspace') return before.length === BULLET.length && afterBullet && removeBullet(paragraph);
  if (whole.length === BULLET.length) return removeBullet(paragraph); // only the bullet: the list ends
  if (!afterBullet) return false;
  document.execCommand('insertParagraph');
  document.execCommand('insertText', false, BULLET);
  return true;
}
