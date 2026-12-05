// StudyNotes 2.0 – phase 5b measurement (plan: dev notes, "Latency spike").
// Pen input in the Android WebView: how late events arrive, how many points
// per second, pressure / tilt / hover / pen button, palm touches; and pdf.js
// with a big PDF: load time, page render time, memory. "Copy report" puts
// everything as JSON on the clipboard.
import * as pdfjs from 'pdfjs-dist';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

pdfjs.GlobalWorkerOptions.workerSrc = 'pdf.worker.min.mjs';

const $ = (id) => document.getElementById(id);
const opt = { desync: true, pred: true, coal: true, finger: false };
let pdfMode = false;
const stats = $('stats');
const main = document.querySelector('main');

// ---------- measurements ----------
const m = {
  lag: [], // ms from the event's timestamp to its handler
  frame: [], // ms from the handler to the next animation frame (≈ when it is drawn)
  strokes: 0, points: 0, predicted: 0, strokeMs: 0,
  pen: { pressures: new Set(), maxPressure: 0, tiltX: [99, -99], tiltY: [99, -99], buttons: new Set(), hover: 0, eraser: 0, twist: false },
  palm: { touchesWhilePen: 0, touchDowns: 0 },
  types: {},
  pdf: { load: null, pages: 0, render: [], gen: null, heapMB: null, size: 0 },
};
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))] * 10) / 10; };

// ---------- ink ----------
let base, front, bctx, fctx, desyncReal = false;
function makeCanvases() {
  for (const c of main.querySelectorAll('canvas.layer')) c.remove();
  const dpr = window.devicePixelRatio || 1;
  const r = main.getBoundingClientRect();
  const mk = (z) => {
    const c = document.createElement('canvas');
    c.className = 'layer';
    Object.assign(c.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', touchAction: 'none', zIndex: z, display: pdfMode ? 'none' : '' });
    c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
    main.insertBefore(c, $('hover'));
    const ctx = c.getContext('2d', { desynchronized: opt.desync, alpha: z !== 1 });
    ctx.scale(dpr, dpr);
    ctx.lineCap = ctx.lineJoin = 'round';
    return [c, ctx];
  };
  [base, bctx] = mk(1);
  [front, fctx] = mk(2);
  bctx.fillStyle = '#fff'; bctx.fillRect(0, 0, r.width, r.height);
  desyncReal = !!(bctx.getContextAttributes && bctx.getContextAttributes().desynchronized);
  front.addEventListener('pointerdown', down);
  front.addEventListener('pointermove', move);
  front.addEventListener('pointerup', up);
  front.addEventListener('pointercancel', up);
  front.addEventListener('pointerleave', () => { $('hover').style.display = 'none'; });
}

let cur = null; // { id, last: {x, y, p}, t0 }
const width = (p) => 0.8 + (p || 0.5) * 4;
function seg(ctx, a, b, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width(b.p);
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
}
const pt = (e) => { const r = front.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, p: e.pointerType === 'mouse' ? 0.5 : e.pressure }; };

function note(e) {
  m.types[e.pointerType] = (m.types[e.pointerType] || 0) + 1;
  if (e.pointerType !== 'pen') return;
  const P = m.pen;
  if (e.buttons) { P.pressures.add(Math.round(e.pressure * 1000)); P.maxPressure = Math.max(P.maxPressure, e.pressure); }
  P.tiltX = [Math.min(P.tiltX[0], e.tiltX), Math.max(P.tiltX[1], e.tiltX)];
  P.tiltY = [Math.min(P.tiltY[0], e.tiltY), Math.max(P.tiltY[1], e.tiltY)];
  P.buttons.add(e.buttons);
  if (e.button === 5 || (e.buttons & 32)) P.eraser++;
  if (e.twist) P.twist = true;
}

function down(e) {
  note(e);
  if (e.pointerType === 'touch') { m.palm.touchDowns++; if (cur && cur.type === 'pen') m.palm.touchesWhilePen++; if (!opt.finger) return; }
  if (cur) return;
  front.setPointerCapture(e.pointerId);
  cur = { id: e.pointerId, type: e.pointerType, last: pt(e), t0: performance.now() };
  m.strokes++;
}

