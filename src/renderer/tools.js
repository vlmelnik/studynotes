// Pointer input: select ("finger"), pen, highlighter, eraser, lasso, text,
// shapes, panning – plus the selection (move / resize / restyle) shared by
// the select tool, the lasso and paste.
import { combineBoxes } from '../shared/scan-layout.js';
import { h, showMenu, closeMenuIn, fitBar } from './ui.js';
import { fontMenu } from './textbar.js';
import { icon } from './icons.js';
import { docLook } from '../shared/textbox.js';
import { drawLive, drawStrokes } from './inkrender.js';
import { releaseCanvas, MIN_ZOOM, MAX_ZOOM } from './viewer.js';
import {
  strokeHit, eraseFromStroke, strokeInLasso, pointInPolygon, transformStroke, recognizeShape, mapCuts, isScribble,
  shapeStrokes, snapAngle, strokeBBox, round2, distToStroke, rectsIntersect, LINE_SHAPES,
} from '../shared/geometry.js';
import { FONTS, fontCss } from '../shared/fonts.js';
import { richToPlain } from '../shared/richtext.js';
import { restack, stacked, layerOf } from '../shared/stacking.js';
import { Laser } from './laser.js';
import { isClosedShape } from '../shared/ink.js';
import { placeAt } from './fill-sign.js';
import { TextSelection, peekLayout } from './pdf-text.js';
import { charAt, spanBetween, highlightStrokes } from '../shared/pdf-text-layout.js';
import { PenFilter } from '../shared/pen-filter.js';
import { SpeedPressure } from '../shared/speed-pressure.js';
import { LINE_H } from '../shared/util.js';
import { pinchStart, pinchStep } from '../shared/pinch.js';
import { answerColor, areaFilled } from '../shared/pdf-worksheet.js';

const HOLD_MS = 550;
let idCounter = 0;
export function uid() {
  return Date.now().toString(36) + (idCounter++).toString(36) + Math.random().toString(36).slice(2, 6);
}

// Rotate (x, y) by `deg` (clockwise on screen) around (cx, cy).
export function rotPt(x, y, cx, cy, deg) {
  if (!deg) return [x, y];
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const dx = x - cx, dy = y - cy;
  return [cx + dx * c - dy * s, cy + dx * s + dy * c];
}

// Axis-aligned box around a w×h box at (x, y) turned by deg around its centre.
function turnedBox(x, y, w, hh, deg) {
  if (!deg) return [x, y, x + w, y + hh];
  const cx = x + w / 2, cy = y + hh / 2;
  const a = (deg * Math.PI) / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
  const hw = (w * c + hh * s) / 2, hh2 = (w * s + hh * c) / 2;
  return [cx - hw, cy - hh2, cx + hw, cy + hh2];
}

// Does the eraser segment (a→b, radius r) touch the rectangle b = [x0, y0, x1, y1]?
function segTouchesRect(ax, ay, bx, by, r, b) {
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / Math.max(0.5, r / 2)));
  for (let i = 0; i <= n; i++) {
    const x = ax + ((bx - ax) * i) / n, y = ay + ((by - ay) * i) / n;
    const dx = Math.max(b[0] - x, 0, x - b[2]), dy = Math.max(b[1] - y, 0, y - b[3]);
    if (dx * dx + dy * dy <= r * r) return true;
  }
  return false;
}

// Eraser end of the pen (32) or its side button (2) pressed.
function penButton(e) {
  return !!((e.buttons & 32) || (e.buttons & 2) || e.button === 5 || e.button === 2);
}

export function textBBox(t) {
  // Height comes from the line count measured on screen (kept up to date by the editor).
  const lines = Math.max(1, t.lines || String(t.text || '').split('\n').length);
  const hh = t.h > 0 ? t.h : lines * t.fs * (t.lh || LINE_H);
  return turnedBox(t.x, t.y, t.w, hh, t.r);
}

export function itemBBox(it) {
  if (it.type === 'table') {
    const w = (it.cw || []).reduce((a, b) => a + b, 0);
    const hh = (it.rh || []).reduce((a, b) => a + b, 0) || (it.cells || []).length * (it.fs || 12) * 2;
    return [it.x, it.y, it.x + w, it.y + hh];
  }
  if (it.r) {
    // Rotated picture: the box around its rotated corners.
    const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
    const a = (it.r * Math.PI) / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
    const hw = (it.w * c + it.h * s) / 2, hh = (it.w * s + it.h * c) / 2;
    return [cx - hw, cy - hh, cx + hw, cy + hh];
  }
  return [it.x, it.y, it.x + (it.w || 0), it.y + (it.h || 0)];
}

function unionBox(a, b) {
  return a ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : b.slice();
}

function transformItem(it, s, tx, ty) {
  const out = { ...it, x: round2(it.x * s + tx), y: round2(it.y * s + ty) };
  if (it.type === 'table') {
    out.cw = it.cw.map((w) => round2(w * s));
    if (it.rh) out.rh = it.rh.map((x) => round2(x * s));
    out.fs = round2((it.fs || 12) * s);
  } else {
    out.w = round2(it.w * s);
    out.h = round2(it.h * s);
  }
  return out;
}

// A matched text box's perspective and light stops scale with it.
function scaleLook(t, s) {
  if (Array.isArray(t.q)) Object.assign(t, { q: t.q.map((v) => round2(v * s)), qw: round2(t.qw * s), qh: round2(t.qh * s) });
  if (Array.isArray(t.cg)) t.cg = t.cg.map(([u, c]) => [round2(u * s), c]);
  if (t.fx > 0) t.fx = round2(t.fx * s);
  if (t.look > 0) t.look = round2(t.look * s);
  return t;
}

export class Tools {
  constructor(editor) {
    this.editor = editor;
    this.viewer = editor.viewer;
    this.state = editor.toolState;
    this.cur = null;        // active gesture
    this.sel = null;        // current selection
    this.clip = null;       // internal clipboard
    this.spaceHeld = false;
    this.lastPointer = null; // last pointer position over the pages (for paste placement)
    this.touches = new Map(); // fingers on the viewer: pointerId -> { x, y }
    this.pinch = null;        // two-finger zoom / pan in progress
    this.eraserCursor = h('div', { class: 'eraser-cursor' });
    this.laser = new Laser(this);
    this.textSel = new TextSelection(this, uid);
    this.laser.attach(editor.viewerHost);
    const s = this.viewer.scroller;
    s.addEventListener('pointerdown', (e) => this.onDown(e));
    s.addEventListener('pointermove', (e) => this.onMove(e));
    s.addEventListener('pointerup', (e) => this.onUp(e));
    s.addEventListener('pointercancel', (e) => this.onUp(e, true));
    s.addEventListener('pointerleave', () => { if (!this.cur) this.eraserCursor.remove(); if (!this.laser.active) { this.laser.dot = null; this.laser.kick(); } });
    s.addEventListener('contextmenu', (e) => e.preventDefault());
    s.addEventListener('lostpointercapture', (e) => {
      // The child's implicit touch capture can transfer to the viewer mid-pinch.
      if (e.target !== s && this.touches.has(e.pointerId) && s.hasPointerCapture(e.pointerId)) return;
      if ((this.cur && this.cur.pointerId === e.pointerId) ||
          (this.laser.active && this.laser.pointerId === e.pointerId) ||
          this.touches.has(e.pointerId)) this.onUp(e, true);
    });
    s.addEventListener('dblclick', (e) => this.onDoubleClick(e));
  }

  // Holding Alt with a drawing tool shows the eyedropper (Alt + click picks).
  watchAltKey() {
    const pickTools = ['pen', 'hl', 'text', 'select', 'lasso']; // (shapes: Alt = free angles)
    const set = (on) => {
      this.editor.el.classList.toggle('alt-held', on);
      this.editor.el.classList.toggle('alt-pick', on && pickTools.includes(this.tool));
    };
    this._altDown = (e) => { if (e.key === 'Alt') set(true); };
    this._altUp = (e) => { if (e.key === 'Alt' || !e.altKey) set(false); };
    this._altBlur = () => { set(false); this.resetInput(); };
    window.addEventListener('keydown', this._altDown);
    window.addEventListener('keyup', this._altUp);
    window.addEventListener('blur', this._altBlur);
  }

  unwatchAltKey() {
    window.removeEventListener('keydown', this._altDown);
    window.removeEventListener('keyup', this._altUp);
    window.removeEventListener('blur', this._altBlur);
  }

  resetInput() {
    this.endPinch();
    for (const id of this.touches.keys()) this.release(id);
    this.touches.clear();
    if (this.cur) this.onUp({ pointerId: this.cur.pointerId }, true);
    if (this.laser.active) this.laser.up(null, true);
  }

  get tool() { return this.state.tool; }
  get selecting() { return this.tool === 'select' || this.tool === 'lasso'; }

