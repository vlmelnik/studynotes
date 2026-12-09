// AI correction of dictated text in a text box (src/shared/dictation-fix.js).
// The words the recogniser typed stay on screen at once; the correction takes
// their place later, one phrase after another, as an undo step of its own and
// without moving the caret. Anything in the way – the phrase was edited,
// another notebook is open, no or no usable answer – keeps the words as they
// are, silently.
import { isComposing } from './dictation-ghost.js';
import fix from '../shared/dictation-fix.js';

const { fixAllowed, findPhrase, rebase, nearbyText, MAX_PHRASE } = fix;

const STALE = 20000; // ms; a phrase that waited this long behind others stays as it is
const FLASH = 1500; // ms

let dictations = 0; // only the end of the last one stops the CLI

// The box's text with line breaks, a formula as one character, and where each
// piece of it is in the DOM.
function read(root) {
  let text = '';
  const spots = [];
  const walk = (parent) => {
    parent.childNodes.forEach((node, i) => {
      if (node.nodeType === 3) {
        spots.push({ node, off: 0, from: text.length, len: node.data.length });
        text += node.data.replace(/ /g, ' ');
      } else if (node.nodeName === 'BR') {
        text += '\n';
        spots.push({ node: parent, off: i + 1, from: text.length, len: 0 });
      } else if (node.dataset?.x !== undefined) text += '￼';
      else {
        if (/^(DIV|P)$/.test(node.nodeName) && text && !text.endsWith('\n')) text += '\n';
        walk(node);
      }
    });
  };
  walk(root);
  return { text, spots };
}

// a position in the box → its offset in read().text
function offsetOf(el, node, off) {
  const range = document.createRange();
  range.setStart(el, 0);
  range.setEnd(node, off);
  return read(range.cloneContents()).text.length;
}

// and back
function positionOf(el, offset) {
  const s = read(el).spots.find((p) => p.from <= offset && offset <= p.from + p.len);
  return s ? [s.node, s.off + offset - s.from] : [el, el.childNodes.length];
}

// the one text node that holds [at, at + length); null: styled or split
function nodeOf(el, at, length) {
  const s = read(el).spots.find((p) => p.node.nodeType === 3 && p.from <= at && at + length <= p.from + p.len);
  return s ? { node: s.node, start: at - s.from } : null;
}

// a short glow over the new words (nothing in the box changes); the words
// shown while speaking lie over the box, so it goes on their copy then
function flash(el, at, length) {
  if (!window.Highlight || !CSS.highlights) return;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const shown = el.closest('.textbox-wrap')?.querySelector(':scope > .dict-ghost') || el;
    const spot = nodeOf(shown, at, length);
    if (!spot) return;
    const range = document.createRange();
    range.setStart(spot.node, spot.start);
    range.setEnd(spot.node, spot.start + length);
    const glow = new Highlight(range);
    CSS.highlights.set('dict-fix', glow);
    setTimeout(() => { if (CSS.highlights.get('dict-fix') === glow) CSS.highlights.delete('dict-fix'); }, FLASH);
  }));
}

export class DictationFixes {
  constructor(editor) {
    this.editor = editor;
    this.queue = Promise.resolve();
    this.waiting = new Set();
    this.undone = new WeakMap(); // box element → its texts from before a correction
  }

  get allowed() { return !!window.api.dictationFix && fixAllowed(this.editor.app.settings); }

  // dictation starts: have the CLI ready for the first phrase
  begin() {
    dictations++;
    if (this.allowed) window.api.dictationFixStart().catch(() => {});
  }

  // dictation ended; the phrases still waiting are corrected first
  end() {
    const mine = dictations;
    this.queue.then(() => { if (mine === dictations) window.api.dictationFixStop?.().catch(() => {}); });
  }

  /** The phrase `words` was just typed at the caret of the box `el`. */
  heard(pageId, id, el, words) {
    const raw = words.replace(/ /g, ' ');
    const sel = window.getSelection();
    if (!this.allowed || raw.length > MAX_PHRASE || raw.includes('\n') || !sel.rangeCount || !el.contains(sel.focusNode)) return;
    const { text } = read(el);
    const start = offsetOf(el, sel.focusNode, sel.focusOffset) - raw.length;
    if (start < 0 || text.slice(start, start + raw.length) !== raw) return;
    const job = { pageId, id, mark: { base: text, raw, start }, view: this.editor.activations, at: Date.now() };
    this.waiting.add(job);
    this.queue = this.queue.then(() => this.run(job))
      .catch((err) => console.warn('dictation correction:', err))
      .finally(() => this.waiting.delete(job));
  }

  // the notebook is still the one on screen
  current(job) {
    const e = this.editor;
    return !e.destroyed && !e.readOnly && e.app.active === e && e.activations === job.view;
  }

