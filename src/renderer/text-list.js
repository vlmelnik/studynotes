// Bullets while typing, like a word processor (a bullet is the text "• " at the start of
// a paragraph – see shared/bullets.js):
//   Enter in a bulleted paragraph starts the next one with "• ";
//   Enter at the very start of a bulleted paragraph puts an empty bullet above it;
//   Enter in a paragraph that holds only the bullet takes the bullet away (the list ends);
//   Backspace right after the bullet takes it away.
// The box's markup is never rebuilt by hand: everything goes through execCommand, so the
// browser's own undo keeps working. Paragraphs without a bullet are left to the browser.
//
// A paragraph is what shared/bullets.js calls one: a <div> block (a line break inside it is
// a soft one, Shift+Enter), or a line at the top level of the box, between line breaks
// (<br> or "\n" – a box without formatting is one text node with "\n" between its lines).
// So Enter splits a block with insertParagraph and a top-level line with insertLineBreak:
// the next line is never pulled into the new paragraph.
import { BULLET, BULLET_RE } from '../shared/bullets.js';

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

// The paragraph around the caret point as a range, and whether it is a block.
function paragraphAt(el, [node, off]) {
  const r = document.createRange();
  for (let n = node; n && n !== el; n = n.parentNode) {
    if (isBlock(n)) { r.selectNodeContents(n); return { range: r, block: true }; }
  }
  r.selectNodeContents(el);
  const caret = document.createRange();
  caret.setStart(node, off);
  caret.collapse(true);
  // the breaks at the top level, in order: the last one before the caret starts the
  // paragraph, the first one after it ends it
  let done = false;
  const brk = (n0, a, n1, b) => { // a break from point (n0, a) to point (n1, b)
    if (caret.comparePoint(n1, b) <= 0) r.setStart(n1, b);
    else if (caret.comparePoint(n0, a) >= 0) { r.setEnd(n0, a); done = true; }
  };
  const walk = (parent) => {
    for (let i = 0; i < parent.childNodes.length && !done; i++) {
      const n = parent.childNodes[i];
      if (n.nodeName === 'BR' || isBlock(n)) brk(parent, i, parent, i + 1);
      else if (n.nodeType === 3) {
        for (let k = n.nodeValue.indexOf('\n'); k >= 0 && !done; k = n.nodeValue.indexOf('\n', k + 1)) brk(n, k, n, k + 1);
      } else if (n.nodeType === 1 && !isAtomic(n)) walk(n);
    }
  };
  walk(el);
  return { range: r, block: false };
}

// The bullet at the start of a paragraph as a range, or null.
function bulletOf(paragraph) {
  const { startContainer: sc, startOffset: so } = paragraph;
  const root = paragraph.commonAncestorContainer;
  const tw = document.createTreeWalker(root.nodeType === 3 ? root.parentNode : root, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    if (!paragraph.intersectsNode(n)) continue;
    const from = n === sc ? so : 0;
    if (from >= n.nodeValue.length) continue;
    if (!BULLET_RE.test(n.nodeValue.slice(from))) return null;
    const r = document.createRange();
    r.setStart(n, from);
    r.setEnd(n, from + BULLET.length);
    return r;
  }
  return null;
}

function select(range) {
  const s = window.getSelection();
  s.removeAllRanges();
  s.addRange(range); // (setting the selection also starts a new undo step)
}

/** A key pressed in a text box being edited. True when it was handled here (the caller stops the default). */
export function listKey(e, el) {
  if (e.target !== el) return false; // a formula edited in place (MathLive) has its own keys
  if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.isComposing || e.keyCode === 229) return false; // (229: an input method, e.g. Android keyboards without isComposing)
  const sel = window.getSelection();
  if (!sel.rangeCount || !sel.isCollapsed || !el.contains(sel.anchorNode) || !el.textContent.includes('•')) return false;
  const at = caretPoint(sel.getRangeAt(0));
  const { range: paragraph, block } = paragraphAt(el, at);
  if (paragraph.comparePoint(...at) !== 0) return false;
  const whole = paragraph.toString();
  if (!BULLET_RE.test(whole)) return false; // no bullet: the browser's own key
  const head = paragraph.cloneRange();
  head.setEnd(...at);
  const before = head.toString();
  const afterBullet = before.length >= BULLET.length && BULLET_RE.test(before);
  const bullet = bulletOf(paragraph);
  if (e.key === 'Backspace') {
    if (!(before.length === BULLET.length && afterBullet && bullet)) return false;
    select(bullet);
    document.execCommand('delete');
    return true;
  }
  if (e.key !== 'Enter') return false;
  if (whole.length === BULLET.length && bullet) { // only the bullet: the list ends
    select(bullet);
    document.execCommand('delete');
    return true;
  }
  if (before.length && !afterBullet) return false; // (the caret inside the bullet itself)
  const caret = document.createRange();
  // In front of the bullet: split right after it instead – an empty bullet stays above,
  // this paragraph keeps its bullet and the caret its place in front of the words.
  if (before.length) caret.setStart(...at);
  else if (bullet) caret.setStart(bullet.endContainer, bullet.endOffset);
  else return false;
  caret.collapse(true);
  select(caret);
  document.execCommand(block ? 'insertParagraph' : 'insertLineBreak');
  document.execCommand('insertText', false, BULLET);
  return true;
}