function move(e) {
  note(e);
  if (e.pointerType === 'pen' && !e.buttons) { // hover
    m.pen.hover++;
    const h = $('hover'), p = pt(e);
    h.style.display = 'block'; h.style.left = p.x + 'px'; h.style.top = p.y + 'px';
    return;
  }
  if (!cur || e.pointerId !== cur.id) return;
  const t = performance.now();
  m.lag.push(t - e.timeStamp);
  const list = opt.coal && e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
  for (const c of (list.length ? list : [e])) { const p = pt(c); seg(bctx, cur.last, p, '#1b2a44'); cur.last = p; m.points++; }
  // prediction: drawn on the front layer only, replaced by the next event
  const r = front.getBoundingClientRect();
  fctx.clearRect(0, 0, r.width, r.height);
  if (opt.pred && e.getPredictedEvents) {
    let a = cur.last;
    for (const c of e.getPredictedEvents()) { const p = pt(c); seg(fctx, a, p, '#7a9cd0'); a = p; m.predicted++; }
  }
  requestAnimationFrame(() => m.frame.push(performance.now() - t));
}

function up(e) {
  if (!cur || e.pointerId !== cur.id) return;
  m.strokeMs += performance.now() - cur.t0;
  cur = null;
  const r = front.getBoundingClientRect();
  fctx.clearRect(0, 0, r.width, r.height);
  show();
}

function show() {
  const rate = m.strokeMs ? Math.round(m.points / (m.strokeMs / 1000)) : 0;
  const P = m.pen;
  stats.textContent = [
    `lag p50 ${pct(m.lag, 0.5)} ms · p95 ${pct(m.lag, 0.95)} ms · to frame p50 ${pct(m.frame, 0.5)} ms · ${rate} points/s · low latency ${desyncReal ? 'yes' : 'NO'}`,
    `pen: pressure levels ${P.pressures.size}, max ${P.maxPressure.toFixed(2)} · tilt x ${P.tiltX.join('..')} y ${P.tiltY.join('..')} · hover ${P.hover} · buttons ${[...P.buttons].join(',')} · eraser ${P.eraser}`,
    `palm: touches while writing ${m.palm.touchesWhilePen} of ${m.palm.touchDowns} · events ${JSON.stringify(m.types)}`,
  ].join('\n');
}

// ---------- PDF ----------
let doc = null, page = 1;
async function openPdf(bytes) {
  const t = performance.now();
  m.pdf.size = bytes.length;
  doc = await pdfjs.getDocument({ data: bytes }).promise;
  m.pdf.load = Math.round(performance.now() - t);
  m.pdf.pages = doc.numPages;
  page = 1;
  await render();
}
async function render() {
  if (!doc) return;
  const box = $('pdf');
  const t = performance.now();
  const p = await doc.getPage(page);
  const dpr = window.devicePixelRatio || 1;
  const w = box.clientWidth - 16;
  const vp = p.getViewport({ scale: (w / p.getViewport({ scale: 1 }).width) * dpr });
  const c = document.createElement('canvas');
  c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  c.style.width = (vp.width / dpr) + 'px';
  await p.render({ canvas: c, canvasContext: c.getContext('2d'), viewport: vp, background: '#ffffff' }).promise;
  p.cleanup();
  box.replaceChildren(c);
  const ms = Math.round(performance.now() - t);
  m.pdf.render.push(ms);
  if (performance.memory) m.pdf.heapMB = Math.round(performance.memory.usedJSHeapSize / 1048576);
  stats.textContent = `PDF ${(m.pdf.size / 1048576).toFixed(1)} MB, ${m.pdf.pages} pages, opened in ${m.pdf.load} ms · page ${page}: ${ms} ms (p50 ${pct(m.pdf.render, 0.5)}, p95 ${pct(m.pdf.render, 0.95)})${m.pdf.heapMB ? ` · JS heap ${m.pdf.heapMB} MB` : ''}`;
}
async function generate() {
  stats.textContent = 'Making a 600-page PDF…';
  const t = performance.now();
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const line = 'Lecture notes – the quick brown fox jumps over the lazy dog. 0123456789 ÄÖÜ äöü ß';
  for (let i = 1; i <= 600; i++) {
    const pg = pdf.addPage([595, 842]);
    pg.drawText(`Page ${i}`, { x: 50, y: 790, size: 22, font });
    for (let y = 750, k = 0; y > 60; y -= 14, k++) pg.drawText(line, { x: 50, y, size: 10, font, color: rgb(0.1, 0.1, 0.1) });
    for (let k = 0; k < 12; k++) pg.drawRectangle({ x: 60 + k * 40, y: 30, width: 30, height: 18, borderColor: rgb(0.2, 0.4, 0.7), borderWidth: 1 });
  }
  const bytes = await pdf.save();
  m.pdf.gen = Math.round(performance.now() - t);
  await openPdf(bytes);
}

