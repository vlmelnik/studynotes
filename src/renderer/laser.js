// Laser pointer: a glowing red dot that follows the pen/mouse, and (in trail
// mode) a smooth glowing line while the button is held, which fades out as a
// whole after release. Drawn on its own screen-sized canvas over the viewer –
// nothing is saved to the page.
import { SpeedPressure } from '../shared/speed-pressure.js';
import { getLiveOutline, traceOutline } from '../shared/ink.js';

const FADE_MS = 700;
const RED = '#ff2d2d';

export class Laser {
  constructor(tools) {
    this.tools = tools;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'laser-canvas';
    this.ctx = this.canvas.getContext('2d');
    this.trails = [];      // [{ p: [x,y,pr,...], up: release time or 0 }] in host CSS pixels
    this.trail = null;
    this.dot = null;       // current pointer position
    this.active = false;   // button held
    this.raf = 0;
    this.host = null;
  }

  get state() { return this.tools.editor.toolState.laser; }

  attach(host) {
    this.host = host;
    host.append(this.canvas);
    this.resize();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
  }

  resize() {
    if (!this.host) return;
    const dpr = window.devicePixelRatio || 1;
    const w = this.host.clientWidth, h = this.host.clientHeight;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    this.kick();
  }

  local(e) {
    const r = this.host.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  down(e) {
    this.active = true;
    this.pointerId = e.pointerId;
    this.pointerType = e.pointerType;
    try { this.tools.viewer.scroller.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    const p = this.local(e);
    this.dot = p;
    if (this.state.mode !== 'dot') {
      const speed = new SpeedPressure();
      const isPen = e.pointerType === 'pen';
      const raw = isPen && this.tools.penHasPressure && e.pressure > 0 ? e.pressure : null;
      const pr = speed.push(e.clientX, e.clientY, e.timeStamp || performance.now(), raw);
      this.trail = { p: [p.x, p.y, pr], speed, isPen, up: 0, cache: null };
      this.trails.push(this.trail);
    }
    this.kick();
  }

  move(e) {
    const p = this.local(e);
    this.dot = p;
    if (this.active && this.trail) {
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      for (const ev of evs.length ? evs : [e]) {
        this.tools.notePen(ev);
        const raw = this.trail.isPen && this.tools.penHasPressure && ev.pressure > 0 ? ev.pressure : null;
        const pr = this.trail.speed.push(ev.clientX, ev.clientY, ev.timeStamp || performance.now(), raw);
        const q = this.local(ev);
        const pts = this.trail.p;
        if (Math.hypot(q.x - pts[pts.length - 3], q.y - pts[pts.length - 2]) >= 1.5) pts.push(q.x, q.y, pr);
      }
    }
    this.kick();
  }

  up(e, cancelled = false, keepCapture = false) {
    if (e && e.pointerId !== this.pointerId) return;
    this.active = false;
    if (this.trail) {
      if (cancelled) {
        const i = this.trails.indexOf(this.trail);
        if (i >= 0) this.trails.splice(i, 1);
      } else {
        this.trail.up = performance.now();
      }
      this.trail = null;
    }
    if (cancelled || this.pointerType === 'touch') this.dot = null;
    if (!keepCapture) try { this.tools.viewer.scroller.releasePointerCapture(this.pointerId); } catch { /* ignore */ }
    this.kick();
  }

  hide() {
    this.dot = null;
    this.trails = [];
    this.trail = null;
    this.active = false;
    this.kick();
  }

  kick() {
    if (!this.raf) this.raf = requestAnimationFrame(() => this.frame());
  }

  // Variable-width outer glow and inner core outlines (cached per point count).
  trailPaths(t) {
    if (t.cache && t.cache.n === t.p.length) return t.cache;
    const build = (s) => { const p = new Path2D(); traceOutline(getLiveOutline({ t: 'hl', sp: 1, rd: 1, s, p: t.p }), p); return p; };
    t.cache = { n: t.p.length, outer: build(6), inner: build(2) };
    return t.cache;
  }

  frame() {
    this.raf = 0;
    const ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const now = performance.now();
    this.trails = this.trails.filter((t) => !t.up || now - t.up < FADE_MS);
    for (const t of this.trails) {
      const alpha = t.up ? 1 - (now - t.up) / FADE_MS : 1;
      const { outer, inner } = this.trailPaths(t);
      ctx.globalAlpha = alpha;
      ctx.shadowColor = RED;
      ctx.shadowBlur = 14;
      ctx.fillStyle = RED;
      ctx.fill(outer);
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(255,255,255,.9)';
      ctx.fill(inner);
    }
    ctx.globalAlpha = 1;
    if (this.dot && this.tools.tool === 'laser') {
      const { x, y } = this.dot;
      const g = ctx.createRadialGradient(x, y, 0, x, y, 16);
      g.addColorStop(0, RED);
      g.addColorStop(0.35, RED);
      g.addColorStop(1, 'rgba(255,45,45,0)');
      ctx.shadowBlur = 0;
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, 16, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(x, y, 2.6, 0, Math.PI * 2); ctx.fill();
    }
    if (this.trails.length || this.active) this.kick();
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    if (this.ro) this.ro.disconnect();
    this.canvas.remove();
  }
}