  // ---------- dispatch ----------
  onDown(e) {
    this.notePen(e);
    if (e.pointerType === 'touch' && this.touchDown(e)) return;
    if (e.pointerType !== 'touch') {
      if (this.pinch) this.endPinch(); // the pen/mouse wins over a pinch
      if (this.cur && this.cur.pointerType === 'touch') this.cancelGesture(this.cur);
      if (this.laser.active && this.laser.pointerType === 'touch') this.laser.up(null, true);
      for (const id of this.touches.keys()) this.release(id);
      this.touches.clear();
    }
    if (this.cur) {
      // some drivers report the eraser as a new pointer while the pen's line
      // is still open: finish the line, then erase
      const c = this.cur;
      if (!(e.pointerType === 'pen' && penButton(e) && c.kind === 'stroke' && c.pointerId !== e.pointerId)) return;
      this.onUp({ pointerId: c.pointerId });
    }
    // Eyedropper (tool, or Alt + click with a drawing tool)
    const pickTools = ['pen', 'hl', 'text', 'select', 'lasso']; // (shapes: Alt = free angles)
    const picking = this.editor.picking;
    if (e.button === 0 && (picking || (e.altKey && pickTools.includes(this.tool)))) {
      e.preventDefault();
      this.editor.stopPicking();
      this.editor.pickColorAt(e.clientX, e.clientY, picking ? picking.forTool : this.tool, picking ? picking.apply : null);
      return;
    }
    const target = e.target;
    const addPageButton = e.pointerType === 'touch' && target.closest('.page-end-btn');
    if (addPageButton) {
      this.cur = { kind: 'pageTap', pointerId: e.pointerId, pointerType: e.pointerType,
        button: addPageButton, x: e.clientX, y: e.clientY };
      return;
    }
    // Interactive elements inside pages handle themselves.
    if (target.closest('.sel-toolbar, .tb-handle, .table-tools, .page-bm, .page-end-btn, a[href]')) return;
    if (target.isContentEditable) return; // editing text / a table cell
    if (this.tool === 'text' && target.closest('.textbox')) return;

    if (this.editor.readOnly) {
      if (this.tool === 'laser' && e.button === 0 && !this.spaceHeld && (e.pointerType !== 'touch' || this.editor.settings.fingerDraws)) {
        e.preventDefault();
        return this.laser.down(e);
      }
      if (e.button === 0 || e.button === 1 || e.pointerType === 'touch') return this.startPan(e);
      return;
    }
    const isPen = e.pointerType === 'pen';
    const drawTool = ['pen', 'hl', 'eraser', 'shape'].includes(this.tool);
    // Fill & sign: the next click places the signature / date / ✓ (any pointer, any tool)
    if (this.editor.placing && e.button !== 1 && !this.spaceHeld) {
      const hit = this.viewer.hit(e.clientX, e.clientY);
      if (hit) { e.preventDefault(); return placeAt(this.editor, hit); }
    }
    const wantsPan = e.button === 1 || this.spaceHeld || this.tool === 'hand' ||
      (e.pointerType === 'touch' && !this.editor.settings.fingerDraws && (drawTool || this.tool === 'laser')) ||
      (e.pointerType === 'mouse' && e.button === 0 && !this.editor.settings.mouseDraws && drawTool);
    if (wantsPan) return this.startPan(e);
    // Some tablet drivers turn the pen's side button into a right mouse click:
    // a right click right after pen use is the pen button → erase.
    const penAsMouse = e.pointerType === 'mouse' && e.button === 2 && performance.now() - (this.lastPenAt || -1e9) < 1500;
    if (e.pointerType === 'mouse' && e.button !== 0 && !penAsMouse) return;
    if (this.tool === 'text' && e.pointerType === 'touch') {
      const hit = this.viewer.hit(e.clientX, e.clientY);
      if (!hit || !this.viewer.view(hit.index)) return;
      e.preventDefault();
      this.cur = { kind: 'textTap', pointerId: e.pointerId, pointerType: e.pointerType, hit, x: e.clientX, y: e.clientY };
      this.capture(e);
      return;
    }
    // Text tool while a box is being edited: the first tap elsewhere only
    // finishes editing (the frame disappears); the next one starts a new box.
    const wasEditingText = !!this.editor.textEdit;
    this.editor.finishEditing();
    if (this.tool === 'text' && wasEditingText && !e.target.closest('.textbox')) {
      e.preventDefault();
      this.editor.finishEditing(true);
      if (document.activeElement && document.activeElement.isContentEditable) document.activeElement.blur();
      this.viewer.scroller.focus({ preventScroll: true });
      return;
    }

    let tool = this.tool;
    const barrel = (isPen && penButton(e)) || penAsMouse;
    // Pen button pressed while the pen hovers: erase once it touches (see onMove).
    // (the eraser state – buttons 32 – is only reported while it touches)
    if (barrel && e.pressure === 0 && !(e.buttons & 1) && !(e.buttons & 32) && this.penHasPressure) { this.penButtonHeld = e.pointerId; e.preventDefault(); return; }
    if (barrel) tool = 'eraser'; // eraser end / side button held: erase until released

    const textArea = tool === 'lasso' && this.state.lasso?.mode === 'text' && this.editor.app.hasPro();
    // Handles / dragging inside the current selection
    if (!textArea && this.sel && (tool === 'lasso' || tool === 'select')) {
      if (target.closest('.sel-rotate')) return this.startSelTransform(e, 'rotate');
      const handle = target.closest('.sel-handle');
      if (handle) return this.startSelTransform(e, 'scale', handle.dataset.corner);
      if (this.selContains(e, 8)) return this.startSelTransform(e, 'move');
    }
    // lasso: grabbing a text box by its frame moves it (inside the box a new
    // lasso can still start – a recognised page is full of text boxes)
    if (tool === 'lasso' && !textArea) {
      const tb = this.textFrameAt(e);
      if (tb) {
        if (this.sel) this.clearSelection();
        this.select(tb.index, tb.pageId, new Set(), new Set([tb.id]), new Set());
        if (this.sel) return this.startSelTransform(e, 'move');
      }
    }
    if (this.sel) this.clearSelection();
    this.textSel.clear();
    if (tool === 'laser') { e.preventDefault(); return this.laser.down(e); }

    const hit = this.viewer.hit(e.clientX, e.clientY);
    if (!hit) return;
    const view = this.viewer.view(hit.index);
    if (!view) return;
    e.preventDefault();
    this.viewer.scroller.focus({ preventScroll: true });

    switch (tool) {
      case 'select': return this.startSelect(e, hit, view);
      case 'pen': case 'hl': return this.startStroke(e, hit, view, tool);
      case 'eraser': this.startErase(e, hit, view); if (barrel && this.cur) this.cur.viaButton = true; return;
      case 'lasso': return this.startLasso(e, hit, view, textArea);
      case 'shape': return this.startShape(e, hit, view);
      case 'text': return this.placeText(hit, e.clientX, e.clientY);
    }
  }

  // remember what the pen can do (pressure? last use?) for the pen button
  notePen(e) {
    if (e.pointerType !== 'pen') return;
    this.lastPenAt = performance.now();
    if (e.pressure > 0 && e.pressure < 1 && e.pressure !== 0.5) this.penHasPressure = true;
  }

