// Bullets while typing, like a word processor (a bullet is the text "• " at the start of
// a paragraph – see shared/bullets.js):
//   Enter in a bulleted paragraph starts the next one with "• ";
//   Enter in a paragraph that holds only the bullet takes the bullet away (the list ends);
//   Backspace right after the bullet takes it away.
// Everything goes through execCommand, so the browser's own undo keeps working.
import { BULLET, BULLET_RE } from '../shared/bullets.js';

const isBreak = (n) => n.nodeName === 'BR' || n.nodeName === 'DIV';

// The lines of a box can be loose text separated by "\n" (a box without formatting) or <br>,
// next to <div> blocks. Chromium's Enter in a loose line drags the lines after it into the
// new block, so make every line a block of its own: <div>line</div><div>line</div>.
// Loose nodes (<b>, formulas …) move into their line's <div>. The caret stays where it was.
function blockLines(el, caret) {
  const kids = [...el.childNodes];
  const loose = kids.some((n) => n.nodeName !== 'DIV');
  const split = kids.some((n) => n.nodeName === 'BR' || (n.nodeType === 3 && n.nodeValue.includes('\n')));
  if (!loose || !(split || kids.some((n) => n.nodeName === 'DIV'))) return;
  const at = { node: caret.startContainer, offset: caret.startOffset };
  const next = at.node === el ? el.childNodes[at.offset] || null : null; // (the node the caret stood before)
  let place = null;
  const lines = []; // each: the <div> (an existing one, or null for a new one) and its loose nodes
  let cur = null;
  const flush = () => { if (cur) lines.push(cur); cur = null; };
  const add = (node) => { (cur = cur || { div: null, nodes: [] }).nodes.push(node); };
  const gone = [];
  for (const n of kids) {
    if (n.nodeName === 'DIV') { flush(); lines.push({ div: n, nodes: [] }); }
    else if (n.nodeName === 'BR') { if (!cur) lines.push({ div: null, nodes: [] }); flush(); gone.push(n); }
    else if (n.nodeType === 3 && n.nodeValue.includes('\n')) {
      const parts = n.nodeValue.split('\n');
      let rest = at.node === n ? at.offset : -1;
      parts.forEach((part, k) => {
        if (k) { if (!cur) lines.push({ div: null, nodes: [] }); flush(); }
        const t = document.createTextNode(part);
        if (part) add(t);
        else if (!cur && k === parts.length - 1) cur = { div: null, nodes: [] }; // (the empty line after the last "\n")
        if (rest >= 0 && !place && (rest <= part.length || k === parts.length - 1)) place = [t, Math.min(rest, part.length)];
        rest -= part.length + 1;
      });
      gone.push(n);
    } else add(n);
  }
  flush();
  for (const line of lines) { // (in line order: existing blocks move between the new ones)
    if (!line.div) {
      line.div = document.createElement('div');
      for (const node of line.nodes) line.div.append(node);
      if (!line.div.firstChild) line.div.append(document.createElement('br'));
    }
    el.append(line.div);
  }
  for (const n of gone) n.remove();
  const r = document.createRange();
  if (place && place[0].isConnected) r.setStart(...place);
  else if (at.node === el) { if (next && next.isConnected) r.setStartBefore(next); else r.setStart(el, el.childNodes.length); }
  else if (at.node.isConnected && el.contains(at.node)) r.setStart(at.node, at.offset);
  else return;
  r.collapse(true);
  const s = window.getSelection();
  s.removeAllRanges();
  s.addRange(r);
}

// A caret between the box's own children, right after a <div>: it belongs at the end of that paragraph.
function intoParagraph(caret) {
  let node = caret.startContainer, off = caret.startOffset;
  while (node.nodeType === 1 && off > 0 && node.childNodes[off - 1].nodeName === 'DIV') {
    node = node.childNodes[off - 1];
    off = node.childNodes.length;
  }
  if (node === caret.startContainer) return caret;
  const r = document.createRange();
  r.setStart(node, off);
  r.collapse(true);
  const s = window.getSelection();
  s.removeAllRanges();
  s.addRange(r);
  return r;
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
  if (e.target !== el) return false; // a formula edited in place (MathLive) has its own keys
  if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return false;
  const sel = window.getSelection();
  if (!sel.rangeCount || !sel.isCollapsed || !el.contains(sel.anchorNode) || !el.textContent.includes('•')) return false;
  blockLines(el, sel.getRangeAt(0));
  const caret = intoParagraph(sel.getRangeAt(0));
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
