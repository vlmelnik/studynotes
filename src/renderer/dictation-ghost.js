// The words shown while speaking (not final yet). They are drawn on a copy of
// the text box that lies where the box is; the box itself – what is saved,
// undone and exported – never holds them. The copy follows the box: when the
// caret moves or the text, the style or the box changes, it is drawn again;
// while an input method is composing it is taken away.
import live from '../shared/live-dictation.js';

const { joinSpoken } = live;

const shown = new WeakMap(); // box → { text, composing, frame, stop }

/** el: a .textbox; text: the provisional words, '' removes them. */
export function showProvisional(el, text) {
  const wrap = el.closest('.textbox-wrap');
  if (!wrap) return;
  let st = shown.get(el);
  if (!text) {
    st?.stop();
    draw(el, wrap, '');
    return;
  }
  if (!st) st = follow(el, wrap);
  st.text = text;
  draw(el, wrap, st.composing ? '' : text);
}

// redraw on every change of the box, its frame or the caret; until stopped
function follow(el, wrap) {
  const st = { text: '', composing: false, frame: 0 };
  const redraw = () => {
    st.frame = 0;
    if (!el.isConnected) { st.stop(); return; }
    draw(el, wrap, st.composing ? '' : st.text);
  };
  const later = () => { if (!st.frame) st.frame = requestAnimationFrame(redraw); };
  const compose = (on) => () => { st.composing = on; redraw(); };
  const start = compose(true), end = compose(false);
  const watch = new MutationObserver(later);
  watch.observe(el, { subtree: true, childList: true, characterData: true, attributes: true });
  watch.observe(wrap, { attributes: true });
  document.addEventListener('selectionchange', later);
  el.addEventListener('compositionstart', start);
  el.addEventListener('compositionend', end);
  st.stop = () => {
    watch.disconnect();
    document.removeEventListener('selectionchange', later);
    el.removeEventListener('compositionstart', start);
    el.removeEventListener('compositionend', end);
    cancelAnimationFrame(st.frame);
    shown.delete(el);
  };
  shown.set(el, st);
  return st;
}

function draw(el, wrap, text) {
  wrap.querySelector(':scope > .dict-ghost')?.remove();
  wrap.classList.toggle('dict-live', !!text);
  if (!text) return;

  const ghost = el.cloneNode(true);
  ghost.classList.replace('textbox', 'dict-ghost');
  for (const name of ['contenteditable', 'data-id', 'role', 'tabindex']) ghost.removeAttribute(name);
  ghost.setAttribute('aria-hidden', 'true');
  ghost.spellcheck = false;

  const words = document.createElement('span');
  words.className = 'dict-prov';
  words.textContent = joinSpoken(el.textContent || '', text);

  // where the final words will go: at the caret of the box being edited, else at its end
  const sel = window.getSelection();
  const range = document.createRange();
  const caret = document.activeElement === el && sel.rangeCount && el.contains(sel.anchorNode) && el.contains(sel.focusNode);
  if (caret) {
    const at = sel.getRangeAt(0);
    const same = (node) => {
      const path = [];
      for (; node !== el; node = node.parentNode) path.unshift([...node.parentNode.childNodes].indexOf(node));
      return path.reduce((n, i) => n.childNodes[i], ghost);
    };
    range.setStart(same(at.startContainer), at.startOffset);
    range.setEnd(same(at.endContainer), at.endOffset);
    range.deleteContents();
  } else {
    range.selectNodeContents(ghost);
    if (ghost.lastChild?.nodeName === 'BR') range.setEndBefore(ghost.lastChild); // not on a line of their own
    range.collapse(false);
  }
  range.insertNode(words);
  // the box is hidden under the copy, and its caret with it: draw one where it was
  if (caret) {
    const bar = document.createElement('span');
    bar.className = 'dict-caret';
    words.before(bar);
  }
  wrap.append(ghost);
}