  onMove(e) {
    this.notePen(e);
    if (e.pointerType === 'touch') {
      if (this.touches.has(e.pointerId)) this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pinch) { if (this.pinch.ids.includes(e.pointerId)) this.pinchMove(); return; }
    }
    if (this.tool === 'laser' && (e.pointerType === 'touch'
      ? (this.laser.active && this.laser.pointerId === e.pointerId)
      : (!this.laser.active || this.laser.pointerId === e.pointerId))) this.laser.move(e);
    const hit = this.viewer.hit(e.clientX, e.clientY);
    if (hit) this.lastPointer = { index: hit.index, x: hit.x, y: hit.y };
    if (hit && !this.cur && (this.tool === 'select' || this.tool === 'hl')) peekLayout(this.editor, hit.page); // ready before the click
    if (!this.cur && (this.tool === 'select' || this.tool === 'hl')) {
      // I-beam cursor over selectable PDF text
      let over = false;
      if (hit && this.tool === 'select') { const lay = peekLayout(this.editor, hit.page); over = !!(lay && charAt(lay, hit.x, hit.y)); }
      this.viewer.scroller.classList.toggle('over-text', over);
    }
    const showEraser = e.pointerType === 'touch'
      ? (this.cur && this.cur.kind === 'erase' && this.cur.pointerId === e.pointerId)
      : ((!this.cur || this.cur.pointerId === e.pointerId) && (this.tool === 'eraser' || (this.cur && this.cur.kind === 'erase') || (e.pointerType === 'pen' && penButton(e))));
    if (showEraser) this.moveEraserCursor(e);
    else if (e.pointerType === 'pen' && this.eraserCursor.isConnected && this.tool !== 'eraser') this.eraserCursor.remove();
    if (e.pointerType === 'pen' && this.penButtonSwitch(e)) return;
    const c = this.cur;
    if (!c || c.pointerId !== e.pointerId) return;
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    switch (c.kind) {
      case 'pan': {
        const s = this.viewer.scroller;
        const want = c.st - (e.clientY - c.y);
        s.scrollLeft = c.sl - (e.clientX - c.x);
        s.scrollTop = want;
        // Pulling past the end with the hand (or a finger) adds a page, like scrolling on.
        if (!this.editor.readOnly && want > s.scrollHeight - s.clientHeight + 4) this.viewer.pullPastEnd();
        else this.viewer.resetOverscroll();
        break;
      }
      case 'stroke': for (const ev of events.length ? events : [e]) this.addPoint(ev); this.requestLive(); break;
      case 'pageTap': case 'textTap':
        if (Math.hypot(e.clientX - c.x, e.clientY - c.y) >= 8) c.moved = true;
        break;
      case 'erase': for (const ev of events.length ? events : [e]) this.eraseTo(ev); break;
      case 'lasso': this.lassoTo(e); break;
      case 'band': this.bandTo(e); break;
      case 'ptext': { const [x, y] = this.pagePoint(c, e); this.textSel.move(x, y); break; }
      case 'shape': this.shapeTo(e); break;
      case 'seltransform': this.selTransformTo(e); break;
    }
  }

  onUp(e, cancelled = false) {
    if (this.laser.active && this.laser.pointerId === e.pointerId) this.laser.up(e, cancelled);
    if (e.pointerType === 'touch' && this.touches.delete(e.pointerId) && this.pinch) {
      // One finger of the pinch lifted: the pinch ends; the other finger
      // does nothing until it lifts too.
      if (this.pinch.ids.includes(e.pointerId)) this.pinch = null;
      return;
    }
    const c = this.cur;
    if (!c || c.pointerId !== e.pointerId) return;
    this.cur = null;
    if (!c.keepCapture) this.release(e.pointerId);
    switch (c.kind) {
      case 'pan': this.viewer.scroller.classList.remove('panning'); this.viewer.resetOverscroll(); break;
      case 'stroke': this.endStroke(c, cancelled); break;
      case 'pageTap':
        if (!cancelled && !c.moved && Math.hypot(e.clientX - c.x, e.clientY - c.y) < 8 &&
            c.button.contains(document.elementFromPoint(e.clientX, e.clientY))) c.button.click();
        break;
      case 'textTap':
        if (!cancelled && !c.moved && this.tool === 'text' && Math.hypot(e.clientX - c.x, e.clientY - c.y) < 8) {
          if (this.editor.textEdit) {
            this.editor.finishEditing(true);
            this.viewer.scroller.focus({ preventScroll: true });
          } else {
            this.editor.finishEditing();
            if (this.sel) this.clearSelection();
            this.textSel.clear();
            this.placeText(c.hit, c.x, c.y);
          }
        }
        break;
      case 'erase': this.endErase(c, cancelled); break;
      case 'lasso': this.endLasso(c, cancelled); break;
      case 'band': this.endBand(c, cancelled); break;
      case 'ptext':
        if (c.hl && !cancelled && Math.hypot(e.clientX - c.from[0], e.clientY - c.from[1]) < 4) {
          // a click on a highlight: select it (to move, recolour or delete it)
          this.textSel.clear();
          this.select(c.hit.index, c.hit.page.id, new Set([c.hl.id]), new Set(), new Set());
        } else if (!cancelled) this.textSel.end(e); else this.textSel.clear();
        break;
      case 'shape': this.endShape(c, cancelled); break;
      case 'seltransform': this.endSelTransform(c, cancelled); break;
    }
  }

  // Pen side button / eraser end = eraser for as long as it is held, also
  // when pressed or released in the middle of a line; then back to the pen.
  penButtonSwitch(e) {
    const held = penButton(e);
    // Pens without pressure (no Windows Ink) report 0 even on the paper: then
    // "button held" has to count as touching, otherwise erasing stops at once.
    const touching = e.pressure > 0 || !!(e.buttons & 1) || !!(e.buttons & 32) || (held && !this.penHasPressure);
    const c = this.cur;
    if (!held && this.penButtonHeld === e.pointerId && !c) this.penButtonHeld = null;
    if (!c && held && touching && this.penButtonHeld === e.pointerId) {
      // button was pressed while hovering, now the pen touches: erase
      const hit = this.viewer.hit(e.clientX, e.clientY);
      const view = hit && this.viewer.view(hit.index);
      if (!view) return true;
      if (this.sel) this.clearSelection();
      this.startErase(e, hit, view);
      this.cur.viaButton = true;
      return true;
    }
    if (!c || c.pointerId !== e.pointerId) return false;
    if (c.kind === 'erase' && c.viaButton && !touching) { this.onUp(e); this.penButtonHeld = held ? e.pointerId : null; return true; }
    const drawing = c.kind === 'stroke';
    if ((drawing && held) || (c.kind === 'erase' && c.viaButton && !held && touching && ['pen', 'hl'].includes(this.tool))) {
      this.onUp(e); // finish what was being done …
      const hit = this.viewer.hit(e.clientX, e.clientY);
      const view = hit && this.viewer.view(hit.index);
      if (!view) return true;
      if (held) { this.startErase(e, hit, view); this.cur.viaButton = true; } // … and continue with the other one
      else this.startStroke(e, hit, view, this.tool);
      return true;
    }
    return false;
  }

  capture(e) {
    try { this.viewer.scroller.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  }

  release(pointerId) {
    try { this.viewer.scroller.releasePointerCapture(pointerId); } catch { /* ignore */ }
  }

  pagePoint(c, ev) {
    const r = c.rect;
    return [(ev.clientX - r.left) / this.viewer.zoom, (ev.clientY - r.top) / this.viewer.zoom];
  }

  // ---------- fingers: two-finger pinch zoom / pan ----------
  // Returns true when the finger is handled here (the second finger starts a
  // pinch); one finger goes on to the usual handling (pan, or draw with
  // Settings → "Draw with finger").
  touchDown(e) {
    const c = this.cur;
    // A pen or mouse in progress (including a pen/mouse laser) is never disturbed by palms.
    if ((c && c.pointerType !== 'touch') || (this.laser.active && this.laser.pointerType !== 'touch')) {
      e.preventDefault();
      return true;
    }
    if (e.isPrimary) { this.touches.clear(); this.endPinch(); } // first finger of a new touch: forget stale ones
    // A third finger during a pinch is ignored.
    if (this.pinch || this.touches.size >= 2) { e.preventDefault(); return true; }
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.touches.size < 2) return false;
    e.preventDefault();
    // A second finger while one finger draws (or uses the laser): drop it and pinch.
    if (c) this.cancelGesture(c, true);
    if (this.laser.active) this.laser.up(null, true, true);
    const ids = [...this.touches.keys()];
    const [a, b] = ids.map((id) => this.touches.get(id));
    const state = pinchStart(a, b, this.viewer.zoom);
    this.pinch = { ids, state, anchor: this.viewer.anchorAt(state.mid.x, state.mid.y) };
    for (const id of ids) this.capture({ pointerId: id });
    return true;
  }

  endPinch() {
    if (!this.pinch) return;
    const { ids } = this.pinch;
    this.pinch = null;
    for (const id of ids) this.release(id);
  }

  pinchMove() {
    const p = this.pinch;
    const [a, b] = p.ids.map((id) => this.touches.get(id));
    const step = pinchStep(p.state, a, b, { min: MIN_ZOOM, max: MAX_ZOOM });
    p.state = step.state;
    this.viewer.pinchTo(step.zoom, p.anchor, step.mid.x, step.mid.y);
  }

  // Cancel a touch gesture while keeping its contact available for the pinch.
  cancelGesture(c, keepCapture = false) {
    c.keepCapture = keepCapture;
    this.onUp({ pointerId: c.pointerId }, true);
  }

  // ---------- panning ----------
  startPan(e) {
    e.preventDefault();
    const s = this.viewer.scroller;
    this.cur = { kind: 'pan', pointerId: e.pointerId, pointerType: e.pointerType, x: e.clientX, y: e.clientY, sl: s.scrollLeft, st: s.scrollTop };
    s.classList.add('panning');
    this.capture(e);
  }

  // ---------- object hit testing (select tool) ----------
  objectAt(pageId, x, y) {
    const d = this.editor.pageData(pageId);
    const tol = 6 / this.viewer.zoom;
    const hitObj = ({ kind, obj }) => {
      const b = kind === 'text' ? textBBox(obj) : itemBBox(obj);
      const t = kind === 'text' ? tol : 0;
      if (!(x >= b[0] - t && x <= b[2] + t && y >= b[1] - t && y <= b[3] + t)) return false;
      // Pictures: only where they are not transparent (clicks go through to what is behind).
      return kind !== 'item' || obj.type !== 'img' || this.editor.imageHit(obj, x, y, tol);
    };
    // Top to bottom: front objects, ink, back objects.
    const front = stacked(d, 'f');
    for (let i = front.length - 1; i >= 0; i--) if (hitObj(front[i])) return { kind: front[i].kind, id: front[i].obj.id };
    let best = null;
    for (let i = d.strokes.length - 1; i >= 0; i--) {
      const st = d.strokes[i];
      const b = strokeBBox(st);
      if (x < b[0] - tol || x > b[2] + tol || y < b[1] - tol || y > b[3] + tol) continue;
      const dist = distToStroke(st, x, y) - st.s / 2;
      if (dist <= tol && (!best || dist < best.dist)) best = { kind: 'stroke', id: st.id, dist };
    }
    if (best) return best;
    const back = stacked(d, 'b');
    for (let i = back.length - 1; i >= 0; i--) if (hitObj(back[i])) return { kind: back[i].kind, id: back[i].obj.id };
    return null;
  }

  startSelect(e, hit, view) {
    let obj = this.objectAt(hit.page.id, hit.x, hit.y);
    // A highlight over printed text: dragging selects the text (as in any PDF
    // reader); a click without moving selects the highlight itself.
    let hl = null;
    if (obj && obj.kind === 'stroke') {
      const st = this.editor.pageData(hit.page.id).strokes.find((s) => s.id === obj.id);
      if (st && st.t === 'hl') { hl = obj; obj = null; }
    }
    if (obj) {
      const ids = { stroke: new Set(), text: new Set(), item: new Set() };
      ids[obj.kind].add(obj.id);
      this.select(hit.index, hit.page.id, ids.stroke, ids.text, ids.item);
      if (this.sel) this.startSelTransform(e, 'move');
      return;
    }
    // On printed PDF text: select the text (copy / highlight / underline).
    if (this.textSel.start(e, hit, view)) {
      this.cur = { kind: 'ptext', pointerId: e.pointerId, pointerType: e.pointerType, rect: this.viewer.pageClientRect(hit.index), hl, hit, from: [e.clientX, e.clientY] };
      this.capture(e);
      return;
    }
    if (hl) {
      this.select(hit.index, hit.page.id, new Set([hl.id]), new Set(), new Set());
      if (this.sel) this.startSelTransform(e, 'move');
      return;
    }
    // Empty spot: rubber-band selection.
    const band = h('div', { class: 'band-rect' });
    view.overlay.append(band);
    this.cur = { kind: 'band', pointerId: e.pointerId, pointerType: e.pointerType, view, index: hit.index, pageId: hit.page.id, rect: this.viewer.pageClientRect(hit.index), start: [hit.x, hit.y], end: [hit.x, hit.y], band };
    this.capture(e);
  }

  bandTo(e) {
    const c = this.cur;
    c.end = this.pagePoint(c, e);
    const z = this.viewer.zoom;
    const [x0, y0] = c.start, [x1, y1] = c.end;
    Object.assign(c.band.style, {
      left: (Math.min(x0, x1) - c.view.ox) * z + 'px', top: (Math.min(y0, y1) - c.view.oy) * z + 'px',
      width: Math.abs(x1 - x0) * z + 'px', height: Math.abs(y1 - y0) * z + 'px',
    });
  }

  endBand(c, cancelled) {
    c.band.remove();
    if (cancelled) return;
    const [x0, y0] = c.start, [x1, y1] = c.end;
    const r = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
    if (r[2] - r[0] < 2 && r[3] - r[1] < 2) return;
    const d = this.editor.pageData(c.pageId);
    const poly = [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]];
    const strokeIds = new Set(d.strokes.filter((st) => rectsIntersect(strokeBBox(st), r) && strokeInLasso(st, poly)).map((s) => s.id));
    const textIds = new Set(d.texts.filter((t) => rectsIntersect(textBBox(t), r)).map((t) => t.id));
    const itemIds = new Set(d.items.filter((it) => rectsIntersect(itemBBox(it), r)).map((it) => it.id));
    this.select(c.index, c.pageId, strokeIds, textIds, itemIds);
  }

  // The table cell under a screen point (the selection frame may lie on top).
  cellAt(x, y) {
    for (const el of document.elementsFromPoint(x, y)) {
      const td = el.closest && el.closest('td[data-r]');
      if (td) return td;
    }
    return null;
  }

  onDoubleClick(e) {
    if (this.editor.readOnly) return;
    // (with the lasso too: right after "Text area" the text is edited by a double-click)
    if (this.tool !== 'select' && this.tool !== 'lasso') return;
    const hit = this.viewer.hit(e.clientX, e.clientY);
    if (!hit) return;
    const cell = this.cellAt(e.clientX, e.clientY);
    const obj = this.objectAt(hit.page.id, hit.x, hit.y);
    if (!obj) return;
    if (obj.kind === 'text') {
      this.clearSelection();
      this.editor.editText(hit.page.id, obj.id, { x: e.clientX, y: e.clientY });
    } else if (obj.kind === 'item' && cell) {
      this.clearSelection();
      this.editor.editCell(hit.page.id, obj.id, +cell.dataset.r, +cell.dataset.c);
    }
  }

  // ---------- pen / highlighter ----------
  startStroke(e, hit, view, tool) {
    if (this.editor.liveInk) this.editor.liveInk.writing();
    const opts = tool === 'hl' ? this.state.hl : this.state.pen;
    const st = { id: uid(), t: tool === 'hl' ? 'hl' : 'pen', c: opts.color, s: opts.size, p: [], pf: 1 };
    if (tool === 'pen' && opts.style && opts.style !== 'ball') st.ps = opts.style;
    if (tool === 'hl' && opts.round) st.rd = 1;
    const live = view.makeRegionCanvas('live-canvas');
    if (tool === 'hl') live.canvas.style.mixBlendMode = view.highlighterBlend() || 'multiply';
    this.cur = {
      kind: 'stroke', pointerId: e.pointerId, pointerType: e.pointerType, view, index: hit.index, pageId: hit.page.id, st, live,
      rect: this.viewer.pageClientRect(hit.index), isPen: e.pointerType === 'pen',
      straight: tool === 'hl' && (this.state.hl.straight || e.shiftKey), holdAnchor: [e.clientX, e.clientY], snapped: false,
      speed: new SpeedPressure(),
      // pen jitter filter (a mouse doesn't shake; "Smooth my handwriting" filters it too)
      filter: (tool === 'hl' && (this.state.hl.straight || e.shiftKey)) || (tool !== 'hl' && e.pointerType !== 'pen' && !this.editor.settings.smoothInk)
        ? null : new PenFilter(tool === 'hl' || this.editor.settings.smoothInk ? 1 : 0.5),
    };
    this.capture(e);
    this.addPoint(e);
    this.armHold(e);
    this.requestLive();
  }

  addPoint(ev) {
    const c = this.cur;
    if (!c || c.snapped) return;
    this.notePen(ev);
    // filtered pen position (removes jitter, keeps curls – see pen-filter.js)
    const [fx, fy] = c.filter ? c.filter.push(ev.clientX, ev.clientY, ev.timeStamp) : [ev.clientX, ev.clientY];
    if (c.filter) {
      c.rawEnd = this.pagePoint(c, ev); // the string trails the pen a little: the line ends where the pen lifts
      (c.rawPts ||= []).push(c.rawEnd[0], c.rawEnd[1], 0.5); // unsmoothed, for scribble detection
    }
    const [x, y] = this.pagePoint(c, { clientX: fx, clientY: fy });
    const ts = ev.timeStamp || performance.now();
    let pr;
    if (c.straight) {
      pr = 0.5;
    } else if (c.isPen && this.penHasPressure) {
      let raw = ev.pressure === 0 ? 0.5 : Math.max(0.05, Math.min(1, ev.pressure));
      // Tablet pressure is noisy: smooth it a little so the width doesn't flicker.
      raw = c.prSmooth = c.prSmooth == null ? raw : c.prSmooth + 0.4 * (raw - c.prSmooth);
      // Combine real pen pressure (mostly) with smoothed pointer speed (a little).
      pr = c.speed.push(ev.clientX, ev.clientY, ts, raw);
      // Lifting the pen: tablets report the pressure falling to nothing over the
      // last few points – that made a thin tail. The width may only fall slowly.
      if (c.prFloor != null) pr = Math.max(pr, c.prFloor);
      c.prFloor = pr * 0.9;
    } else {
      // No real pressure (mouse, touch, or constant-0.5 pen): simulate from smoothed speed.
      pr = c.speed.push(ev.clientX, ev.clientY, ts, null);
    }
    const p = c.st.p;
    if (c.straight && p.length >= 6) p.length = 3;
    const n = p.length;
    if (n >= 3 && !c.straight) {
      // points closer than ~1 screen pixel only add jitter to the tip's direction
      const dx = x - p[n - 3], dy = y - p[n - 2];
      if (dx * dx + dy * dy < (1 / this.viewer.zoom) ** 2) return;
    }
    p.push(round2(x), round2(y), Math.round(pr * 1000) / 1000);
    if (Math.hypot(ev.clientX - c.holdAnchor[0], ev.clientY - c.holdAnchor[1]) > 4) {
      c.holdAnchor = [ev.clientX, ev.clientY];
      this.armHold(ev);
    }
  }

  armHold() {
    const c = this.cur;
    clearTimeout(this.holdTimer);
    if (!c || c.kind !== 'stroke' || c.st.t !== 'pen' || !this.editor.settings.shapeHold) return;
    this.holdTimer = setTimeout(() => {
      if (this.cur !== c || c.snapped) return;
      const pts = [];
      for (let i = 0; i < c.st.p.length; i += 3) pts.push([c.st.p[i], c.st.p[i + 1]]);
      const r = recognizeShape(pts);
      if (!r) return;
      c.snapped = true;
      c.st.sh = 1;
      c.st.shape = r.type; // which shape it was recognised as
      // the pen type (pencil, neon, brush …), colour and width are kept
      c.st.p = r.points.flatMap(([x, y]) => [round2(x), round2(y), 0.5]);
      this.requestLive();
    }, HOLD_MS);
  }

  // Freehand strokes always carry pressure values (real+speed or speed-simulated);
  // only straight highlighter lines and snapped shapes stay uniform (np: 1).
  pressureRule(c) {
    // sp: the width follows speed / pressure (lines from before it keep their old look)
    if (c.straight || c.snapped) { c.st.np = 1; delete c.st.sp; } else { delete c.st.np; c.st.sp = 1; }
  }

  requestLive() {
    if (this._liveRaf) return;
    this._liveRaf = requestAnimationFrame(() => {
      this._liveRaf = 0;
      const c = this.cur;
      if (!c) return;
      if (c.kind === 'stroke') {
        this.pressureRule(c);
        if (c.st.t === 'hl') c.live.canvas.style.mixBlendMode = c.view.highlighterBlend() || 'multiply';
        drawLive(c.live.ctx, c.st, c.live.scale, c.live.rect, true, (color) => c.view.inkColor(color));
      } else if (c.kind === 'shape') {
        c.live.ctx.setTransform(1, 0, 0, 1, 0, 0);
        c.live.ctx.clearRect(0, 0, c.live.canvas.width, c.live.canvas.height);
        for (const st of c.strokes) drawLive(c.live.ctx, st, c.live.scale, c.live.rect, false, (color) => c.view.inkColor(color));
      }
    });
  }

  endStroke(c, cancelled) {
    clearTimeout(this.holdTimer);
    releaseCanvas(c.live.canvas);
    if (cancelled && (c.pointerType === 'touch' || c.st.p.length < 9)) return;
    const st = c.st;
    if (c.rawEnd && st.t !== 'hl' && !c.snapped && !c.straight && st.p.length >= 3) {
      const n = st.p.length, [x, y] = c.rawEnd;
      if (Math.hypot(x - st.p[n - 3], y - st.p[n - 2]) > 0.3 / this.viewer.zoom) st.p.push(round2(x), round2(y), st.p[n - 1]);
    }
    this.pressureRule(c);
    if (st.p.length === 3) st.p.push(st.p[0] + 0.01, st.p[1] + (st.t === 'hl' ? 0 : 0.01), st.p[2]); // a dot
    // Highlighter over printed PDF text: snap to the text lines (like GoodNotes)
    if (st.t === 'hl' && this.state.hl.snap) {
      const page = this.viewer.pages[c.index];
      const layout = peekLayout(this.editor, page);
      const n = st.p.length;
      const a = charAt(layout, st.p[0], st.p[1], true, 0.6), b = charAt(layout, st.p[n - 3], st.p[n - 2], true, 0.6);
      // only a mark along the text: both ends on a text line, mostly horizontal
      const along = Math.abs(st.p[n - 3] - st.p[0]) > 2 * Math.abs(st.p[n - 2] - st.p[1]);
      if (a && b && along) {
        const span = spanBetween(layout, a, b);
        if (span.rects.length) {
          const strokes = highlightStrokes(span.rects, st.c, uid);
          const before = this.editor.pageData(c.pageId);
          this.editor.commit(c.pageId, before, { ...before, strokes: before.strokes.concat(strokes) });
          this.editor.rememberPen('hl');
          return;
        }
      }
    }
    if (c.straight && st.p.length === 6) {
      const [a, b] = snapAngle([st.p[0], st.p[1]], [st.p[3], st.p[4]]);
      st.p = [round2(a[0]), round2(a[1]), 0.5, round2(b[0]), round2(b[1]), 0.5];
    }
    // Scribble over ink to erase it (Settings → "Scribble to erase")
    if (st.t === 'pen' && !st.sh && this.editor.settings.scribbleErase !== false && isScribble(c.rawPts ? { ...st, p: c.rawPts } : st)) {
      const data = this.editor.pageData(c.pageId);
      const p = st.p, r = Math.max(st.s, 2) / 2;
      // only ink the scribble really covers: touched, and its middle lies
      // inside the scribbled area (a long line merely crossed stays)
      const sb = strokeBBox(st), padX = (sb[2] - sb[0]) * 0.2, padY = (sb[3] - sb[1]) * 0.2;
      // most of it must lie inside the scribbled area (hatching inside a
      // drawing, or shading next to it, doesn't delete the drawing)
      const covered = (b) => {
        const ix = Math.max(0, Math.min(b[2], sb[2] + padX) - Math.max(b[0], sb[0] - padX));
        const iy = Math.max(0, Math.min(b[3], sb[3] + padY) - Math.max(b[1], sb[1] - padY));
        return (ix * iy) / Math.max(1e-6, (b[2] - b[0]) * (b[3] - b[1])) >= 0.7;
      };
      const hit = new Set(data.strokes.filter((o) => {
        if (!covered(strokeBBox(o))) return false;
        for (let i = 0; i + 3 < p.length; i += 3) if (strokeHit(o, p[i], p[i + 1], p[i + 3], p[i + 4], r)) return true;
        return false;
      }).map((o) => o.id));
      // Settings → "Scribbling also erases text": text boxes scribbled over
      const textHit = new Set(!this.editor.settings.scribbleText ? [] : data.texts.filter((t) => {
        const b = textBBox(t);
        if (!covered(b)) return false;
        for (let i = 0; i < p.length; i += 3) if (p[i] >= b[0] && p[i] <= b[2] && p[i + 1] >= b[1] && p[i + 1] <= b[3]) return true;
        return false;
      }).map((t) => t.id));
      if (hit.size || textHit.size) {
        this.editor.commit(c.pageId, data, { ...data, strokes: data.strokes.filter((o) => !hit.has(o.id)), texts: data.texts.filter((t) => !textHit.has(t.id)) });
        this.editor.toast(`Erased by scribbling – Ctrl+Z brings it back`);
        return;
      }
    }
    this.editor.addStroke(c.pageId, { ...st, p: st.p.slice() });
    this.editor.rememberPen(st.t === 'hl' ? 'hl' : 'pen');
  }

  // ---------- shapes tool (drag) ----------
  startShape(e, hit, view) {
    this.cur = {
      kind: 'shape', pointerId: e.pointerId, pointerType: e.pointerType, view, index: hit.index, pageId: hit.page.id, strokes: [],
      live: view.makeRegionCanvas('live-canvas'), rect: this.viewer.pageClientRect(hit.index), start: [hit.x, hit.y],
    };
    this.capture(e);
  }

  shapeTo(e) {
    const c = this.cur;
    let [x, y] = this.pagePoint(c, e);
    const [x0, y0] = c.start;
    const kind = this.state.shape.kind;
    let polys;
    if (LINE_SHAPES.includes(kind)) {
      let b = [x, y];
      if (!e.altKey) b = snapAngle([x0, y0], [x, y])[1]; // snaps to 0°/45°/90° within 6°; hold Alt for free angles
      polys = shapeStrokes(kind, [[x0, y0], b]);
    } else {
      if (e.shiftKey) { const d = Math.max(Math.abs(x - x0), Math.abs(y - y0)); x = x0 + Math.sign(x - x0 || 1) * d; y = y0 + Math.sign(y - y0 || 1) * d; }
      const box = [Math.min(x0, x), Math.min(y0, y), Math.max(x0, x), Math.max(y0, y)];
      polys = kind === 'ellipse'
        ? shapeStrokes('ellipse', [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2, (box[2] - box[0]) / 2, (box[3] - box[1]) / 2])
        : shapeStrokes(kind, box);
    }
    const opts = this.state.pen;
    const fill = this.state.shape.fill;
    c.strokes = polys.map((pts, k) => ({
      id: c.strokes[k] ? c.strokes[k].id : uid(), t: 'pen', c: opts.color, s: opts.size, sh: 1, np: 1, ...(opts.style && opts.style !== 'ball' ? { ps: opts.style } : {}),
      p: pts.flatMap(([px, py]) => [round2(px), round2(py), 0.5]),
      ...(fill ? { f: fill } : {}), // only drawn when the shape is closed
    }));
    this.requestLive();
  }

  endShape(c, cancelled) {
    releaseCanvas(c.live.canvas);
    if (cancelled || !c.strokes.length) return;
    let b = null;
    for (const st of c.strokes) b = unionBox(b, strokeBBox(st));
    if (b[2] - b[0] < 3 && b[3] - b[1] < 3) return;
    this.editor.addStrokes(c.pageId, c.strokes.map((st) => ({ ...st, p: st.p.slice() })));
  }

  // ---------- eraser ----------
  eraserRadius() { return this.state.eraser.size / 2 / this.viewer.zoom; }

  moveEraserCursor(e) {
    const d = this.state.eraser.size;
    const s = this.eraserCursor.style;
    s.width = s.height = d + 'px';
    s.left = e.clientX - d / 2 + 'px';
    s.top = e.clientY - d / 2 + 'px';
    if (!this.eraserCursor.isConnected) document.body.append(this.eraserCursor);
  }

  startErase(e, hit, view) {
    this.cur = {
      kind: 'erase', pointerId: e.pointerId, pointerType: e.pointerType, view, index: hit.index, pageId: hit.page.id,
      rect: this.viewer.pageClientRect(hit.index), last: [hit.x, hit.y], ink: new Map(), objects: new Set(),
    };
    this.capture(e);
    this.moveEraserCursor(e);
    this.eraseTo(e);
  }

  eraseTo(ev) {
    const c = this.cur;
    const [x, y] = this.pagePoint(c, ev);
    const [lx, ly] = c.last;
    c.last = [x, y];
    const r = this.eraserRadius();
    const { mode, hlOnly, exact, objects } = this.state.eraser;
    const data = this.editor.pageData(c.pageId);
    const eraseStroke = (st) => {
      if (mode === 'stroke') return strokeHit(st, lx, ly, x, y, r) ? [] : null;
      const pieces = eraseFromStroke(st, lx, ly, x, y, r, !!exact);
      return pieces && pieces.map((pc) => {
        const n = { ...st, id: uid(), p: pc.p.map(round2) };
        const k = mapCuts(pc.k, (px, py) => [px, py]);
        if (k) n.k = k; else delete n.k;
        return n;
      });
    };
    let inkChanged = false;
    for (const st of data.strokes) {
      if (hlOnly && st.t !== 'hl') continue;
      const parts = c.ink.get(st);
      let cut = false;
      const remaining = parts
        ? parts.flatMap((part) => {
          const next = eraseStroke(part);
          if (!next) return [part];
          cut = true;
          return next;
        })
        : eraseStroke(st);
      if (parts ? cut : remaining) {
        c.ink.set(st, remaining);
        inkChanged = true;
      }
    }
    if (inkChanged) this.editor.redrawPageInk(c.pageId, 'frame');
    // Option: the eraser also removes text boxes and pictures it touches.
    if (objects && !hlOnly) {
      const count = c.objects.size;
      const touches = (b) => segTouchesRect(lx, ly, x, y, r, b);
      for (const t of data.texts) if (touches(textBBox(t))) c.objects.add(t);
      for (const it of data.items) if (touches(itemBBox(it))) c.objects.add(it);
      const view = c.objects.size > count && this.viewer.viewById(c.pageId);
      if (view) this.editor.renderObjects(view);
    }
  }

  // Match the exact objects seen by the eraser so a newer edit still wins.
  erasePreview(pageId, data, c = this.cur) {
    if (c?.kind !== 'erase' || c.pageId !== pageId || (!c.ink.size && !c.objects.size)) return data;
    return {
      ...data,
      strokes: c.ink.size ? data.strokes.flatMap((st) => c.ink.get(st) || [st]) : data.strokes,
      texts: c.objects.size ? data.texts.filter((t) => !c.objects.has(t)) : data.texts,
      items: c.objects.size ? data.items.filter((it) => !c.objects.has(it)) : data.items,
    };
  }

  endErase(c, cancelled) {
    if (c.pointerType === 'touch') this.eraserCursor.remove();
    if (!c.ink.size && !c.objects.size) return;
    const before = this.editor.pageData(c.pageId);
    // a lost pen/mouse capture (window blur, driver hiccup) keeps the erase, as before; only touch cancels
    if ((!cancelled || c.pointerType !== 'touch') && (before.strokes.some((st) => c.ink.has(st)) ||
        before.texts.some((t) => c.objects.has(t)) || before.items.some((it) => c.objects.has(it)))) {
      this.editor.commit(c.pageId, before, this.erasePreview(c.pageId, before, c));
    } else {
      this.viewer.invalidateInk(c.pageId);
      const view = this.viewer.viewById(c.pageId);
      if (view && c.objects.size) this.editor.renderObjects(view);
    }
  }

  // ---------- lasso ----------
  startLasso(e, hit, view, textArea) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'lasso-svg');
    svg.setAttribute('viewBox', `${view.ox} ${view.oy} ${view.page.w} ${view.page.h}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    svg.append(poly);
    view.overlay.append(svg);
    this.cur = {
      kind: 'lasso', pointerId: e.pointerId, pointerType: e.pointerType, view, index: hit.index, pageId: hit.page.id,
      rect: this.viewer.pageClientRect(hit.index), pts: [[hit.x, hit.y]], svg, poly,
      textArea,
    };
    if (this.cur.textArea) svg.classList.add('text-area');
    this.capture(e);
  }

  lassoTo(e) {
    const c = this.cur;
    const p = this.pagePoint(c, e);
    if (c.textArea) {
      const [x0, y0] = c.pts[0];
      c.end = p;
      c.poly.setAttribute('points', [[x0, y0], [p[0], y0], p, [x0, p[1]]].map((q) => q.join(',')).join(' '));
      return;
    }
    const last = c.pts[c.pts.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 1.5 / this.viewer.zoom) return;
    c.pts.push(p);
    c.poly.setAttribute('points', c.pts.map((q) => q.join(',')).join(' '));
  }

  endLasso(c, cancelled) {
    c.svg.remove();
    if (cancelled) return;
    if (c.textArea) {
      if (!c.end) return;
      const [x0, y0] = c.pts[0], [x1, y1] = c.end;
      if (Math.abs(x1 - x0) < 4 || Math.abs(y1 - y0) < 4) return;
      const r = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
      this.editor.makePageEditable(c.index, { poly: [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]] });
      return;
    }
    if (c.pts.length < 3) return;
    const data = this.editor.pageData(c.pageId);
    const centerIn = (b) => pointInPolygon((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, c.pts);
    const strokeIds = new Set(data.strokes.filter((st) => strokeInLasso(st, c.pts)).map((st) => st.id));
    const textIds = new Set(data.texts.filter((t) => centerIn(textBBox(t))).map((t) => t.id));
    const itemIds = new Set(data.items.filter((it) => centerIn(itemBBox(it))).map((it) => it.id));
    this.select(c.index, c.pageId, strokeIds, textIds, itemIds);
  }

  // ---------- selection ----------
  select(index, pageId, strokeIds, textIds, itemIds = new Set()) {
    this.clearSelection(true);
    const view = this.viewer.view(index);
    if (!view) return;
    const data = this.editor.pageData(pageId);
    // Grouped objects are always selected together.
    const groups = new Set();
    for (const [list, ids] of [[data.strokes, strokeIds], [data.texts, textIds], [data.items, itemIds]]) {
      for (const o of list) if (o.g && ids.has(o.id)) groups.add(o.g);
    }
    if (groups.size) {
      strokeIds = new Set(strokeIds); textIds = new Set(textIds); itemIds = new Set(itemIds);
      for (const [list, ids] of [[data.strokes, strokeIds], [data.texts, textIds], [data.items, itemIds]]) {
        for (const o of list) if (o.g && groups.has(o.g)) ids.add(o.id);
      }
    }
    const strokes = data.strokes.filter((s) => strokeIds.has(s.id));
    const texts = data.texts.filter((t) => textIds.has(t.id));
    const items = data.items.filter((it) => itemIds.has(it.id));
    if (!strokes.length && !texts.length && !items.length) { this.editor.onSelectionChange(false); return; }
    let b = null;
    for (const st of strokes) b = unionBox(b, strokeBBox(st));
    for (const t of texts) b = unionBox(b, textBBox(t));
    for (const it of items) b = unionBox(b, itemBBox(it));

    // Selected strokes are drawn on their own canvas so moving/scaling is just a CSS transform.
    view.inkSkip = strokeIds;
    view.drawInk(true);
    const highlighter = strokes.some((st) => st.t === 'hl') ? view.makeRegionCanvas('sel-canvas') : null;
    const reg = view.makeRegionCanvas('sel-canvas');
    const inkLayers = highlighter ? [highlighter, reg] : [reg];

    const box = h('div', { class: 'sel-box' },
      ...['nw', 'ne', 'sw', 'se'].map((corner) => h('div', { class: `sel-handle ${corner}`, dataset: { corner } })));
    // Anything except tables turns from just outside the bottom-right corner (the square itself resizes)
    if (!items.some((it) => it.type === 'table')) box.append(h('div', { class: 'sel-rotate', title: 'Rotate (snaps to 0°, 90°, 180°, 270°; Shift = 15° steps)', 'aria-label': 'Rotate' }, h('span', { class: 'sel-rotate-ic', html: icon('rotate', 30) })));
    const domEls = [
      ...texts.map((t) => view.el.querySelector(`.textbox-wrap[data-id="${t.id}"]`)),
      ...items.map((it) => view.el.querySelector(`.item[data-id="${it.id}"]`)),
    ].filter(Boolean);
    domEls.forEach((el) => el.classList.add('selected'));
    this.sel = { index, pageId, view, strokeIds, textIds, itemIds, bbox: b, inkLayers, canvasRect: reg.rect, box, bar: null, domEls };
    this.refreshDisplayInk();
    this.sel.bar = this.selectionToolbar();
    // Only text boxes selected: the floating text bar takes over.
    if (texts.length && !strokes.length && !items.length) this.sel.bar.classList.add('hidden');
    view.overlay.append(box, this.sel.bar);
    this.positionSelection();
    this.editor.onSelectionChange(true);
  }

  selectedObjects() {
    const sel = this.sel;
    const d = this.editor.pageData(sel.pageId);
    return {
      strokes: d.strokes.filter((s) => sel.strokeIds.has(s.id)),
      texts: d.texts.filter((t) => sel.textIds.has(t.id)),
      items: d.items.filter((it) => sel.itemIds.has(it.id)),
    };
  }

  selectionToolbar() {
    const btn = (ic, title, fn, cls = '') => h('button', { class: `icon-btn sm ${cls}`, title, html: icon(ic, 18), onclick: (e) => { e.stopPropagation(); fn(e); } });
    const tbtn = (label, title, fn, active) => h('button', { class: `chip sm${active ? ' active' : ''}`, title, onclick: (e) => { e.stopPropagation(); fn(e); } }, label);
    const { strokes, texts, items } = this.selectedObjects();
    const tables = items.filter((it) => it.type === 'table');
    const parts = [
      btn('cut', 'Cut (Ctrl+X)', () => this.cut()),
      btn('copy', 'Copy (Ctrl+C)', () => this.copyAndDeselect()),
      btn('duplicate', 'Duplicate (Ctrl+Shift+D)', () => this.duplicate()),
      btn('trash', 'Delete (Del)', () => this.deleteSelection(), 'danger'),
    ];
    if (strokes.length || texts.length || tables.length) {
      parts.push(h('span', { class: 'sep' }),
        ...this.editor.quickColors().map((c) => h('button', {
          class: 'swatch sm', title: 'Colour', style: { background: c }, onclick: (e) => { e.stopPropagation(); this.restyle({ color: c }); },
        })),
        h('label', { class: 'swatch sm custom', title: 'Other colour' },
          h('input', { type: 'color', onchange: (e) => this.restyle({ color: e.target.value }) })),
        btn('eyedropper', 'Take a colour from the page (I)', () => this.editor.startPicking({ forTool: 'select' })));
    }
    if (strokes.length && !texts.length && !items.length) {
      parts.push(h('span', { class: 'sep' }), btn('minus', 'Thinner', () => this.restyle({ width: 0.8 })), btn('plus', 'Thicker', () => this.restyle({ width: 1.25 })));
    }
    // handwriting → text (Windows' handwriting recognizer or Google)
    if (this.editor.app.hasCap('inkToText') && strokes.some((st) => st.t === 'pen' && !st.sh)) {
      parts.push(h('span', { class: 'sep' }),
        tbtn('Copy as text', 'Recognise the handwriting and copy it as text', () => this.editor.handwritingToText('copy')),
        tbtn('To text', 'Replace the handwriting by a text box', () => this.editor.handwritingToText('convert')));
    }
    const closed = strokes.filter((st) => isClosedShape(st));
    if (closed.length) {
      const cur = closed[0].f || null;
      parts.push(h('span', { class: 'sep' }), h('button', {
        class: 'chip sm fill-chip', title: 'Fill the inside of the shape',
        onclick: (e) => { e.stopPropagation(); this.editor.fillMenu(e.currentTarget, cur, (f) => this.restyle({ fill: f })); },
      }, h('span', { class: 'fill-prev' + (cur ? '' : ' none'), style: cur ? { background: cur } : {} }), 'Fill'));
    }
    if (texts.length || tables.length) {
      const all = [...texts, ...tables];
      const ff = all[0].ff || 'carlito';
      const fontBtn = h('button', { class: 'chip sm font-chip', title: 'Font', style: { fontFamily: fontCss(ff) },
        onclick: (e) => { e.stopPropagation(); this.fontMenu(e.currentTarget); } }, (FONTS[ff] || FONTS.carlito).label);
      const allB = texts.length && texts.every((t) => t.b), allI = texts.length && texts.every((t) => t.i), allU = texts.length && texts.every((t) => t.u);
      parts.push(h('span', { class: 'sep' }), fontBtn,
        btn('minus', 'Smaller text', () => this.restyle({ font: 1 / 1.15 })), btn('plus', 'Larger text', () => this.restyle({ font: 1.15 })));
      if (texts.length) {
        parts.push(
          tbtn(h('b', {}, 'B'), 'Bold (Ctrl+B)', () => this.restyle({ b: !allB }), allB),
          tbtn(h('i', {}, 'I'), 'Italic (Ctrl+I)', () => this.restyle({ i: !allI }), allI),
          tbtn(h('u', {}, 'U'), 'Underline (Ctrl+U)', () => this.restyle({ u: !allU }), allU));
        const allFx = texts.every((t) => t.fx > 0);
        parts.push(tbtn(h('span', { class: 'chip-ic', html: icon('matchDoc', 18) }), allFx ? 'Matched to the document – click for sharp text' : 'Match the document: make the text as soft as the scan around it', () => this.restyle({ fx: !allFx }), allFx));
      }
    }
    if (tables.length === 1 && !strokes.length && !texts.length && items.length === 1) {
      const t = tables[0];
      parts.push(h('span', { class: 'sep' }),
        tbtn('+ Row', 'Add row', () => this.editor.tableOp(this.sel.pageId, t.id, 'addRow')),
        tbtn('+ Col', 'Add column', () => this.editor.tableOp(this.sel.pageId, t.id, 'addCol')),
        tbtn('− Row', 'Remove last row', () => this.editor.tableOp(this.sel.pageId, t.id, 'delRow')),
        tbtn('− Col', 'Remove last column', () => this.editor.tableOp(this.sel.pageId, t.id, 'delCol')),
        tbtn('Header', 'First row as header', () => this.editor.tableOp(this.sel.pageId, t.id, 'header'), t.hdr));
    }
    const pics = items.filter((it) => it.type === 'img');
    if (pics.length === 1 && items.length === 1 && !strokes.length && !texts.length) {
      const it = pics[0];
      const op = h('input', { type: 'range', min: '10', max: '100', step: '5', value: String(Math.round((it.o ?? 1) * 100)), class: 'opacity-range', title: 'Transparency' });
      const pct = h('span', { class: 'opacity-val' }, Math.round((it.o ?? 1) * 100) + '%');
      op.addEventListener('pointerdown', (e) => e.stopPropagation());
      op.addEventListener('input', () => {
        pct.textContent = op.value + '%';
        const img = this.sel && this.sel.domEls[0] && this.sel.domEls[0].querySelector('img');
        if (img) img.style.opacity = String(op.value / 100);
      });
      op.addEventListener('change', () => this.restyleItem(it.id, { o: op.value >= 100 ? undefined : op.value / 100 }));
      parts.push(h('span', { class: 'sep' }),
        h('label', { class: 'opacity-box', title: 'Transparency' }, h('span', { class: 'opacity-ic', html: icon('opacity', 16) }), op, pct),
        ...(this.editor.app.hasCap('bgRemove') ? [h('button', { class: 'chip sm', title: 'Remove the background (works offline)', onclick: (e) => { e.stopPropagation(); this.editor.removePictureBackground(this.sel.pageId, it.id); } }, 'Remove background', this.editor.app.proTag())] : []));
    }
    if (!tables.length) {
      parts.push(h('span', { class: 'sep' }),
        btn('rotateL', 'Rotate left 90°', () => this.rotateSelection(-90)),
        btn('rotateR', 'Rotate right 90°', () => this.rotateSelection(90)));
    }
    // several text boxes (e.g. recognised lines) → one box
    if (texts.length >= 2) parts.push(h('span', { class: 'sep' }), tbtn('Combine', 'Combine the text boxes into one', () => this.combineTexts()));
    const count = strokes.length + texts.length + items.length;
    const grouped = [...strokes, ...texts, ...items].some((o) => o.g);
    if (count > 1 || grouped) {
      parts.push(grouped
        ? btn('ungroup', 'Ungroup (Ctrl+Shift+G)', () => this.group(false))
        : btn('group', 'Group (Ctrl+G)', () => this.group(true)));
    }
    if (items.length || texts.length) {
      parts.push(h('span', { class: 'sep' }), btn('front', 'Bring to front', () => this.order(1)), btn('back', 'Send to back', () => this.order(-1)));
    }
    return h('div', { class: 'sel-toolbar' }, ...parts);
  }

  // the bar stays inside the visible area: what does not fit goes behind "⋯", the rest shifts left
  fitSelBar() {
    const sel = this.sel, host = this.editor.viewerHost;
    if (!sel || !sel.bar || !host || !sel.bar.isConnected) return;
    const hr = host.getBoundingClientRect();
    const max = Math.round(hr.width - 24);
    if (sel.barMax !== max) { sel.barMax = max; fitBar(sel.bar, max); }
    const br = sel.bar.getBoundingClientRect();
    const over = br.right - (hr.right - 12);
    const under = hr.left + 12 - (br.left - over);
    if (over > 0) sel.bar.style.left = (parseFloat(sel.bar.style.left) - over + Math.max(0, under)) + 'px';
  }

  fontMenu(anchor) {
    const { texts, tables } = this.selectedObjects();
    const all = [...texts, ...tables];
    const sample = [
      ...texts.map((t) => t.text || richToPlain(t.html || '')),
      ...tables.flatMap((tb) => (tb.cells || []).flat().map((c) => (c && (c.t || richToPlain(c.h || ''))) || '')),
    ].join(' ').trim();
    fontMenu(anchor, all[0] && all[0].ff, (id) => this.restyle({ ff: id }), sample || (this.editor.notebookSampleText ? this.editor.notebookSampleText() : ''));
  }

  positionSelection(tx = 0, ty = 0, s = 1, ax = 0, ay = 0) {
    const sel = this.sel;
    const z = this.viewer.zoom;
    const { ox, oy } = sel.view;
    const [x0, y0, x1, y1] = sel.bbox;
    const nx0 = ax + (x0 - ax) * s + tx, ny0 = ay + (y0 - ay) * s + ty;
    const nx1 = ax + (x1 - ax) * s + tx, ny1 = ay + (y1 - ay) * s + ty;
    const pad = 6;
    Object.assign(sel.box.style, {
      left: (nx0 - ox) * z - pad + 'px', top: (ny0 - oy) * z - pad + 'px',
      width: (nx1 - nx0) * z + pad * 2 + 'px', height: (ny1 - ny0) * z + pad * 2 + 'px',
    });
    Object.assign(sel.bar.style, { left: Math.max(0, (nx0 - ox) * z) + 'px', top: Math.max(-44, (ny0 - oy) * z - pad - 46) + 'px' });
    this.fitSelBar();
    // p' = a + (p - a)·s + t. For an element whose top-left is at E:
    // translate((a - E)(1 - s) + t) scale(s), origin at the element's top-left.
    const R = sel.canvasRect;
    for (const { canvas } of sel.inkLayers) {
      canvas.style.transformOrigin = '0 0';
      canvas.style.transform = `translate(${((ax - R[0]) * (1 - s) + tx) * z}px, ${((ay - R[1]) * (1 - s) + ty) * z}px) scale(${s})`;
    }
    for (const el of sel.domEls) {
      el.style.transformOrigin = '0 0';
      // DOM layers are already scaled by zoom: translate in page units.
      el.style.transform = `translate(${(ax - el._x) * (1 - s) + tx}px, ${(ay - el._y) * (1 - s) + ty}px) scale(${s})`;
    }
  }

  selContains(e, pad = 0) {
    const r = this.sel.box.getBoundingClientRect();
    return e.clientX >= r.left - pad && e.clientX <= r.right + pad && e.clientY >= r.top - pad && e.clientY <= r.bottom + pad;
  }

  /** The text box whose frame (its edge, a few px in and out) is under the pointer. */
  textFrameAt(e) {
    const hit = this.viewer.hit(e.clientX, e.clientY);
    if (!hit) return null;
    const view = this.viewer.view(hit.index);
    if (!view) return null;
    const x = e.clientX, y = e.clientY;
    for (const el of [...view.el.querySelectorAll('.textbox[data-id]')].reverse()) {
      const r = el.getBoundingClientRect();
      // (small boxes – zoomed out – have no frame to grab: a lasso can start on them)
      if (!r.width || r.height < 16) continue;
      const out = 5, inn = Math.min(4, r.height * 0.15);
      if (x < r.left - out || x > r.right + out || y < r.top - out || y > r.bottom + out) continue;
      const inside = x > r.left + inn && x < r.right - inn && y > r.top + inn && y < r.bottom - inn;
      if (!inside) return { index: hit.index, pageId: hit.page.id, id: el.dataset.id };
    }
    return null;
  }

  startSelTransform(e, mode, corner) {
    e.preventDefault();
    const sel = this.sel;
    const [x0, y0, x1, y1] = sel.bbox;
    const anchor = { nw: [x1, y1], ne: [x0, y1], sw: [x1, y0], se: [x0, y0] }[corner] || [0, 0];
    const d = this.editor.pageData(sel.pageId);
    for (const el of sel.domEls) {
      const o = d.texts.find((q) => q.id === el.dataset.id) || d.items.find((q) => q.id === el.dataset.id);
      el._x = o ? o.x : 0; el._y = o ? o.y : 0;
    }
    const sc = this.viewer.scroller;
    this.cur = { kind: 'seltransform', pointerId: e.pointerId, pointerType: e.pointerType, mode, anchor, start: [e.clientX, e.clientY], scroll0: [sc.scrollLeft, sc.scrollTop], tx: 0, ty: 0, s: 1 };
    if (mode === 'rotate') {
      const [bx0, by0, bx1, by1] = sel.bbox;
      const cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2;
      const pr = this.viewer.pageClientRect(sel.index);
      const z = this.viewer.zoom, { ox, oy } = sel.view;
      // One object with its own rotation (picture / text box): snap its total angle.
      const objs = [...d.texts.filter((q) => sel.textIds.has(q.id)), ...d.items.filter((q) => sel.itemIds.has(q.id))];
      this.cur.base = !sel.strokeIds.size && objs.length === 1 ? (objs[0].r || 0) : 0;
      this.cur.pc = [cx, cy];
      this.cur.center = [pr.left + (cx - ox) * z, pr.top + (cy - oy) * z];
      this.cur.a0 = Math.atan2(e.clientY - this.cur.center[1], e.clientX - this.cur.center[0]);
      this.cur.delta = 0;
    }
    // (the bars fade only once it really moves: a plain click must not make them blink)
    // what is being dragged stays above the neighbouring pages
    sel.view.el.classList.add('drag-front');
    this.cur.frontEl = sel.view.el;
    this.capture(e);
  }

  selTransformTo(e) {
    const c = this.cur;
    if (!this.sel) return; // selection was dropped (e.g. undo) while dragging
    const z = this.viewer.zoom, sc = this.viewer.scroller;
    c.last = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey };
    if (!c.held && Math.hypot(e.clientX - c.start[0], e.clientY - c.start[1]) > 3) {
      c.held = true;
      closeMenuIn(this.sel.bar);
      this.sel.bar.classList.add('held');
      if (this.editor.textBar) this.editor.textBar.hold(true);
    }
    // (the document may scroll under the pointer while dragging: see edgeScroll)
    const dx = (e.clientX - c.start[0] + sc.scrollLeft - c.scroll0[0]) / z, dy = (e.clientY - c.start[1] + sc.scrollTop - c.scroll0[1]) / z;
    if (c.mode === 'rotate') {
      const a = Math.atan2(e.clientY - c.center[1], e.clientX - c.center[0]);
      let total = c.base + ((a - c.a0) * 180) / Math.PI;
      total = ((total % 360) + 360) % 360;
      for (const snap of [0, 90, 180, 270, 360]) if (Math.abs(total - snap) < 4) total = snap % 360;
      if (e.shiftKey) total = (Math.round(total / 15) * 15) % 360;
      c.delta = Math.round((total - c.base) * 10) / 10;
      this.previewRotation(c.delta, c.pc);
      return;
    }
    if (c.mode === 'move') {
      c.tx = dx; c.ty = dy;
      this.positionSelection(dx, dy);
      this.edgeScroll(c);
    } else {
      const [x0, y0, x1, y1] = this.sel.bbox;
      const [ax, ay] = c.anchor;
      const far = [ax === x0 ? x1 : x0, ay === y0 ? y1 : y0];
      const d0 = Math.hypot(far[0] - ax, far[1] - ay);
      const d1 = Math.hypot(far[0] + dx - ax, far[1] + dy - ay);
      c.s = Math.max(0.05, Math.min(20, d0 ? d1 / d0 : 1));
      this.positionSelection(0, 0, c.s, ax, ay);
    }
  }

  // Dragging a selection to the top or bottom edge of the view scrolls the
  // document (faster the closer to the edge), so that it can be carried to a
  // place that was not on the screen. The selection stays under the pointer.
  edgeScroll(c) {
    const sc = this.viewer.scroller, r = sc.getBoundingClientRect();
    const ZONE = 56, MAX = 22;
    const speed = () => {
      const y = c.last.clientY;
      const d = y < r.top + ZONE ? y - (r.top + ZONE) : y > r.bottom - ZONE ? y - (r.bottom - ZONE) : 0;
      return Math.round(Math.max(-1, Math.min(1, d / ZONE)) * MAX);
    };
    if (c.raf || !speed()) return;
    const step = () => {
      c.raf = 0;
      if (this.cur !== c || !this.sel) return;
      const v = speed(), before = sc.scrollTop;
      if (!v) return;
      sc.scrollTop = before + v;
      if (sc.scrollTop === before) return; // the end of the document
      const z = this.viewer.zoom;
      c.tx = (c.last.clientX - c.start[0] + sc.scrollLeft - c.scroll0[0]) / z;
      c.ty = (c.last.clientY - c.start[1] + sc.scrollTop - c.scroll0[1]) / z;
      this.positionSelection(c.tx, c.ty);
      c.raf = requestAnimationFrame(step);
    };
    c.raf = requestAnimationFrame(step);
  }

  endSelTransform(c, cancelled) {
    if (c.raf) { cancelAnimationFrame(c.raf); c.raf = 0; }
    if (c.frontEl) c.frontEl.classList.remove('drag-front');
    const sel = this.sel;
    if (!sel) return;
    if (this.sel && this.sel.bar) this.sel.bar.classList.remove('held');
    if (c.held && this.editor.textBar) setTimeout(() => this.editor.textBar.hold(false), 0);
    if (c.mode === 'rotate') {
      if (cancelled || !c.delta) { this.previewRotation(0, c.pc); this.positionSelection(); return; }
      return this.rotateSelection(c.delta, c.pc);
    }
    const moved = c.mode === 'move' ? (Math.abs(c.tx) + Math.abs(c.ty) > 0.01) : Math.abs(c.s - 1) > 1e-3;
    if (cancelled || !moved) { this.positionSelection(); return; }
    if (c.mode === 'move' && this.moveSelectionToPage(c.tx, c.ty)) return;
    const [ax, ay] = c.mode === 'move' ? [0, 0] : c.anchor;
    const s = c.mode === 'move' ? 1 : c.s;
    const tx = ax * (1 - s) + c.tx, ty = ay * (1 - s) + c.ty;
    const before = this.editor.pageData(sel.pageId);
    this.recommit(before, this.scaledData(before, s, tx, ty));
  }

  // Dropped over another page: the objects move to that page (on top of
  // what is there), one undo step for both pages.
  moveSelectionTo(target, tx, ty) {
    const sel = this.sel, z = this.viewer.zoom;
    const rs = this.viewer.pageClientRect(sel.index), rt = this.viewer.pageClientRect(target);
    // (pageClientRect is where page unit 0,0 lies on screen)
    const dx = round2(tx + (rs.left - rt.left) / z), dy = round2(ty + (rs.top - rt.top) / z);
    const src = this.editor.pageData(sel.pageId);
    const tpage = this.viewer.pages[target];
    const dst = this.editor.pageData(tpage.id);
    const topOf = (layer) => Math.max(0, Math.ceil(stacked(dst, layer).reduce((m, e) => Math.max(m, e.key), 0)));
    const zTop = { f: topOf('f') + 1, b: topOf('b') + 1 };
    const front = (o, kind) => { const lay = layerOf(kind, o); return { ...o, lay, z: zTop[lay]++ }; };
    const strokes = src.strokes.filter((st) => sel.strokeIds.has(st.id)).map((st) => transformStroke(st, 1, 1, dx, dy));
    const texts = src.texts.filter((t) => sel.textIds.has(t.id)).map((t) => front({ ...t, x: round2(t.x + dx), y: round2(t.y + dy) }, 'text'));
    const items = src.items.filter((it) => sel.itemIds.has(it.id)).map((it) => front(transformItem(it, 1, dx, dy), 'item'));
    const ids = { s: new Set(strokes.map((o) => o.id)), t: new Set(texts.map((o) => o.id)), i: new Set(items.map((o) => o.id)) };
    this.clearSelection(true);
    this.editor.commitGroup([
      { pageId: sel.pageId, before: src, after: { ...src, strokes: src.strokes.filter((o) => !ids.s.has(o.id)), texts: src.texts.filter((o) => !ids.t.has(o.id)), items: src.items.filter((o) => !ids.i.has(o.id)) } },
      { pageId: tpage.id, before: dst, after: { ...dst, strokes: dst.strokes.concat(strokes), texts: dst.texts.concat(texts), items: dst.items.concat(items) } },
    ]);
    this.select(target, tpage.id, ids.s, ids.t, ids.i);
  }

  // After a move: is the selection's centre now over another page?
  moveSelectionToPage(tx, ty) {
    const sel = this.sel;
    if (!sel || this.editor.isBoard) return false;
    const z = this.viewer.zoom, r = this.viewer.pageClientRect(sel.index);
    const cx = r.left + ((sel.bbox[0] + sel.bbox[2]) / 2 + tx) * z;
    const cy = r.top + ((sel.bbox[1] + sel.bbox[3]) / 2 + ty) * z;
    const n = this.viewer.pages.length;
    for (let i = 0; i < n; i++) {
      if (i === sel.index) continue;
      const q = this.viewer.pageClientRect(i), p = this.viewer.pages[i];
      const x0 = q.left + (p.ox || 0) * z, y0 = q.top + (p.oy || 0) * z;
      if (cx >= x0 && cx <= x0 + q.width && cy >= y0 && cy <= y0 + q.height) { this.moveSelectionTo(i, tx, ty); return true; }
    }
    return false;
  }

  // Commit a change to the selected objects and keep them selected.
  scaledData(before, s, tx, ty) {
    const sel = this.sel;
    return {
      ...before,
      strokes: before.strokes.map((st) => (sel.strokeIds.has(st.id) ? transformStroke(st, s, s, tx, ty) : st)),
      texts: before.texts.map((t) => (sel.textIds.has(t.id)
        ? scaleLook({ ...t, x: round2(t.x * s + tx), y: round2(t.y * s + ty), w: round2(t.w * s), fs: round2(t.fs * s) }, s) : t)),
      items: before.items.map((it) => (sel.itemIds.has(it.id) ? transformItem(it, s, tx, ty) : it)),
    };
  }

  // Alt + mouse wheel on a selection: bigger / smaller around its centre.
  // Quick wheel notches are one undo step.
  scaleSelectionBy(f) {
    const sel = this.sel;
    if (!sel) return;
    const [cx, cy] = [(sel.bbox[0] + sel.bbox[2]) / 2, (sel.bbox[1] + sel.bbox[3]) / 2];
    const before = this.editor.pageData(sel.pageId);
    const stack = this.editor.undoStack, now = performance.now();
    const prev = this._wheelScale;
    this.recommit(before, this.scaledData(before, f, cx * (1 - f), cy * (1 - f)));
    if (prev && now - prev.t < 900 && stack[stack.length - 2] === prev.entry && prev.entry.pageId === sel.pageId) {
      prev.entry.after = stack.pop().after;
      prev.t = now;
    } else {
      this._wheelScale = { entry: stack[stack.length - 1], t: now };
    }
  }

  recommit(before, after) {
    const { index, pageId, strokeIds, textIds, itemIds } = this.sel;
    this.clearSelection(true);
    this.editor.commit(pageId, before, after);
    this.select(index, pageId, strokeIds, textIds, itemIds);
  }

  // Colour / width / font / bold … for everything selected.
  restyle({ color, width, font, ff, b, i, u, fill, fx }) {
    const sel = this.sel;
    if (!sel) return;
    const before = this.editor.pageData(sel.pageId);
    const after = {
      ...before,
      strokes: before.strokes.map((st) => {
        if (!sel.strokeIds.has(st.id)) return st;
        const n = { ...st };
        if (color) n.c = color;
        if (width) n.s = round2(Math.max(0.3, st.s * width));
        if (fill !== undefined && st.sh) { if (fill) n.f = fill; else delete n.f; }
        return n;
      }),
      texts: before.texts.map((t) => {
        if (!sel.textIds.has(t.id)) return t;
        const n = { ...t };
        if (color) { n.c = color; delete n.cg; }
        if (font) { n.fs = round2(Math.max(4, t.fs * font)); scaleLook(n, n.fs / t.fs); n.x = t.x; n.y = t.y; }
        if (ff) n.ff = ff;
        if (b !== undefined) n.b = b;
        if (i !== undefined) n.i = i;
        if (u !== undefined) n.u = u;
        if (fx !== undefined) { const v = fx ? docLook(before, t) : 0; if (v > 0) n.fx = v; else delete n.fx; }
        return n;
      }),
      items: before.items.map((it) => {
        if (!sel.itemIds.has(it.id) || it.type !== 'table') return it;
        const n = { ...it };
        if (color) n.c = color;
        if (font) n.fs = round2(Math.max(4, (it.fs || 12) * font));
        if (ff) n.ff = ff;
        if (font || ff) delete n.rh; // re-measured after rendering
        return n;
      }),
    };
    this.recommit(before, after);
  }

  // While dragging the rotate handle: turn the selection's canvas and objects with CSS.
  previewRotation(deg, [cx, cy]) {
    const sel = this.sel;
    const z = this.viewer.zoom;
    const R = sel.canvasRect;
    for (const { canvas } of sel.inkLayers) {
      canvas.style.transformOrigin = `${(cx - R[0]) * z}px ${(cy - R[1]) * z}px`;
      canvas.style.transform = deg ? `rotate(${deg}deg)` : '';
    }
    for (const el of sel.domEls) {
      el.style.transformOrigin = `${cx - el._x}px ${cy - el._y}px`;
      el.style.transform = deg ? `rotate(${deg}deg)` : '';
    }
    sel.box.style.transform = deg ? `rotate(${deg}deg)` : '';
  }

  // Turn everything selected by deg (clockwise) around (cx, cy).
  rotateSelection(deg, center) {
    const sel = this.sel;
    if (!sel || !deg) return;
    const [cx, cy] = center || [(sel.bbox[0] + sel.bbox[2]) / 2, (sel.bbox[1] + sel.bbox[3]) / 2];
    const turn = (r) => { const v = ((((r || 0) + deg) % 360) + 360) % 360; return Math.round(v * 10) / 10 || undefined; };
    const setR = (o, r) => { const n = { ...o, r }; if (!r) delete n.r; return n; };
    const before = this.editor.pageData(sel.pageId);
    const after = {
      ...before,
      strokes: before.strokes.map((st) => {
        if (!sel.strokeIds.has(st.id)) return st;
        const p = st.p.slice();
        for (let i = 0; i < p.length; i += 3) { const [x, y] = rotPt(p[i], p[i + 1], cx, cy, deg); p[i] = round2(x); p[i + 1] = round2(y); }
        const n = { ...st, p };
        if (st.k) { n.k = mapCuts(st.k, (x, y) => rotPt(x, y, cx, cy, deg)); if (!n.k) delete n.k; }
        return n;
      }),
      texts: before.texts.map((t) => {
        if (!sel.textIds.has(t.id)) return t;
        const hh = t.h || t.fs * (t.lh || LINE_H);
        const [nx, ny] = rotPt(t.x + t.w / 2, t.y + hh / 2, cx, cy, deg);
        return setR({ ...t, x: round2(nx - t.w / 2), y: round2(ny - hh / 2) }, turn(t.r));
      }),
      items: before.items.map((it) => {
        if (!sel.itemIds.has(it.id) || it.type !== 'img') return it;
        const [nx, ny] = rotPt(it.x + it.w / 2, it.y + it.h / 2, cx, cy, deg);
        return setR({ ...it, x: round2(nx - it.w / 2), y: round2(ny - it.h / 2) }, turn(it.r));
      }),
    };
    this.recommit(before, after);
  }

  // Group / ungroup what is selected (grouped objects are selected together).
  /** The selected text boxes become one (see shared/scan-layout.js). */
  combineTexts() {
    const sel = this.sel;
    if (!sel || sel.textIds.size < 2) return;
    const before = this.editor.pageData(sel.pageId);
    const ts = before.texts.filter((t) => sel.textIds.has(t.id));
    const box = combineBoxes(ts);
    if (!box) return;
    box.id = uid();
    // (in the place of the topmost box in the stacking order)
    box.z = Math.max(...ts.map((t) => t.z || 0)) || box.z;
    const after = { ...before, texts: before.texts.filter((t) => !sel.textIds.has(t.id)).concat([box]) };
    const { index, pageId } = sel;
    this.clearSelection();
    this.editor.commit(pageId, before, after);
    this.select(index, pageId, new Set(), new Set([box.id]), new Set());
  }

  group(on = true) {
    const sel = this.sel;
    if (!sel) return;
    const g = on ? uid() : undefined;
    const set = (o, ids) => { if (!ids.has(o.id)) return o; const n = { ...o, g }; if (!g) delete n.g; return n; };
    const before = this.editor.pageData(sel.pageId);
    const after = {
      ...before,
      strokes: before.strokes.map((o) => set(o, sel.strokeIds)),
      texts: before.texts.map((o) => set(o, sel.textIds)),
      items: before.items.map((o) => set(o, sel.itemIds)),
    };
    this.recommit(before, after);
    this.editor.toast(on ? 'Grouped' : 'Ungrouped');
  }

  // Change fields of one item (picture), keep it selected, undoable.
  // A value of undefined removes the field.
  restyleItem(id, fields) {
    const sel = this.sel;
    if (!sel) return;
    const before = this.editor.pageData(sel.pageId);
    const after = { ...before, items: before.items.map((it) => {
      if (it.id !== id) return it;
      const n = { ...it, ...fields };
      for (const [k, v] of Object.entries(fields)) if (v === undefined) delete n[k];
      return n;
    }) };
    this.recommit(before, after);
  }

  // Bring to front / send to back: pictures, tables and text boxes.
  order(dir) {
    const sel = this.sel;
    if (!sel) return;
    const before = this.editor.pageData(sel.pageId);
    const ids = new Set([...sel.itemIds, ...sel.textIds]);
    if (!ids.size) return;
    this.recommit(before, restack(before, ids, dir));
  }

  // After the page's objects were re-rendered, point the selection at the new elements.
  refreshSelectionEls() {
    const sel = this.sel;
    const view = sel.view;
    for (const el of sel.domEls) el.classList.remove('selected');
    sel.domEls = [
      ...[...sel.textIds].map((id) => view.el.querySelector(`.textbox-wrap[data-id="${id}"]`)),
      ...[...sel.itemIds].map((id) => view.el.querySelector(`.item[data-id="${id}"]`)),
    ].filter(Boolean);
    sel.domEls.forEach((el) => el.classList.add('selected'));
  }

  refreshDisplayInk(pageView) {
    if (this.cur?.live && (!pageView || this.cur.view === pageView)) this.requestLive();
    const sel = this.sel;
    if (!sel || (pageView && sel.view !== pageView)) return;
    const { view, inkLayers, pageId, strokeIds } = sel;
    const strokes = this.editor.pageData(pageId).strokes.filter((st) => strokeIds.has(st.id));
    if (inkLayers.length === 2) inkLayers[0].canvas.style.mixBlendMode = view.highlighterBlend() || '';
    inkLayers.forEach(({ ctx, scale, rect }, i) => drawStrokes(ctx, strokes, scale, {
      only: inkLayers.length === 2 && i === 0 ? 'hl' : 'pen',
      ox: -rect[0] * scale, oy: -rect[1] * scale, color: (c) => view.inkColor(c),
    }));
  }

  clearSelection(silent = false) {
    const sel = this.sel;
    if (!sel) return;
    this.sel = null;
    for (const { canvas } of sel.inkLayers) releaseCanvas(canvas);
    closeMenuIn(sel.bar);
    sel.box.remove(); sel.bar.remove();
    for (const el of sel.domEls) { el.classList.remove('selected'); el.style.transform = ''; }
    sel.view.inkSkip = null;
    if (sel.view.el.isConnected) sel.view.drawInk(true);
    if (!silent) this.editor.onSelectionChange(false);
  }

  selectionData() {
    const sel = this.sel;
    return { ...this.selectedObjects(), bbox: sel.bbox, pageId: sel.pageId };
  }

  copy() {
    if (!this.sel) return false;
    this.clip = this.selectionData();
    this.clip.stamp = Date.now();
    this.editor.onInternalCopy(this.clip);
    this.editor.toast('Copied');
    return true;
  }

  // Ctrl+C and the Copy button: copy, then let the selection go (what was
  // copied is ready to paste; the frame is not in the way any more).
  copyAndDeselect() {
    if (!this.copy()) return false;
    this.clearSelection();
    this.editor.writeClipboardMarker();
    return true;
  }

  cut() {
    const sel = this.sel;
    if (!this.copy()) return;
    this.clearSelection(true);
    this.editor.writeClipboardMarker().finally(() => this.deleteSelection(sel));
  }

  // (sel: a selection that was already let go, see Ctrl+X)
  deleteSelection(sel = this.sel) {
    if (!sel) return;
    const before = this.editor.pageData(sel.pageId);
    const after = {
      ...before,
      strokes: before.strokes.filter((s) => !sel.strokeIds.has(s.id)),
      texts: before.texts.filter((t) => !sel.textIds.has(t.id)),
      items: before.items.filter((it) => !sel.itemIds.has(it.id)),
    };
    if (sel === this.sel) this.clearSelection();
    // a cut or deleted text box takes its editing frame and text bar with it
    const te = this.editor.textEdit;
    if (te && te.pageId === sel.pageId && sel.textIds.has(te.id)) this.editor.finishTextEdit();
    this.editor.commit(sel.pageId, before, after);
    if (this.editor.textBar) this.editor.textBar.update();
  }

  duplicate() {
    if (!this.sel) return;
    this.pasteClip(this.selectionData(), this.sel.index, 14);
  }

  // Internal clipboard (ink, text boxes, pictures, tables).
  pasteInternal() {
    if (!this.clip) return false;
    const index = this.sel ? this.sel.index : this.viewer.currentIndex;
    this.pasteClip(this.clip, index, this.clip.pageId === this.viewer.pages[index].id ? 14 : 0);
    return true;
  }

  pasteClip(clip, index, offset) {
    const page = this.viewer.pages[index];
    if (!page) return;
    const [x0, y0, x1, y1] = clip.bbox;
    // Keep the pasted block on the page (boards have no edges).
    let dx = offset, dy = offset;
    if (page.kind !== 'board') {
      if (x1 + dx > page.w) dx = page.w - x1;
      if (y1 + dy > page.h) dy = page.h - y1;
      if (x0 + dx < 0) dx = -x0;
      if (y0 + dy < 0) dy = -y0;
    }
    const strokes = clip.strokes.map((st) => transformStroke(st, 1, 1, dx, dy, uid()));
    const texts = clip.texts.map((t) => ({ ...t, id: uid(), x: round2(t.x + dx), y: round2(t.y + dy) }));
    const items = (clip.items || []).map((it) => ({ ...transformItem(it, 1, dx, dy), id: uid() }));
    this.placeObjects(index, { strokes, texts, items });
  }

  // Add new objects to a page and select them (paste, insert picture, …).
  placeObjects(index, { strokes = [], texts = [], items = [] }) {
    // Copies get their own group ids (a duplicated group is a new group).
    const gmap = new Map();
    const regroup = (o) => { if (!o.g) return o; if (!gmap.has(o.g)) gmap.set(o.g, uid()); return { ...o, g: gmap.get(o.g) }; };
    strokes = strokes.map(regroup); texts = texts.map(regroup); items = items.map(regroup);
    const page = this.viewer.pages[index];
    const before = this.editor.pageData(page.id);
    // What was pasted / inserted last lies on top of everything – pictures,
    // stickers and text alike (front layer, above the ink; "Send backward"
    // puts a picture under the ink to write on it).
    const topOf = (layer) => stacked(before, layer).reduce((m, e) => Math.max(m, e.key), 0);
    let zf = Math.max(0, Math.ceil(topOf('f'))) + 1;
    items = items.map((o) => ({ ...o, lay: 'f', z: zf++ }));
    texts = texts.map((o) => ({ ...o, lay: 'f', z: zf++ }));
    const after = { ...before, strokes: before.strokes.concat(strokes), texts: before.texts.concat(texts), items: before.items.concat(items) };
    this.clearSelection(true);
    this.editor.commit(page.id, before, after);
    if (this.state.tool !== 'select' && this.state.tool !== 'lasso') this.editor.setTool('select');
    this.viewer.update();
    this.select(index, page.id, new Set(strokes.map((s) => s.id)), new Set(texts.map((t) => t.id)), new Set(items.map((i) => i.id)));
  }

  // Where to put pasted content: under the pointer if it's over a visible
  // page, else the centre of the view. Returns { index, x, y }.
  // Where pasted things go: under the mouse if it's on a visible page,
  // otherwise the middle of the view. Pasting again without moving the mouse
  // shifts each new object a little so they don't cover each other.
  pastePoint() {
    const p = this.basePastePoint();
    const prev = this._lastPaste;
    const same = prev && prev.index === p.index && Math.abs(prev.bx - p.x) < 0.5 && Math.abs(prev.by - p.y) < 0.5;
    const n = same ? prev.n + 1 : 0;
    this._lastPaste = { index: p.index, bx: p.x, by: p.y, n };
    const step = 24 / Math.max(0.5, this.viewer.zoom);
    return { ...p, x: p.x + n * step, y: p.y + n * step };
  }

  basePastePoint() {
    const lp = this.lastPointer;
    const [first, last] = this.viewer.visibleRange();
    if (lp && lp.index >= first && lp.index <= last) {
      const vis = this.viewer.visibleWorldRect(lp.index);
      if (vis && lp.x >= vis[0] && lp.x <= vis[2] && lp.y >= vis[1] && lp.y <= vis[3]) return lp;
    }
    const index = this.viewer.currentIndex;
    const vis = this.viewer.visibleWorldRect(index);
    const p = this.viewer.pages[index];
    if (vis) return { index, x: (vis[0] + vis[2]) / 2, y: (vis[1] + vis[3]) / 2 };
    return { index, x: (p.ox || 0) + p.w / 2, y: (p.oy || 0) + p.h / 2 };
  }

  // ---------- text ----------
  async placeText(hit, x, y) {
    // Text tool on a table: type into that cell.
    const cell = this.cellAt(x, y);
    const obj = cell && this.objectAt(hit.page.id, hit.x, hit.y);
    if (cell && obj && obj.kind === 'item') return this.editor.editCell(hit.page.id, obj.id, +cell.dataset.r, +cell.dataset.c);
    const { page } = hit;
    const ed = this.editor;
    // Focus before PDF analysis, so the first keystroke lands even on a cold page.
    const text = this.createText(hit);
    if (page.kind !== 'pdf') return;
    const edit = ed.textEdit;
    const worksheet = await ed.worksheet(page).catch(() => null);
    if (ed.textEdit !== edit || ed.destroyed || ed.readOnly || ed.app.active !== ed || ed.pages[hit.index] !== page) return;
    const data = ed.pageData(page.id);
    const other = { ...data, texts: data.texts.filter((t) => t.id !== text.id) };
    const area = worksheet?.areas.find((a) => a.kind === 'box' && hit.x > a.x0 && hit.x < a.x1
      && hit.y > a.y0 && hit.y < a.y1 && !areaFilled(a, other));
    if (area) ed.fitWorksheetText(page, text, area.inside, answerColor(ed.app.settings.answerColor));
  }

  createText(hit) {
    const ts = this.state.text;
    const fs = ts.size;
    const page = hit.page;
    // A new box starts thin and grows while typing (aw = auto width).
    const t = {
      id: uid(), x: round2(hit.x), y: round2(hit.y - fs * 0.65), w: round2(fs), aw: true, fs, c: this.state.pen.color, text: '',
      ff: ts.ff || 'carlito', b: !!ts.b, i: !!ts.i, u: !!ts.u, ...(ts.al && ts.al !== 'left' ? { al: ts.al } : {}),
    };
    this.editor.addText(page.id, t);
    return t;
  }
}