  async run(job) {
    const e = this.editor;
    if (!this.current(job) || !this.allowed || Date.now() - job.at > STALE) return;
    const page = e.pages.find((p) => p.id === job.pageId);
    if (!page) return;
    const context = nearbyText(e.pageData(page.id), job.id, {
      before: job.mark.base.slice(0, job.mark.start),
      pdfText: page.kind === 'pdf' ? e.doc.textIndexes?.[page.src || 'main']?.pages?.[page.pdfPage] : '',
    });
    const fixed = await window.api.dictationFix({ phrase: job.mark.raw, page: context, terms: e.dictationTerms() });
    if (fixed && this.current(job)) this.apply(job, fixed);
  }

  apply(job, fixed) {
    const e = this.editor;
    const { pageId, id, mark } = job;
    // in the middle of a gesture, a selected box, or undoing: leave it alone
    if (e.tools.cur || e.tools.sel?.textIds.has(id) || e.redoStack.length) return;
    const el = e.viewer.viewById(pageId)?.el.querySelector(`.textbox[data-id="${id}"]`);
    if (!el || isComposing(el) || !e.pageData(pageId).texts.some((t) => t.id === id)) return;
    const before = read(el).text;
    const at = findPhrase(before, mark);
    const spot = at === null ? null : nodeOf(el, at, mark.raw.length);
    if (!spot) return;
    const editing = e.textEdit?.id === id;
    if (editing && document.activeElement !== el) return;
    if (editing) this.retype(el, spot, at, mark.raw.length, fixed);
    else this.rewrite(pageId, id, el, spot, mark.raw.length, fixed);
    // phrases still waiting hold the text as it was
    for (const other of this.waiting) {
      if (other === job || other.id !== id) continue;
      const was = findPhrase(other.mark.base, mark);
      if (was !== null) other.mark = rebase(other.mark, was, mark.raw.length, fixed);
    }
    flash(el, at, fixed.length);
  }

  // The box is being typed in: replaced like typing, so Ctrl+Z in it brings the
  // spoken words back; the caret (or selection) stays on the text it was on.
  retype(el, spot, at, length, fixed) {
    const e = this.editor;
    const sel = window.getSelection();
    const inside = sel.rangeCount && el.contains(sel.anchorNode) && el.contains(sel.focusNode);
    const ends = inside ? [offsetOf(el, sel.anchorNode, sel.anchorOffset), offsetOf(el, sel.focusNode, sel.focusOffset)] : null;
    const moved = (o) => (o <= at ? o : o >= at + length ? o + fixed.length - length : Math.min(o, at + fixed.length));
    const scroller = e.viewer.scroller;
    const scroll = [scroller.scrollLeft, scroller.scrollTop];
    e.checkpointTextEdit(); // what was typed since is a step of its own
    const was = read(el).text;
    sel.setBaseAndExtent(spot.node, spot.start, spot.node, spot.start + length);
    document.execCommand('insertText', false, fixed);
    if (ends) sel.setBaseAndExtent(...positionOf(el, moved(ends[0])), ...positionOf(el, moved(ends[1])));
    scroller.scrollLeft = scroll[0];
    scroller.scrollTop = scroll[1];
    e.checkpointTextEdit();
    this.watchUndo(el, was);
  }

  // The browser's undo leaves the restored words selected: typing would replace
  // them. One listener per box, which reads the box only on an undo.
  watchUndo(el, was) {
    let texts = this.undone.get(el);
    if (!texts) {
      this.undone.set(el, texts = new Set());
      el.addEventListener('input', (ev) => {
        if (ev.inputType !== 'historyUndo' || !texts.delete(read(el).text)) return;
        const sel = window.getSelection();
        if (!sel.isCollapsed) sel.collapseToEnd();
      });
    }
    texts.add(was);
  }

  // Not being typed in: the words are swapped in the box, with an undo step.
  rewrite(pageId, id, el, spot, length, fixed) {
    const e = this.editor;
    const other = e.textEdit;
    if (other) e.checkpointTextEdit(); // another box is being typed in: its text first
    const before = e.pageData(pageId);
    const data = spot.node.data;
    // (a new node: the browser's own undo of the old one then does nothing)
    spot.node.replaceWith(document.createTextNode(data.slice(0, spot.start) + fixed + data.slice(spot.start + length)));
    e.syncTextFromDom(pageId, id, el);
    const after = e.pageData(pageId);
    e.pushUndo(pageId, before, after, true);
    // the other box's own undo step starts from the corrected text
    if (other && e.textEdit === other && other.pageId === pageId) {
      const box = after.texts.find((t) => t.id === id);
      other.before = { ...other.before, texts: other.before.texts.map((t) => (t.id === id ? box : t)) };
    }
  }
}
