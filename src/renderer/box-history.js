// Undo for list changes made by script in a text box being edited (levels, numbers,
// markers): the browser's own undo knows only what execCommand did. A list change is a
// step of its own here – a snapshot of the box before and after, which keeps the very
// same nodes, so the browser's own steps before and after it stay valid. Ctrl+Z / Ctrl+Y
// take one of these steps when the box looks exactly as the step left it, else they are
// the browser's own.
//
// A step may hold one native edit in the middle (Enter splits the paragraph with
// execCommand, then the numbers are set by script): undo puts back what the script
// changed, then lets the browser undo its edit – one Ctrl+Z for both.

// The box's nodes, their texts and attributes (an inline element – a formula – is kept
// whole: its inside is drawn by its extension).
function snap(el) {
  const walk = (n) => {
    if (n.nodeType !== 1) return { n, v: n.nodeValue };
    const s = { n, a: [...n.attributes].map((x) => [x.name, x.value]) };
    if (!(n.dataset && n.dataset.x)) s.c = [...n.childNodes].map(walk);
    return s;
  };
  return { n: el, c: [...el.childNodes].map(walk) };
}

function restoreInto(s) {
  const n = s.n;
  if (!s.a && !s.c) { if (n.nodeValue !== s.v) n.nodeValue = s.v; return; }
  if (s.a) {
    for (const { name } of [...n.attributes]) if (!s.a.some(([k]) => k === name)) n.removeAttribute(name);
    for (const [k, v] of s.a) if (n.getAttribute(k) !== v) n.setAttribute(k, v);
  }
  if (!s.c) return;
  s.c.forEach((c, i) => { if (n.childNodes[i] !== c.n) n.insertBefore(c.n, n.childNodes[i] || null); });
  while (n.childNodes.length > s.c.length) n.lastChild.remove();
  s.c.forEach(restoreInto);
}

export class BoxHistory {
  // sig(el): what the box shows (compared to know whether a step is the latest change);
  // offsets(el) / select(el, offsets): the selection as text positions; changed(el):
  // after a step was undone or redone.
  constructor(el, { sig, offsets, select, changed }) {
    Object.assign(this, { el, sig, offsets, select, changed });
    this.undoStack = [];
    this.redoStack = []; // steps, or 'native' (a Ctrl+Z the browser did)
    this.busy = false; // a step is running: its own input events are not user edits
  }

  restore(s) {
    if (!s) return;
    try { restoreInto(s); } catch (err) { console.error('[box-history] restore', err); }
  }

  /**
   * Runs `fn(native)` as one undo step. `native(cb)` runs the execCommand edit `cb`
   * (at most once). A step that changed nothing by script is left to the browser.
   */
  run(fn) {
    const el = this.el;
    const step = { s0: snap(el), sel0: this.offsets(el), s1: null, s2: null };
    const html0 = this.sig(el);
    let mid0 = null, mid1 = null;
    this.busy = true;
    try {
      fn((cb) => {
        step.s1 = snap(el); mid0 = this.sig(el);
        cb();
        step.s2 = snap(el); mid1 = this.sig(el);
      });
    } finally { this.busy = false; }
    step.s3 = snap(el);
    step.sel3 = this.offsets(el);
    step.sig3 = this.sig(el);
    const scripted = step.s1 ? mid0 !== html0 || mid1 !== step.sig3 : step.sig3 !== html0;
    if (!scripted) return false;
    this.undoStack.push(step);
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
    return true;
  }

  /** A change by script right after the user's own (native) edit: undone together with it. */
  afterNative(fn) {
    const el = this.el;
    const step = { s0: null, s1: null, s2: snap(el), sel0: null };
    const before = this.sig(el);
    this.busy = true;
    try { fn(); } finally { this.busy = false; }
    step.s3 = snap(el);
    step.sel3 = this.offsets(el);
    step.sig3 = this.sig(el);
    if (step.sig3 === before) return;
    this.undoStack.push(step);
    this.redoStack = [];
  }

  /** An input event in the box: a new edit of the user drops what could be redone. */
  input(e) {
    if (this.busy || !e || /^history/.test(e.inputType || '')) return;
    this.redoStack = [];
  }

  /** Ctrl+Z. True when it was handled here (the caller stops the browser's own). */
  undo() {
    const step = this.undoStack[this.undoStack.length - 1];
    if (!step || this.sig(this.el) !== step.sig3) {
      if (document.queryCommandEnabled('undo')) this.redoStack.push('native');
      return false;
    }
    this.undoStack.pop();
    this.busy = true;
    try {
      if (step.s2) {
        this.restore(step.s2);
        document.execCommand('undo');
      }
      this.restore(step.s0);
    } finally { this.busy = false; }
    if (step.sel0) this.select(this.el, step.sel0);
    this.redoStack.push(step);
    this.changed(this.el);
    return true;
  }

  /** Ctrl+Y / Ctrl+Shift+Z. True when it was handled here. */
  redo() {
    const step = this.redoStack[this.redoStack.length - 1];
    if (step === 'native') { this.redoStack.pop(); return false; }
    if (!step) return true; // (nothing of the user's to redo: no stale step of the browser either)
    this.redoStack.pop();
    this.busy = true;
    try {
      if (step.s2) {
        this.restore(step.s1);
        document.execCommand('redo');
      }
      this.restore(step.s3);
    } finally { this.busy = false; }
    this.select(this.el, step.sel3);
    this.undoStack.push(step);
    this.changed(this.el);
    return true;
  }
}
