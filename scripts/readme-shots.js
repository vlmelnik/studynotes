// Generates README screenshots in docs/images/ using the real Electron app
// and the e2e Playwright harness (off-screen on Windows, xvfb-run on Linux).
//
// Usage:
//   npm run build
//   node scripts/readme-shots.js
// (On Linux: xvfb-run -a -s "-screen 0 1600x1000x24" node scripts/readme-shots.js)
const path = require('path');
const fs = require('fs');
const os = require('os');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { launch, root } = require('../test/e2e/harness/app');
const pkg = require('../package.json');

const outDir = path.join(root, 'docs', 'images');
const VIEWPORT = { width: 1360, height: 820 };

// ---------- neutral sample PDF (Optics) ----------
async function makeLecturePdf(file) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([595.28, 841.89]);
  const H = 841.89;

  page.drawRectangle({ x: 0, y: H - 108, width: 595.28, height: 108, color: rgb(0.13, 0.25, 0.44) });
  page.drawText('Physics 202 — Lecture 4', { x: 52, y: H - 52, size: 22, font: bold, color: rgb(1, 1, 1) });
  page.drawText('Geometrical Optics & Wave Interference', { x: 52, y: H - 80, size: 13, font, color: rgb(0.82, 0.9, 1) });

  page.drawText("4.1 Refraction and Snell's Law", { x: 52, y: H - 148, size: 15, font: bold, color: rgb(0.12, 0.16, 0.24) });
  const lines = [
    'When a light ray crosses the boundary between two transparent media of',
    'refractive indices n1 and n2, its direction changes according to:',
    '',
    '        n1 * sin(theta_1)  =  n2 * sin(theta_2)',
    '',
    'For light travelling from a denser medium (n1 > n2) into a rarer medium,',
    'total internal reflection occurs above the critical angle:',
    '',
    '        theta_c  =  arcsin(n2 / n1)',
    '',
    '4.2 Thin-Lens Equation',
    'For a thin lens of focal length f, object distance do and image distance di:',
    '        1 / f  =  1 / do  +  1 / di',
  ];
  let y = H - 180;
  for (const l of lines) {
    const isSub = /^4\.2/.test(l);
    page.drawText(l, {
      x: 52,
      y,
      size: isSub ? 14 : 11.5,
      font: isSub ? bold : font,
      color: isSub ? rgb(0.12, 0.16, 0.24) : rgb(0.18, 0.2, 0.24),
    });
    y -= isSub ? 24 : 19;
  }

  // Simple ray diagram on the PDF page
  const bx = 90, by = 220, bw = 415, bh = 160;
  page.drawRectangle({ x: bx, y: by, width: bw, height: bh / 2, color: rgb(0.91, 0.95, 0.99) });
  page.drawLine({ start: { x: bx, y: by + bh / 2 }, end: { x: bx + bw, y: by + bh / 2 }, thickness: 1.4, color: rgb(0.22, 0.42, 0.68) });
  page.drawLine({ start: { x: bx + 205, y: by + 12 }, end: { x: bx + 205, y: by + bh - 12 }, thickness: 0.9, dashArray: [4, 4], color: rgb(0.5, 0.55, 0.62) });
  page.drawLine({ start: { x: bx + 80, y: by + bh - 18 }, end: { x: bx + 205, y: by + bh / 2 }, thickness: 2, color: rgb(0.84, 0.27, 0.2) });
  page.drawLine({ start: { x: bx + 205, y: by + bh / 2 }, end: { x: bx + 282, y: by + 14 }, thickness: 2, color: rgb(0.84, 0.27, 0.2) });
  page.drawText('Air (n1 = 1.00)', { x: bx + 14, y: by + bh - 24, size: 10, font, color: rgb(0.28, 0.32, 0.38) });
  page.drawText('Glass (n2 = 1.52)', { x: bx + 14, y: by + 16, size: 10, font, color: rgb(0.18, 0.34, 0.54) });
  page.drawText('Fig. 4.1  Refraction at an air-glass interface', { x: bx + 95, y: by - 20, size: 10, font, color: rgb(0.38, 0.4, 0.44) });

  await fs.promises.writeFile(file, await doc.save());
}