// ---------- UI ----------
function toggle(id, key, after) {
  $(id).addEventListener('click', () => { opt[key] = !opt[key]; $(id).classList.toggle('on', opt[key]); if (after) after(); });
}
toggle('o-desync', 'desync', makeCanvases);
toggle('o-pred', 'pred');
toggle('o-coal', 'coal');
toggle('o-finger', 'finger');
$('clear').addEventListener('click', makeCanvases);
const mode = (pdf) => {
  pdfMode = pdf;
  $('mode-ink').classList.toggle('on', !pdf); $('mode-pdf').classList.toggle('on', pdf);
  $('ink-opts').hidden = pdf; $('pdf-opts').hidden = !pdf;
  $('pdf').style.display = pdf ? 'block' : 'none';
  for (const c of main.querySelectorAll('canvas.layer')) c.style.display = pdf ? 'none' : '';
};
$('mode-ink').addEventListener('click', () => mode(false));
$('mode-pdf').addEventListener('click', () => mode(true));
$('file').addEventListener('change', async (e) => { const f = e.target.files[0]; if (f) await openPdf(new Uint8Array(await f.arrayBuffer())).catch((err) => { stats.textContent = 'PDF error: ' + err.message; }); });
$('gen').addEventListener('click', () => generate().catch((err) => { stats.textContent = 'PDF error: ' + err.message; }));
$('next').addEventListener('click', () => { if (doc && page < doc.numPages) { page++; render(); } });
$('prev').addEventListener('click', () => { if (doc && page > 1) { page--; render(); } });
$('report').addEventListener('click', async () => {
  const P = m.pen;
  const report = {
    app: 'StudyNotes ink test 0.1', ua: navigator.userAgent, dpr: window.devicePixelRatio, screen: [screen.width, screen.height],
    lowLatencyCanvas: desyncReal, predicted: typeof PointerEvent !== 'undefined' && 'getPredictedEvents' in PointerEvent.prototype,
    lagMs: { p50: pct(m.lag, 0.5), p95: pct(m.lag, 0.95), n: m.lag.length }, toFrameMs: { p50: pct(m.frame, 0.5), p95: pct(m.frame, 0.95) },
    pointsPerSecond: m.strokeMs ? Math.round(m.points / (m.strokeMs / 1000)) : 0, strokes: m.strokes, predictedPoints: m.predicted,
    pen: { pressureLevels: P.pressures.size, maxPressure: P.maxPressure, tiltX: P.tiltX, tiltY: P.tiltY, hoverEvents: P.hover, buttons: [...P.buttons], eraserEvents: P.eraser, twist: P.twist },
    palm: m.palm, events: m.types,
    pdf: { ...m.pdf, render: undefined, renderP50: pct(m.pdf.render, 0.5), renderP95: pct(m.pdf.render, 0.95), rendered: m.pdf.render.length },
  };
  const text = JSON.stringify(report, null, 1);
  try { await navigator.clipboard.writeText(text); stats.textContent = 'Report copied – paste it into the chat.'; } catch { stats.textContent = text; }
});
window.addEventListener('resize', () => { if (!cur) makeCanvases(); });
makeCanvases();
