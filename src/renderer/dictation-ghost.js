// The words shown while speaking (not final yet). They are drawn on a copy of
// the text box that lies where the box is; the box itself – what is saved,
// undone and exported – never holds them.
import live from '../shared/live-dictation.js';

const { joinSpoken } = live;

const onTyping = (e) => showProvisional(e.currentTarget, ''); // the copy would be out of date

/** el: a .textbox; text: the provisional words, '' removes them. */
export function showProvisional(el, text) {
  const wrap = el.closest('.textbox-wrap');
  if (!wrap) return;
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
  if (document.activeElement === el && sel.rangeCount && el.contains(sel.anchorNode) && el.contains(sel.focusNode)) {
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
  wrap.append(ghost);
  el.addEventListener('input', onTyping);
}