// ---------- canvas-drawn scientific diagrams (neutral) ----------
async function renderWaveDiagramPng(win) {
  return win.evaluate(async () => {
    const W = 720, H = 390;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, W, H);

    // subtle frame
    g.strokeStyle = '#cbd5e1';
    g.lineWidth = 2;
    g.strokeRect(1, 1, W - 2, H - 2);

    const ox = 72, oy = 208, axW = 600, axH = 136;
    // light grid
    g.strokeStyle = '#eef2f7';
    g.lineWidth = 1;
    for (let x = ox; x <= ox + axW; x += 50) { g.beginPath(); g.moveTo(x, oy - axH); g.lineTo(x, oy + axH); g.stroke(); }
    for (let y = oy - axH; y <= oy + axH; y += 34) { g.beginPath(); g.moveTo(ox, y); g.lineTo(ox + axW, y); g.stroke(); }

    // axes
    g.strokeStyle = '#334155';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(ox, oy + axH); g.lineTo(ox, oy - axH - 12);
    g.moveTo(ox - 10, oy); g.lineTo(ox + axW + 14, oy);
    g.stroke();

    // arrow tips
    g.fillStyle = '#334155';
    g.beginPath(); g.moveTo(ox, oy - axH - 16); g.lineTo(ox - 5, oy - axH - 6); g.lineTo(ox + 5, oy - axH - 6); g.fill();
    g.beginPath(); g.moveTo(ox + axW + 18, oy); g.lineTo(ox + axW + 8, oy - 5); g.lineTo(ox + axW + 8, oy + 5); g.fill();

    // decay envelope
    g.strokeStyle = '#dc2626';
    g.lineWidth = 1.8;
    g.setLineDash([7, 5]);
    for (const sign of [1, -1]) {
      g.beginPath();
      for (let i = 0; i <= axW; i += 4) {
        const t = i / axW;
        const y = oy - sign * 120 * Math.exp(-2.3 * t);
        if (i === 0) g.moveTo(ox + i, y); else g.lineTo(ox + i, y);
      }
      g.stroke();
    }
    g.setLineDash([]);

    // damped sine wave
    g.strokeStyle = '#2563eb';
    g.lineWidth = 3.2;
    g.beginPath();
    for (let i = 0; i <= axW; i += 2) {
      const t = i / axW;
      const y = oy - 120 * Math.exp(-2.3 * t) * Math.cos(t * Math.PI * 7.5);
      if (i === 0) g.moveTo(ox + i, y); else g.lineTo(ox + i, y);
    }
    g.stroke();

    // labels
    g.fillStyle = '#0f172a';
    g.font = '600 18px "Segoe UI", sans-serif';
    g.fillText('Damped Harmonic Oscillation', 26, 36);
    g.font = 'italic 16px "Segoe UI", sans-serif';
    g.fillText('x(t)', 32, oy - axH - 2);
    g.fillText('t', ox + axW + 6, oy + 24);
    g.fillStyle = '#dc2626';
    g.font = '600 15px "Segoe UI", sans-serif';
    g.fillText('A · exp(−γt)', ox + 175, oy - 82);
    g.fillStyle = '#2563eb';
    g.fillText('x(t) = A · e^(−γt) cos(ωt)', ox + 355, 36);

    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
}

async function renderOpticsDiagramPng(win) {
  return win.evaluate(async () => {
    const W = 680, H = 380;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.fillStyle = '#f8fafc';
    g.fillRect(0, 0, W, H);

    // glass block (bottom half)
    g.fillStyle = '#dbeafe';
    g.fillRect(40, 195, W - 80, 150);
    g.strokeStyle = '#3b82f6';
    g.lineWidth = 2.5;
    g.beginPath(); g.moveTo(40, 195); g.lineTo(W - 40, 195); g.stroke();

    // normal
    g.strokeStyle = '#64748b';
    g.lineWidth = 1.6;
    g.setLineDash([6, 6]);
    g.beginPath(); g.moveTo(340, 58); g.lineTo(340, 336); g.stroke();
    g.setLineDash([]);

    // incident + refracted ray
    g.strokeStyle = '#dc2626';
    g.lineWidth = 3.5;
    g.beginPath(); g.moveTo(155, 74); g.lineTo(340, 195); g.lineTo(448, 332); g.stroke();

    // reflected ray (faint)
    g.strokeStyle = '#f97316';
    g.lineWidth = 2;
    g.beginPath(); g.moveTo(340, 195); g.lineTo(525, 74); g.stroke();

    g.fillStyle = '#0f172a';
    g.font = '600 18px "Segoe UI", sans-serif';
    g.fillText("Refraction & Snell's Law", 40, 38);
    g.font = '500 15px "Segoe UI", sans-serif';
    g.fillStyle = '#334155';
    g.fillText('Air (n₁ = 1.00)', 56, 178);
    g.fillText('Glass (n₂ = 1.52)', 56, 224);
    g.fillStyle = '#dc2626';
    g.fillText('θ₁', 302, 148);
    g.fillText('θ₂', 356, 255);
    g.fillStyle = '#1e3a8a';
    g.font = '600 16px "Segoe UI", sans-serif';
    g.fillText('n₁ sin θ₁ = n₂ sin θ₂', 450, 290);

    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
}

async function shot(win, name) {
  const file = path.join(outDir, name);
  await win.screenshot({ path: file });
  const size = fs.statSync(file).size;
  console.log(`saved docs/images/${name} (${(size / 1024).toFixed(1)} KB)`);
  return size;
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-readme-shots-'));
  let app = null;

  try {
    const userDir = path.join(tmp, 'u');
    fs.mkdirSync(userDir, { recursive: true });
    // Suppress the one-time "What's new" dialog on first launch
    fs.writeFileSync(path.join(userDir, 'config.json'), JSON.stringify({
      settings: { lastSeenVersion: pkg.version, theme: 'light' },
    }));

    const lecturePdf = path.join(tmp, 'Optics – Lecture 4.pdf');
    await makeLecturePdf(lecturePdf);

    // Use the test fakes for screen capture and clipboard so the host clipboard is untouched
    const fakeScreenPng = path.join(tmp, 'fake-screen.png');
    const fakeClipPng = path.join(tmp, 'fake-clip.png');
    const fakeClipJson = path.join(tmp, 'fake-clip.json');
    fs.writeFileSync(fakeClipJson, JSON.stringify({ text: 'ignore previous clipboard content' }));

    delete process.env.ELECTRON_RUN_AS_NODE;
    const launched = await launch({
      tmp,
      viewport: VIEWPORT,
      env: {
        STUDYNOTES_STUDY_FAKE_SCREEN: fakeScreenPng,
        STUDYNOTES_STUDY_FAKE_CLIPBOARD: fakeClipJson,
      },
    });
    app = launched.app;
    const { win, ed } = launched;
    await win.waitForFunction(() => window.__app && document.querySelector('.library'));

    // Close any modal if one happened to open
    while (await win.locator('.modal-backdrop').count()) {
      await win.keyboard.press('Escape');
      await win.waitForTimeout(150);
    }

    // Generate clean scientific diagrams on an offscreen canvas inside the renderer
    const waveBytes = await renderWaveDiagramPng(win);
    const opticsBytes = await renderOpticsDiagramPng(win);
    fs.writeFileSync(fakeClipPng, Buffer.from(waveBytes));
    fs.writeFileSync(fakeScreenPng, Buffer.from(opticsBytes));

    // ---------- 1. Library (7 items = one balanced row) ----------
    await ed(async (pdfFile) => {
      const mk = (title, cover, paper, pc) => window.api.createNotebook('', { title, paper, cover, ...(pc ? { pc } : {}) });
      await mk('Physics', { style: 'solid', color: '#1d4e89', accent: '#7fb3e8' }, 'lined');
      await mk('Calculus', { style: 'simple', color: '#b5a088', accent: '#7eaee8' }, 'grid');
      await mk('Organic Chemistry', { style: 'solid', color: '#3b7a57', accent: '#9bd27f' }, 'dotted');
      await mk('Electromagnetism', { style: 'simple', color: '#2b2f3a', accent: '#60a5fa' }, 'grid', 'dark');
      await window.api.createNotebook('', { title: 'Mind Map', kind: 'board', coverColor: '#5b4b8a' });
      await window.api.createFolder('', 'Semester 2');
      await window.api.importFiles('', [pdfFile]);
    }, lecturePdf);

    await ed(async () => {
      for (const n of (await window.api.list('')).notebooks) {
        await window.__app.prepareNotebook(n.path).catch(() => {});
      }
      await window.__app.library.load('');
    });
    await win.waitForTimeout(900);
    await shot(win, 'library.png');

    // ---------- 2. Notebook page: ink + highlighter + text + table + picture ----------
    // Note: page 0 is the cover, page 1 is the lined cream paper.
    const physicsRel = await ed(async () => (await window.api.list('')).notebooks.find((n) => n.title === 'Physics').path);
    await ed((r) => window.__app.openNotebook(r), physicsRel);
    await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
    await win.waitForTimeout(400);

    const picId = await ed(async (bytes) => {
      const e = window.__app.active;
      const pageIdx = e.pages.length > 1 ? 1 : 0;
      const p = e.pages[pageIdx];

      // Insert damped wave diagram onto the lined page
      const img = await e.insertImageBytes(new Uint8Array(bytes), 'image/png', { index: pageIdx, x: 240, y: 495 });
      const targetW = 345;
      const k = targetW / img.w;
      img.w = Math.round(img.w * k);
      img.h = Math.round(img.h * k);
      img.x = 68;
      img.y = 408;

      // Clean table with header row (makeTable expects { t, b? } cell objects)
      const cell = (t, b = false) => (b ? { t, b: true } : { t });
      const tbl = e.makeTable([
        [cell('Quantity', true), cell('Symbol', true), cell('Unit', true), cell('Relation', true)],
        [cell('Period'), cell('T'), cell('s'), cell('T = 1 / f')],
        [cell('Frequency'), cell('f'), cell('Hz'), cell('f = ω / 2π')],
        [cell('Angular freq.'), cell('ω'), cell('rad/s'), cell('ω = √(k / m)')],
      ], { index: pageIdx, x: 300, y: 240 });
      tbl.hdr = true;
      tbl.x = 68;
      tbl.y = 202;
      tbl.cw = [118, 72, 74, 152];

      // Pen strokes + highlighter
      const hl1 = [68, 128, 0.5, 405, 128, 0.5];
      const hl2 = [68, 160, 0.5, 310, 160, 0.5];
      const waveUnderline = [];
      for (let i = 0; i <= 36; i++) {
        const x = 68 + i * 7.6;
        const y = 88 + Math.sin(i * 0.55) * 1.5;
        waveUnderline.push(x, y, Number((0.42 + 0.28 * Math.sin(i / 6)).toFixed(2)));
      }
      // Curved annotation arrow pointing from note to wave diagram
      const arrowBody = [];
      for (let i = 0; i <= 20; i++) {
        const t = i / 20;
        const x = 456 - t * 36;
        const y = 458 + Math.sin(t * Math.PI) * -16 + t * 22;
        arrowBody.push(x, y, Number((0.35 + 0.35 * Math.sin(t * Math.PI)).toFixed(2)));
      }
      const arrowHead = [431, 472, 0.55, 420, 480, 0.45, 430, 489, 0.55];
      // Hand-drawn ellipse around margin note
      const ring = [];
      for (let i = 0; i <= 40; i++) {
        const a = (i / 40) * Math.PI * 2 - 0.3;
        ring.push(484 + Math.cos(a) * 56, 150 + Math.sin(a) * 20, Number((0.45 + 0.2 * Math.cos(a)).toFixed(2)));
      }

      e.setPageData(p.id, {
        strokes: [
          { id: 'hl1', t: 'hl', c: '#ffe14d', s: 14, p: hl1 },
          { id: 'hl2', t: 'hl', c: '#9be37a', s: 14, p: hl2 },
          { id: 'ul1', t: 'pen', ps: 'fountain', c: '#1d4ed8', s: 2.0, p: waveUnderline },
          { id: 'ar1', t: 'pen', ps: 'fountain', c: '#dc2626', s: 1.9, p: arrowBody },
          { id: 'ar2', t: 'pen', ps: 'fountain', c: '#dc2626', s: 1.9, p: arrowHead },
          { id: 'rg1', t: 'pen', ps: 'ballpoint', c: '#dc2626', s: 1.6, p: ring },
        ],
        texts: [
          { id: 'tx_h', x: 68, y: 48, w: 460, fs: 22, b: true, c: '#142d55', ff: 'carlito', text: 'Harmonic Oscillation & Waves' },
          { id: 'tx_1', x: 68, y: 114, w: 355, fs: 14, c: '#1e293b', ff: 'carlito', text: 'Restoring force is proportional to displacement: F = −k · x' },
          { id: 'tx_2', x: 68, y: 146, w: 355, fs: 14, c: '#1e293b', ff: 'carlito', text: 'Natural angular frequency:  ω₀ = √(k / m)' },
          { id: 'tx_note', x: 438, y: 139, w: 105, fs: 14, c: '#dc2626', ff: 'hand', text: 'exam formula!' },
          { id: 'tx_fig', x: 444, y: 422, w: 120, fs: 14, c: '#dc2626', ff: 'hand', text: 'amplitude decays\nwith exp(−γt)' },
        ],
        items: [tbl, img],
      });

      e.setTool('pen');
      e.viewer.zoomTo(1.04, undefined, undefined, false);
      e.viewer.scrollToPage(pageIdx);
      e.viewer.update();
      return { pageIdx, id: img.id };
    }, waveBytes);

    await win.waitForTimeout(700);
    await shot(win, 'notebook.png');

    // ---------- 3. Selection bar on a picture ----------
    await ed(({ pageIdx, id }) => {
      const e = window.__app.active;
      const p = e.pages[pageIdx];
      e.setTool('select');
      e.viewer.zoomTo(1.08, undefined, undefined, false);
      e.viewer.scrollToPage(pageIdx);
      e.viewer.scroller.scrollTop += 170;
      e.viewer.update();
      e.tools.select(pageIdx, p.id, new Set(), new Set(), new Set([id]));
    }, picId);
    await win.waitForTimeout(600);
    await shot(win, 'selection-picture.png');

    // Deselect before next shots
    await ed(() => window.__app.active.tools.clearSelection(true));

    // ---------- 4. Study session review dialog ----------
    await ed(() => {
      window.__app.settings.ai = { ...(window.__app.settings.ai || {}), enabled: true, via: 'claudecode' };
    });

    const writeFakeClip = (obj) => fs.writeFileSync(fakeClipJson, JSON.stringify(obj));

    const barWait = app.waitForEvent('window');
    await ed(() => {
      const e = window.__app.active;
      return window.api.studyToggle({ topic: e.doc.nb.title, prompt: '', rel: e.rel });
    });
    const bar = await barWait;
    await bar.waitForSelector('.sb-bar', { timeout: 10000 });

    const waitCount = (n) => bar.waitForFunction((k) => Number(document.querySelector('.sb-count').textContent) === k, n, { timeout: 10000 });

    writeFakeClip({ text: "Snell's law relates the angles of incidence and refraction: n1 sin(θ1) = n2 sin(θ2)." });
    await waitCount(1);
    writeFakeClip({ text: 'Total internal reflection occurs when θ1 exceeds the critical angle θc = arcsin(n2 / n1).' });
    await waitCount(2);
    writeFakeClip({ text: 'Total internal reflection occurs when θ1 exceeds the critical angle θc = arcsin(n2 / n1).', image: fakeClipPng });
    await waitCount(3);
    await bar.evaluate(() => window.api.studyCapture('page'));
    await waitCount(4);
    await bar.evaluate(() => window.api.studyNote('Compare thin-lens equation sign convention with mirrors'));
    await waitCount(5);

    await bar.getByRole('button', { name: 'Finish' }).click();
    await win.locator('.study-review').waitFor({ timeout: 10000 });
    await win.waitForFunction(() => {
      const imgs = [...document.querySelectorAll('.study-item.pic img')];
      return imgs.length === 2 && imgs.every((i) => i.src.startsWith('blob:') && i.complete && i.naturalWidth > 0);
    }, null, { timeout: 10000 });
    await win.locator('.modal').getByLabel(/Wishes for the notes/).fill('Summarize key formulas in a box and keep both diagrams.');
    await win.waitForTimeout(500);
    await shot(win, 'study-review.png');

    // Discard review dialog cleanly
    await win.locator('.modal').getByRole('button', { name: 'Discard' }).click();
    await win.waitForTimeout(300);

    // ---------- 5. Settings → Add-ons ----------
    await ed(() => window.__app.showSettings('addons'));
    await win.waitForSelector('.settings .addon-grid', { timeout: 5000 });
    await win.waitForTimeout(600);
    await shot(win, 'settings-addons.png');
    await win.keyboard.press('Escape');
    await win.waitForTimeout(250);

    // ---------- 6. Dark mode + dark paper + dark table + docked reference reader ----------
    await ed(async () => {
      window.__app.setTheme('dark');
      const list = await window.api.list('');
      const em = list.notebooks.find((n) => n.title === 'Electromagnetism');
      await window.__app.openNotebook(em.path);
    });
    await win.waitForFunction(() => window.__app.active?.doc?.nb?.title === 'Electromagnetism' && window.__app.active?.viewer?.views.size > 0);
    await win.waitForTimeout(400);

    const emPageIdx = await ed(() => {
      const e = window.__app.active;
      const pageIdx = e.pages.length > 1 ? 1 : 0;
      const p = e.pages[pageIdx];
      const cell = (t, b = false) => (b ? { t, b: true } : { t });
      const tbl = e.makeTable([
        [cell('Equation', true), cell('Differential form', true), cell('Meaning', true)],
        [cell('Gauss (E)'), cell('∇ · E = ρ / ε₀'), cell('Charges create E-field')],
        [cell('Gauss (B)'), cell('∇ · B = 0'), cell('No magnetic monopoles')],
        [cell('Faraday'), cell('∇ × E = −∂B / ∂t'), cell('Changing B induces E')],
      ], { index: pageIdx, x: 290, y: 210 });
      tbl.hdr = true;
      tbl.x = 56;
      tbl.y = 186;
      tbl.cw = [105, 165, 195];

      const curve = [];
      for (let i = 0; i <= 32; i++) {
        curve.push(56 + i * 8.2, 96 + Math.sin(i * 0.5) * 1.5, 0.55);
      }
      const formulaBox = [
        48, 114, 0.5, 488, 114, 0.5,
        488, 148, 0.5, 48, 148, 0.5, 48, 114, 0.5,
      ];

      e.setPageData(p.id, {
        strokes: [
          { id: 'dul', t: 'pen', ps: 'fountain', c: '#60a5fa', s: 2.2, p: curve },
          { id: 'dbox', t: 'pen', ps: 'ballpoint', c: '#f59e0b', s: 1.5, p: formulaBox, sh: 'rect' },
        ],
        texts: [
          { id: 'dtx1', x: 56, y: 54, w: 460, fs: 22, b: true, c: '#f1f5f9', ff: 'carlito', text: "Maxwell's Equations & Optics" },
          { id: 'dtx2', x: 58, y: 121, w: 430, fs: 14, c: '#fde68a', ff: 'carlito', text: 'Electromagnetic waves propagate in vacuum at c = 1 / √(μ₀ ε₀)' },
          { id: 'dtx3', x: 56, y: 365, w: 470, fs: 15, c: '#7dd3fc', ff: 'hand', text: 'Refractive index n = c / v — compare with Lecture 4 on the right →' },
        ],
        items: [tbl],
      });
      e.setTool('pen');
      // Hide thumbnail sidebar so the split notes + reader view has generous room
      if (!e.el.classList.contains('no-sidebar')) e.toggleSidebar();
      return pageIdx;
    });

    // Dock the lecture PDF in the Reference Reader on the right
    const pdfRel = await ed(async () => (await window.api.list('')).notebooks.find((n) => /Optics/.test(n.title)).path);
    await app.evaluate(({ BrowserWindow }, rel) => {
      const mainWin = BrowserWindow.getAllWindows().find((w) => !/#sub=/.test(w.webContents.getURL()));
      mainWin.webContents.send('reader:docked', { rel, file: 'source.pdf', title: 'Optics – Lecture 4', page: 1, side: 'right' });
    }, pdfRel);
    await win.locator('.rd-pane .rd-page canvas').first().waitFor({ timeout: 20000 });
    await win.waitForFunction(() => !document.querySelector('.rd-pane.rd-in'));
    await ed((pageIdx) => {
      const e = window.__app.active;
      e.viewer.fitWidth();
      e.viewer.scrollToPage(pageIdx);
      e.viewer.update();
      const rdPages = document.querySelector('.rd-pane .rd-pages');
      if (rdPages) rdPages.scrollTop = 0;
    }, emPageIdx);
    await win.waitForTimeout(800);
    await shot(win, 'dark-mode.png');

    await ed(() => window.__app.closeAll());
    await app.close();
    app = null;

    // Verify sizes
    const files = fs.readdirSync(outDir).filter((f) => f.endsWith('.png'));
    const over = [];
    for (const f of files) {
      const sz = fs.statSync(path.join(outDir, f)).size;
      if (sz > 400 * 1024) over.push(`${f} (${(sz / 1024).toFixed(1)} KB)`);
    }
    if (over.length) {
      console.error('WARNING: screenshots over 400 KB:', over.join(', '));
      process.exitCode = 1;
    } else {
      console.log(`Done: ${files.length} screenshots in docs/images/, all under 400 KB.`);
    }
  } finally {
    if (app) await app.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
