// End-to-end checks for v1.7 through the real UI.
// usage: xvfb-run -a -s "-screen 0 1600x1000x24" node test/e2e/v17.js
const { writeScannedPdf } = require('./fixtures/scanned-pdf');
const path = require('path');
const fs = require('fs');
const os = require('os');

const root = path.join(__dirname, '..', '..');
const out = path.join(root, 'test', 'out');
fs.mkdirSync(out, { recursive: true });
const { check, errors, finish } = require('./harness/report');
const { onDesktop, launch: launchApp } = require('./harness/app');
const { at: atPage } = require('./harness/page');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-v17-'));
const shot = (win, name) => win.screenshot({ path: path.join(out, `v17-${name}.png`) });

const launch = () => launchApp({ tmp, env: { STUDYNOTES_FAKE_INK: '1', STUDYNOTES_FAKE_DRIVE: path.join(tmp, 'drive') } });


(async () => {
  const sections = (process.env.ONLY || 'A,B,C,D,E,F,DARK,G,H,I,J,K,M,X,Y,U,L').split(',');
  let { app, win, ed } = await launch();
  const rel = await ed(async () => { const r = await window.api.createNotebook('', { title: 'v17', paper: 'blank', pageCount: 4 }); await window.__app.openNotebook(r); return r; });
  await win.waitForTimeout(600);
  // the add-on "Editable scans" is turned on once (its question is checked in J)
  await ed(() => { window.__app.settings.editableScans = true; });
  const pageData = () => ed(() => { const e = window.__app.active; return e.pageData(e.pages[0].id); });
  const setData = (d) => ed((d) => { const e = window.__app.active; e.setPageData(e.pages[0].id, { strokes: [], texts: [], items: [], ...d }); }, d);
  const at = (x, y, page = 0) => atPage(ed, x, y, page);
  const draw = async (pts, opt = {}) => {
    const [x0, y0] = await at(...pts[0]);
    await win.mouse.move(x0, y0); await win.mouse.down();
    for (const p of pts.slice(1)) { const [x, y] = await at(...p); await win.mouse.move(x, y, { steps: opt.steps || 4 }); }
    await win.mouse.up();
    await win.waitForTimeout(150);
  };

  // ===================================================================== A. library ↔ notebook keeps page and zoom
  if (sections.includes('A')) {
    await ed(() => window.__app.active.viewer.zoomTo(1.6, undefined, undefined, false));
    await win.waitForTimeout(300);
    await ed(() => window.__app.active.viewer.scrollToPage(2));
    await win.waitForTimeout(500);
    const before = await ed(() => ({ z: window.__app.active.viewer.zoom, i: window.__app.active.viewer.currentIndex }));
    await ed(() => window.__app.showLibrary());
    await win.waitForTimeout(500);
    // open it again from the library (a click on its card)
    await win.locator('.nb-card, .card', { hasText: 'v17' }).first().click();
    await win.waitForTimeout(1200);
    const after = await ed(() => ({ z: window.__app.active.viewer.zoom, i: window.__app.active.viewer.currentIndex }));
    check('A: library → notebook: same page and zoom', Math.abs(after.z - before.z) < 0.01 && after.i === before.i, JSON.stringify({ before, after }));
    await ed(() => { const v = window.__app.active.viewer; v.fitWidth(); v.scrollToPage(0); });
    await win.waitForTimeout(300);
  }

  // ===================================================================== B. objects dragged onto the next page
  if (sections.includes('B')) {
    await ed(() => { const v = window.__app.active.viewer; v.fitWidth(); });
    await win.waitForTimeout(300);
    const pid = await ed(() => window.__app.active.pages.map((p) => p.id));
    await ed((ids) => { const e = window.__app.active; e.setPageData(ids[1], { strokes: [], texts: [{ id: 'old', x: 100, y: 100, w: 200, fs: 12, c: '#000', text: 'already here' }], items: [] }); }, pid);
    await setData({ strokes: [{ id: 's1', t: 'pen', c: '#000', s: 2, p: [120, 760, 0.5, 220, 770, 0.5] }],
      items: [{ id: 'tb', type: 'table', x: 100, y: 700, cw: [100, 100], cells: [['a', 'b'], ['c', 'd']], fs: 12 }] });
    await win.waitForTimeout(300);
    await ed(() => { const v = window.__app.active.viewer; v.zoomTo(0.8, undefined, undefined, false); });
    await win.waitForTimeout(300);
    await ed(() => { const v = window.__app.active.viewer; v.scroller.scrollTop = v.layout[0].y + 500 * v.zoom; });
    await win.waitForTimeout(300);
    await ed(() => { const e = window.__app.active; e.setTool('select'); e.tools.select(0, e.pages[0].id, new Set(['s1']), new Set(), new Set(['tb'])); });
    await win.waitForTimeout(200);
    const [x0, y0] = await at(150, 765);
    await win.mouse.move(x0, y0); await win.mouse.down();
    const [x1, y1] = await at(150, 760 + 300);
    await win.mouse.move(x1, y1, { steps: 8 });
    const front = await ed(() => !!document.querySelector('.page.drag-front'));
    await win.mouse.up();
    await win.waitForTimeout(400);
    const d = await ed((ids) => { const e = window.__app.active; return [e.pageData(ids[0]), e.pageData(ids[1])]; }, pid);
    const moved = d[0].items.length === 0 && d[0].strokes.length === 0 && d[1].items.length === 1 && d[1].strokes.length === 1;
    const onTop = moved && d[1].items[0].z >= 1;
    await ed(() => window.__app.active.undo());
    const u = await ed((ids) => { const e = window.__app.active; return [e.pageData(ids[0]).items.length, e.pageData(ids[1]).items.length]; }, pid);
    check('B: dragged onto the next page: stays in front while dragging, moves to that page on top, one undo', front && moved && onTop && u[0] === 1 && u[1] === 0,
      JSON.stringify({ front, p0: [d[0].items.length, d[0].strokes.length], p1: [d[1].items.length, d[1].strokes.length], z: d[1].items[0] && d[1].items[0].z, y: d[1].items[0] && d[1].items[0].y, u }));
    await ed(() => window.__app.active.tools.clearSelection());
  }

  // ===================================================================== C. eyedropper
  if (sections.includes('C')) {
    await ed(() => { const v = window.__app.active.viewer; v.fitWidth(); v.scrollToPage(0); });
    await win.waitForTimeout(300);
    await setData({ strokes: [
      { id: 'r', t: 'pen', ps: 'marker', c: '#d62828', s: 30, p: [150, 150, 0.5, 250, 150, 0.5], np: 1 },
      { id: 'b', t: 'pen', ps: 'marker', c: '#1a4fd6', s: 30, p: [150, 260, 0.5, 250, 260, 0.5], np: 1 },
    ] });
    await win.waitForTimeout(400);
    await ed(() => { window.__app.toolState.pen.color = '#000000'; window.__app.active.setTool('pen'); });
    await win.mouse.move(5, 5);
    await win.keyboard.press('i');
    const tool1 = await ed(() => (window.__app.active.picking ? 'picking' : window.__app.toolState.tool));
    let [x, y] = await at(200, 150);
    await win.mouse.click(x, y);
    await win.waitForTimeout(400);
    const a = await ed(() => ({ c: window.__app.toolState.pen.color, tool: window.__app.toolState.tool }));
    // Alt + click with the highlighter: picks for the highlighter, no switch
    await ed(() => window.__app.active.setTool('hl'));
    [x, y] = await at(200, 260);
    await win.keyboard.down('Alt');
    const altCursor = await ed(() => document.querySelector('.editor').classList.contains('alt-pick'));
    await win.mouse.click(x, y);
    await win.keyboard.up('Alt');
    await win.waitForTimeout(400);
    const b = await ed(() => ({ c: window.__app.toolState.hl.color, tool: window.__app.toolState.tool, n: window.__app.active.pageData(window.__app.active.pages[0].id).strokes.length }));
    // the eyedropper button next to the colours (tool options)
    await ed(() => { window.__app.toolState.pen.color = '#000000'; window.__app.active.setTool('pen'); });
    await win.locator('.opt-swatch.pick').first().click();
    [x, y] = await at(200, 150);
    await win.mouse.click(x, y);
    await win.waitForTimeout(400);
    const viaBtn = await ed(() => window.__app.toolState.pen.color);
    check('C: eyedropper button in the colour options', viaBtn === '#d62828', viaBtn);
    // empty paper: the pixel on screen
    await ed(() => window.__app.active.setTool('pen'));
    await win.keyboard.press('i');
    [x, y] = await at(420, 300);
    await win.mouse.click(x, y);
    await win.waitForTimeout(500);
    const paper = await ed(() => window.__app.toolState.pen.color);
    check('C: eyedropper on empty paper takes the screen colour', /^#[0-9a-f]{6}$/.test(paper) && paper !== '#d62828' && parseInt(paper.slice(1, 3), 16) > 200, paper);
    check('C: eyedropper: I + click picks for the pen and goes back to it; Alt + click picks for the highlighter',
      tool1 === 'picking' && a.c === '#d62828' && a.tool === 'pen' && altCursor && b.c === '#1a4fd6' && b.tool === 'hl' && b.n === 2, JSON.stringify({ tool1, a, altCursor, b }));
  }

  // ===================================================================== D. scan → editable text
  if (sections.includes('D')) {
    await ed(() => { const v = window.__app.active.viewer; v.fitWidth(); v.scrollToPage(0); window.__app.active.setTool('select'); });
    // a "scan": paper-coloured picture with printed text in three fonts
    await ed(async () => {
      const e = window.__app.active;
      const S = 2.5, W = 500, H = 260;
      const cv = document.createElement('canvas'); cv.width = W * S; cv.height = H * S;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#f1ece0'; ctx.fillRect(0, 0, cv.width, cv.height);
      for (let i = 0; i < 9000; i++) { ctx.fillStyle = `rgba(0,0,0,${Math.random() * 0.05})`; ctx.fillRect(Math.random() * cv.width, Math.random() * cv.height, 2, 2); }
      await document.fonts.load('700 30px "SN Sans"'); await document.fonts.load('400 30px "SN Serif"'); await document.fonts.load('400 30px "SN Sans"');
      ctx.fillStyle = '#1a1a1a'; ctx.font = `700 ${22 * S}px "SN Sans"`; ctx.fillText('Rental Agreement', 20 * S, 40 * S);
      ctx.fillStyle = '#222'; ctx.font = `400 ${14 * S}px "SN Serif"`;
      ctx.fillText('The tenant agrees to pay the monthly rent of 650 euros', 20 * S, 85 * S);
      ctx.fillText('before the third working day of each month.', 20 * S, 108 * S);
      ctx.fillStyle = '#123a8a'; ctx.font = `400 ${13 * S}px "SN Sans"`; ctx.fillText('Der Mieter zahlt die Kaution in drei Raten.', 20 * S, 150 * S);
      ctx.fillStyle = '#222'; ctx.fillText('Арендатор обязуется бережно относиться к квартире.', 20 * S, 185 * S);
      const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
      const src = await window.api.writeAsset(e.rel, new Uint8Array(await blob.arrayBuffer()), 'png');
      e.setPageData(e.pages[0].id, { strokes: [], texts: [], items: [{ id: 'scan', type: 'img', x: 40, y: 60, w: W, h: H, src }] });
    });
    await win.waitForTimeout(500);
    await win.waitForTimeout(300);
    const r0 = await ed(() => window.__app.active.viewer.pageClientRect(0));
    const z0 = await ed(() => window.__app.active.viewer.zoom);
    const ph = await ed(() => window.__app.active.pageData(window.__app.active.pages[0].id).items[0].h);
    const clipZ = { x: r0.left + 25 * z0, y: r0.top + 55 * z0, width: 530 * z0, height: Math.min(ph + 10, 760) * z0 };
    const tag = process.env.SN_TAG || 'real';
    await win.screenshot({ path: path.join(out, `v17-${tag}-before.png`), clip: clipZ });
    await ed(() => { window.__mk = window.__app.active.makePageEditable(0); });
    await ed(() => window.__mk);
    const d = await pageData();
    const texts = d.texts.map((t) => ({ text: t.text, ff: t.ff, b: !!t.b, c: t.c, fs: t.fs, x: t.x, y: t.y }));
    const patch = d.items.find((it) => it.id !== 'scan');
    // (the two lines of the English paragraph are one box)
    const want = ['Rental Agreement', 'The tenant agrees to pay the monthly rent of 650 euros\nbefore the third working day of each month.', 'Der Mieter zahlt die Kaution in drei Raten.', 'Арендатор обязуется бережно относиться к квартире.'];
    const okText = want.every((w, k) => texts[k] && texts[k].text === w);
    const okFont = texts.length === 4 && texts[0].ff === 'sans' && texts[0].b && texts[1].ff === 'serif' && texts[2].ff === 'sans';
    const hex = (c) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16));
    const near = (a, b) => hex(a).every((v, k) => Math.abs(v - hex(b)[k]) < 40);
    const okColor = texts.length === 4 && near(texts[2].c, '#123a8a') && near(texts[1].c, '#222222');
    const okSize = texts.length === 4 && Math.abs(texts[0].fs - 22) < 2.5 && Math.abs(texts[1].fs - 14) < 1.6;
    // where the text was, the cleaned picture is paper now
    const darkest = patch ? await ed(async (it) => {
      const e = window.__app.active;
      const img = await createImageBitmap(await (await fetch(e.assetUrl(it.src))).blob());
      const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
      const ctx = cv.getContext('2d'); ctx.drawImage(img, 0, 0);
      const px = ctx.getImageData(0, 0, cv.width, cv.height).data;
      let min = 255;
      // (only the painted pixels: the rest of the patch is transparent)
      for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 128) min = Math.min(min, 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
      return Math.round(min);
    }, patch) : 0;
    // the patch covers only the letters: paper next to a line (right of the
    // title) stays the original picture, nothing is re-encoded
    const clear = patch ? await ed(async ([it, P]) => {
      const e = window.__app.active;
      const img = await createImageBitmap(await (await fetch(e.assetUrl(it.src))).blob());
      const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
      const ctx = cv.getContext('2d'); ctx.drawImage(img, 0, 0);
      const px = ctx.getImageData(0, 0, cv.width, cv.height).data;
      let n0 = 0;
      for (let i = 3; i < px.length; i += 4) if (px[i] === 0) n0++;
      const x = Math.round(((P[0] - it.x) / it.w) * img.width), y = Math.round(((P[1] - it.y) / it.h) * img.height);
      const inside = x >= 0 && y >= 0 && x < img.width && y < img.height;
      return { png: /\.png$/.test(it.src), share: n0 / (px.length / 4), inside, alphaAt: inside ? px[(y * img.width + x) * 4 + 3] : -1 };
    }, [patch, [40 + 330, 60 + 30]]) : null;
    check('D: scan → text: all lines recognised (EN, DE, RU)', okText, JSON.stringify(texts.map((t) => t.text)));
    check('D: scan → text: matching font, size and colour', okFont && okSize && okColor, JSON.stringify(texts.map((t) => [t.ff, t.b, t.fs, t.c])));
    check('D: scan → text: the printed text is gone from the picture (no dark leftovers)', !!patch && darkest > 150, `darkest ${darkest}`);
    check('D: scan → text: the cleaned patch is transparent outside the letters (PNG, paper beside a line untouched)', !!clear && clear.png && clear.share > 0.5 && clear.inside && clear.alphaAt === 0, JSON.stringify(clear));
    await win.waitForTimeout(500);
    const r = await ed(() => window.__app.active.viewer.pageClientRect(0));
    const z = await ed(() => window.__app.active.viewer.zoom);
    await win.screenshot({ path: path.join(out, 'v17-scan.png'), clip: { x: r.left + 30 * z, y: r.top + 50 * z, width: 520 * z, height: 280 * z } });
    // the exported PDF wraps the text like the screen (the paragraph stays two lines)
    {
      await ed(() => window.__app.active.flush());
      const exp = path.join(tmp, 'v17-scan.pdf');
      await ed(([a, b]) => window.api.exportTo(a, null, b), [rel, exp]);
      const txt = require('child_process').execFileSync('pdftotext', ['-enc', 'UTF-8', '-layout', '-f', '1', '-l', '1', exp, '-']).toString();
      const rows = txt.split('\n').map((x) => x.trim()).filter(Boolean);
      const first = rows.find((x) => x.includes('The tenant agrees')) || '';
      check('D: export wraps like the screen (paragraph line 1 complete in the PDF)', /650 euros$/.test(first) && rows.some((x) => x.startsWith('before the third working day')), JSON.stringify(rows.slice(0, 6)));
    }
    // undo removes everything in one step
    await ed(() => window.__app.active.undo());
    const u = await pageData();
    check('D: one undo step', u.texts.length === 0 && u.items.length === 1, JSON.stringify([u.texts.length, u.items.length]));

    // a table cell: the borders right next to the text stay in the picture
    // (cleaning paints the letters only, plan 1.3)
    const T = await ed(async () => {
      const e = window.__app.active;
      const S = 2.5, W = 500, H = 200;
      const cv = document.createElement('canvas'); cv.width = W * S; cv.height = H * S;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#f1ece0'; ctx.fillRect(0, 0, cv.width, cv.height);
      await document.fonts.load('400 30px "SN Sans"');
      ctx.fillStyle = '#222'; ctx.font = `400 ${22 * S}px "SN Sans"`; ctx.textBaseline = 'alphabetic';
      const tx = 150, base = 250, word = 'Number of rooms';
      ctx.fillText(word, tx, base);
      const tw = Math.ceil(ctx.measureText(word).width);
      // borders (3 px): 5 px under the baseline (no descenders) and 16 px
      // after the last letter – both closer than the padding around a line
      const bottom = base + 5, right = tx + tw + 16, top = base - 90;
      ctx.fillStyle = '#333';
      ctx.fillRect(right, top, 3, 200);
      ctx.fillRect(40, bottom, right - 40, 3);
      const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
      const src = await window.api.writeAsset(e.rel, new Uint8Array(await blob.arrayBuffer()), 'png');
      e.setPageData(e.pages[0].id, { strokes: [], texts: [], items: [{ id: 'scan', type: 'img', x: 40, y: 60, w: W, h: H, src }] });
      // points on the borders and in the letters, in page units
      const pg = (x, y) => [40 + x / S, 60 + y / S];
      return {
        border: [pg(right + 1.5, base - 40), pg(right + 1.5, base - 20), pg(right + 1.5, base - 5), pg(tx + 30, bottom + 1.5), pg(tx + tw / 2, bottom + 1.5), pg(tx + tw - 30, bottom + 1.5)],
        text: [pg(tx, base - 60), pg(tx + tw, base + 1)],
      };
    });
    await win.waitForTimeout(500);
    await ed(() => { window.__mk = window.__app.active.makePageEditable(0); });
    await ed(() => window.__mk);
    const dT = await pageData();
    const patchT = dT.items.find((it) => it.id !== 'scan');
    const cell = patchT ? await ed(async ([it, P]) => {
      const e = window.__app.active;
      const img = await createImageBitmap(await (await fetch(e.assetUrl(it.src))).blob());
      const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
      const ctx = cv.getContext('2d'); ctx.drawImage(img, 0, 0);
      const px = ctx.getImageData(0, 0, cv.width, cv.height).data;
      const xy = (p) => [Math.round(((p[0] - it.x) / it.w) * img.width), Math.round(((p[1] - it.y) / it.h) * img.height)];
      const alpha = P.border.map((p) => { const [x, y] = xy(p); return x >= 0 && y >= 0 && x < img.width && y < img.height ? px[(y * img.width + x) * 4 + 3] : 0; });
      // the letters: painted, and as light as paper
      const [x0, y0] = xy(P.text[0]), [x1, y1] = xy(P.text[1]);
      let painted = 0, min = 255;
      for (let y = Math.max(0, y0); y < Math.min(img.height, y1); y++) for (let x = Math.max(0, x0); x < Math.min(img.width, x1); x++) {
        const i = (y * img.width + x) * 4;
        if (px[i + 3] > 128) { painted++; min = Math.min(min, 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]); }
      }
      return { alpha, painted, min: Math.round(min) };
    }, [patchT, T]) : null;
    check('D: table cell: the text is read and painted over', dT.texts.some((t) => t.text === 'Number of rooms') && !!cell && cell.painted > 500 && cell.min > 150, JSON.stringify([dT.texts.map((t) => t.text), cell && [cell.painted, cell.min]]));
    check('D: table cell: the borders next to the text are not painted over (patch transparent there)', !!cell && cell.alpha.every((v) => v === 0), JSON.stringify(cell && cell.alpha));
    await shot(win, 'cell');
    await ed(() => window.__app.active.undo());
  }

  // ===================================================================== E. handwriting → text (fake recognizer outside Windows)
  if (sections.includes('E') && onDesktop('E: handwriting', 'requires the fake desktop recognizer')) {
    await setData({ strokes: [
      { id: 'w1', t: 'pen', c: '#1a4fd6', s: 2, p: [100, 400, 0.5, 130, 390, 0.5, 160, 405, 0.5] },
      { id: 'w2', t: 'pen', c: '#1a4fd6', s: 2, p: [180, 400, 0.5, 210, 392, 0.5, 240, 404, 0.5] },
    ] });
    await ed(() => { const e = window.__app.active; e.setTool('select'); e.tools.select(0, e.pages[0].id, new Set(['w1', 'w2']), new Set()); });
    await win.waitForTimeout(200);
    await win.locator('.sel-toolbar button, .chip', { hasText: 'Copy as text' }).first().click();
    await win.waitForTimeout(600);
    const clip = await app.evaluate(({ clipboard }) => clipboard.readText());
    await win.locator('.chip', { hasText: 'To text' }).first().click();
    await win.waitForTimeout(600);
    const d = await pageData();
    // (Google is the default engine: it reads the strokes of a line together – fake: "gwordN")
    check('E: handwriting → "Copy as text" and "To text" (text box in the ink colour, ink removed, one undo)',
      clip === 'gword1 gword2' && d.strokes.length === 0 && d.texts.length === 1 && d.texts[0].text === 'gword1 gword2' && d.texts[0].c === '#1a4fd6',
      JSON.stringify({ clip, s: d.strokes.length, t: d.texts.map((q) => [q.text, q.c, q.fs]) }));
    await ed(() => window.__app.active.undo());
    const u = await pageData();
    check('E: undo brings the handwriting back', u.strokes.length === 2 && u.texts.length === 0);
  }

  // ===================================================================== F. lasso around part of a scan → only those lines
  if (sections.includes('F')) {
    await ed(async () => {
      const e = window.__app.active;
      const S = 2.5, W = 400, H = 120;
      const cv = document.createElement('canvas'); cv.width = W * S; cv.height = H * S;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.fillStyle = '#111'; ctx.font = `400 ${14 * S}px "SN Serif"`;
      ctx.fillText('First line stays a picture', 10 * S, 30 * S);
      ctx.fillText('Second line becomes text', 10 * S, 80 * S);
      const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
      const src = await window.api.writeAsset(e.rel, new Uint8Array(await blob.arrayBuffer()), 'png');
      e.viewer.fitWidth(); e.viewer.scrollToPage(0);
      e.setPageData(e.pages[0].id, { strokes: [], texts: [], items: [{ id: 'scan2', type: 'img', x: 60, y: 120, w: W, h: H, src }] });
      e.setTool('lasso');
    });
    await win.waitForTimeout(400);
    // lasso option "Text area", rectangle around the second line only (page y 120+55 … 120+90)
    await win.locator('.opt-chip', { hasText: 'Text area' }).click();
    const offered = await ed(() => window.__app.toolState.lasso.mode === 'text' ? 1 : 0);
    await draw([[55, 170], [470, 215]], { steps: 6 });
    await win.waitForTimeout(400);
    await win.waitForFunction(() => window.__app.active.pageData(window.__app.active.pages[0].id).texts.length > 0, null, { timeout: 60000 }).catch(() => {});
    const d = await pageData();
    check('F: lasso option "Text area": rectangle on a scan converts only that line', offered > 0 && d.texts.length === 1 && d.texts[0].text === 'Second line becomes text',
      JSON.stringify({ offered, t: d.texts.map((q) => q.text) }));
  }

  // ===================================================================== DARK. successive Text area selections on a dark picture
  if (sections.includes('DARK')) {
    await ed(async () => {
      const e = window.__app.active;
      const cv = document.createElement('canvas');
      cv.width = 1200; cv.height = 520;
      const ctx = cv.getContext('2d');
      ctx.scale(4, 4);
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, 300, 130);
      ctx.fillStyle = '#f00'; ctx.font = 'bold 47px sans-serif';
      ctx.fillText('GARDEN', 18, 59);
      ctx.fillStyle = '#fff'; ctx.font = 'bold 27px sans-serif';
      ctx.fillText('FLOWERS', 18, 110);
      const blob = await new Promise((resolve) => cv.toBlob(resolve, 'image/png'));
      const src = await window.api.writeAsset(e.rel, new Uint8Array(await blob.arrayBuffer()), 'png');
      e.viewer.fitWidth(); e.viewer.scrollToPage(0);
      e.setPageData(e.pages[0].id, { strokes: [], texts: [], items: [{ id: 'dark-picture', type: 'img', x: 60, y: 120, w: 300, h: 130, src, lay: 'f', z: 1 }] });
      e.setTool('lasso');
      const convert = e.makePageEditable.bind(e);
      e.makePageEditable = (...args) => { window.__darkPictureOcr = convert(...args); return window.__darkPictureOcr; };
    });
    await win.locator('.opt-chip', { hasText: 'Text area' }).click();
    const convert = async (start, end) => {
      await ed(() => { delete window.__darkPictureOcr; });
      await draw([start, end], { steps: 6 });
      await ed(() => window.__darkPictureOcr);
      return (await pageData()).texts.map((t) => t.text.trim().toUpperCase());
    };
    const first = await convert([63, 125], [355, 190]);
    check('DARK: red lettering becomes editable', first.length === 1 && first[0] === 'GARDEN', JSON.stringify(first));
    const maxChannel = await ed(async () => {
      const e = window.__app.active;
      const items = e.pageData(e.pages[0].id).items;
      const cv = document.createElement('canvas');
      cv.width = 1200; cv.height = 260;
      const ctx = cv.getContext('2d');
      ctx.scale(4, 4);
      // Recompose just the pictures in the same order as the page, excluding text boxes.
      for (const el of document.querySelectorAll('.img-item')) {
        const it = items.find((item) => item.id === el.dataset.id);
        if (!it) continue;
        const img = await createImageBitmap(await (await fetch(e.assetUrl(it.src))).blob());
        ctx.drawImage(img, it.x - 60, it.y - 120, it.w, it.h);
        img.close();
      }
      const { data } = ctx.getImageData(0, 0, cv.width, cv.height);
      let max = 0;
      for (let i = 0; i < data.length; i += 4) max = Math.max(max, data[i], data[i + 1], data[i + 2]);
      return max;
    });
    check('DARK: the picture under the editable lettering is black', maxChannel <= 20, `max RGB channel ${maxChannel}`);
    const start = await ed(() => {
      const e = window.__app.active;
      const box = e.viewer.view(0).el.querySelector('.textbox');
      if (!box) return [63, 125];
      const p = e.viewer.pageClientRect(0), b = box.getBoundingClientRect();
      return [(b.left - p.left - 2) / e.viewer.zoom, (b.top - p.top) / e.viewer.zoom];
    });
    const second = await convert(start, [355, 246]);
    check('DARK: a second selection reads only the remaining word', second.length === 2 && second[0] === 'GARDEN' && second[1] === 'FLOWERS', JSON.stringify(second));
    await ed(() => { delete window.__app.active.makePageEditable; delete window.__darkPictureOcr; });
  }

  // ===================================================================== G. PDF page: lasso on printed text → editable (only that part is rendered)
  if (sections.includes('G')) {
    const { PDFDocument, StandardFonts } = require('pdf-lib');
    const doc = await PDFDocument.create();
    const pg = doc.addPage([595, 842]);
    const font = await doc.embedFont(StandardFonts.TimesRoman);
    pg.drawText('Invoice number 4711', { x: 60, y: 760, size: 18, font });
    pg.drawText('Total amount due: 120 EUR', { x: 60, y: 720, size: 14, font });
    const pdfFile = path.join(tmp, 'Invoice.pdf');
    fs.writeFileSync(pdfFile, await doc.save());
    await ed(async (f) => { const [r] = await window.api.importFiles('', [f]); await window.__app.openNotebook(r); }, pdfFile);
    await win.waitForTimeout(1200);
    await ed(() => { const e = window.__app.active; e.viewer.fitWidth(); e.viewer.scrollToPage(0); window.__app.toolState.lasso = { mode: 'text' }; e.setTool('lasso'); });
    await win.waitForTimeout(500);
    // around the first line only (PDF y 760 → page y ≈ 842-760-18)
    await draw([[50, 55], [330, 90]], { steps: 6 });
    const offered = 1;
    await win.waitForTimeout(300);
    await win.waitForFunction(() => window.__app.active.pageData(window.__app.active.pages[0].id).texts.length > 0, null, { timeout: 60000 }).catch(() => {});
    const d = await ed(() => { const e = window.__app.active; return e.pageData(e.pages[0].id); });
    check('G: PDF page: text-area rectangle → that line becomes a serif text box at its place',
      offered > 0 && d.texts.length === 1 && d.texts[0].text === 'Invoice number 4711' && d.texts[0].ff === 'serif' && Math.abs(d.texts[0].fs - 18) < 1.5 && Math.abs(d.texts[0].x - 60) < 3,
      JSON.stringify({ offered, t: d.texts.map((q) => [q.text, q.ff, q.fs, q.x, q.y]) }));
  }

  // ===================================================================== H. screenshot-like text: big letters, umlauts, one typeface
  if (sections.includes('H')) {
    await ed(async () => {
      const e = window.__app.active;
      const S = 5, W = 520, H = 120;
      const cv = document.createElement('canvas'); cv.width = W * S; cv.height = H * S;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height);
      await document.fonts.load('700 30px "SN Sans"'); await document.fonts.load('400 30px "SN Sans"');
      ctx.fillStyle = '#111'; ctx.font = `700 ${16 * S}px "SN Sans"`; ctx.fillText('Grundlagen pn-Übergang', 10 * S, 25 * S);
      ctx.font = `400 ${11 * S}px "SN Sans"`;
      ctx.fillText('(a) Zeichen Sie für einen pn-Übergang die Raumladung', 18 * S, 55 * S);
      ctx.fillText('und den Feldstärkeverlauf bei thermischem Gleichgewicht.', 18 * S, 75 * S);
      ctx.fillText('Wo lässt sich an den Diagrammen die Spannung ablesen?', 18 * S, 95 * S);
      const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
      const src = await window.api.writeAsset(e.rel, new Uint8Array(await blob.arrayBuffer()), 'png');
      const id = e.pages.find((p) => p.kind !== 'pdf') ? e.pages.find((p) => p.kind !== 'pdf').id : e.pages[0].id;
      e.setPageData(e.pages[0].id, { strokes: [], texts: [], items: [{ id: 'shot', type: 'img', x: 30, y: 60, w: W, h: H, src }] });
      void id;
    });
    await win.waitForTimeout(400);
    await ed(() => { window.__mk = window.__app.active.makePageEditable(0, { poly: [[25, 55], [560, 55], [560, 185], [25, 185]] }); });
    await win.waitForTimeout(300);
    await ed(() => window.__mk);
    const d = await ed(() => { const e = window.__app.active; return e.pageData(e.pages[0].id); });
    const t = d.texts.slice().sort((a, b) => a.y - b.y);
    const want = ['Grundlagen pn-Übergang', '(a) Zeichen Sie für einen pn-Übergang die Raumladung\nund den Feldstärkeverlauf bei thermischem Gleichgewicht.\nWo lässt sich an den Diagrammen die Spannung ablesen?'];
    check('H: big screenshot text with umlauts is read exactly', want.every((w, k) => t[k] && t[k].text === w), JSON.stringify(t.map((q) => q.text)));
    check('H: one typeface for all lines, only the heading bold', t.length === 2 && t.every((q) => q.ff === t[0].ff) && t[0].ff === 'sans' && !!t[0].b && t.slice(1).every((q) => !q.b && !q.i),
      JSON.stringify(t.map((q) => [q.ff, !!q.b, !!q.i, q.fs])));
  }

  // ===================================================================== I. match the document
  if (sections.includes('I')) {
    await ed(() => {
      const e = window.__app.active;
      e.setPageData(e.pages[0].id, { strokes: [], items: [], texts: [
        { id: 'scan', x: 80, y: 80, w: 200, fs: 14, c: '#333333', ff: 'opensans', text: 'From the scan', look: 0.42, fx: 0.42, aw: true },
        { id: 'new', x: 80, y: 200, w: 200, fs: 14, c: '#333333', ff: 'opensans', text: 'Typed later' },
      ] });
    });
    await win.waitForTimeout(250);
    const filterOf = (id) => ed((id) => getComputedStyle(document.querySelector(`.textbox[data-id="${id}"]`)).filter, id);
    check('I: scanned text is drawn as soft as the scan', /blur\(0\.42px\)/.test(await filterOf('scan')), await filterOf('scan'));
    await ed(() => { const e = window.__app.active; e.setTool('select'); e.tools.select(0, e.pages[0].id, new Set(), new Set(['new'])); });
    await win.waitForSelector('.text-bar .tb-btn[title^="Match the document"]');
    await win.click('.text-bar .tb-btn[title^="Match the document"]');
    await win.waitForTimeout(250);
    const t1 = await ed(() => { const e = window.__app.active; return e.pageData(e.pages[0].id).texts.find((t) => t.id === 'new'); });
    check('I: the button gives typed text the look of the scan next to it', t1.fx === 0.42 && /blur/.test(await filterOf('new')), JSON.stringify(t1));
    await ed(() => { const e = window.__app.active; e.editText(e.pages[0].id, 'new'); });
    await win.waitForTimeout(150);
    check('I: sharp while editing', !/blur/.test(await filterOf('new')), await filterOf('new'));
    await ed(() => { const e = window.__app.active; document.activeElement.blur(); e.setTool('select'); e.tools.select(0, e.pages[0].id, new Set(), new Set(['new'])); });
    await win.waitForSelector('.text-bar .tb-btn[title^="Matched to the document"]');
    await win.click('.text-bar .tb-btn[title^="Matched to the document"]');
    await win.waitForTimeout(250);
    const t2 = await ed(() => { const e = window.__app.active; return e.pageData(e.pages[0].id).texts.find((t) => t.id === 'new'); });
    check('I: clicked again: sharp text', !t2.fx && !/blur/.test(await filterOf('new')), JSON.stringify(t2));
  }

  // ===================================================================== J. handwriting
  const picture = (draw, W = 520, H = 170) => ed(async ([code, W, H]) => {
    const e = window.__app.active;
    const S = 4;
    const cv = document.createElement('canvas'); cv.width = W * S; cv.height = H * S;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#f7f6f2'; ctx.fillRect(0, 0, cv.width, cv.height);
    await (0, eval)(code)(ctx, S);
    const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
    const src = await window.api.writeAsset(e.rel, new Uint8Array(await blob.arrayBuffer()), 'png');
    e.viewer.fitWidth(); e.viewer.scrollToPage(0);
    e.setPageData(e.pages[0].id, { strokes: [], texts: [], items: [{ id: 'pic', type: 'img', x: 30, y: 60, w: W, h: H, src }] });
  }, [draw.toString(), W, H]);
  // test fonts (decorative / comic: OFL, test/fixtures/fonts)
  const loadTestFonts = () => ed(async (list) => {
    for (const [name, b64] of list) {
      if ([...document.fonts].some((f) => f.family === name)) continue;
      const bin = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      const ff = new FontFace(name, bin.buffer); await ff.load(); document.fonts.add(ff);
    }
  }, [['TLobster', 'lobster-latin-400-normal'], ['TBangers', 'bangers-latin-400-normal'], ['TComic', 'comic-neue-latin-400-normal']]
    .map(([n, f]) => [n, fs.readFileSync(path.join(root, 'test', 'fixtures', 'fonts', f + '.woff')).toString('base64')]));
  const recognise = async () => {
    await win.waitForTimeout(300);
    await ed(() => { window.__ocrDebug = []; window.__mk = window.__app.active.makePageEditable(0); });
    await win.waitForTimeout(300);
    await ed(() => window.__mk);
    if (process.env.DBG) console.log(JSON.stringify(await ed(() => ({ hand: window.__ocrDebug.hand, lightDbg: window.__ocrDebug.light }))));
    return ed(() => { const e = window.__app.active; return e.pageData(e.pages[0].id).texts.slice().sort((a, b) => a.y - b.y); });
  };
  if (sections.includes('J')) {
    // add-on off: "Make text editable" asks to turn it on first
    await ed(() => { window.__app.settings.editableScans = false; });
    await picture(async (ctx, S) => { ctx.fillStyle = '#222'; ctx.font = `${20 * S}px sans-serif`; ctx.fillText('Short test line', 20 * S, 60 * S); });
    await ed(() => { window.__mk = window.__app.active.makePageEditable(0); });
    const ask = win.locator('.modal-actions .btn', { hasText: 'Turn on' });
    await ask.waitFor({ timeout: 5000 }).catch(() => {});
    check('J: the add-on "Editable scans" is offered before its first use', await ask.count() === 1);
    if (await ask.count()) await ask.click();
    await win.waitForTimeout(400);
    await ed(() => window.__mk);
    check('J: … and stays on afterwards', await ed(() => window.__app.settings.editableScans === true));
    await picture(async (ctx, S) => {
      await document.fonts.load('400 30px "SN Caveat"');
      ctx.fillStyle = '#1d2a6b';
      let seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
      const lines = ['Liebe Anna, vielen Dank für deinen Brief', 'wir sehen uns am Montag in der Stadt', 'und gehen zusammen ins Kino am Abend'];
      lines.forEach((t, k) => {
        let x = 20 * S;
        for (const w of t.split(' ')) {
          const fs = (22 + rnd() * 5) * S;
          ctx.font = `400 ${fs}px "SN Caveat"`;
          ctx.save(); ctx.translate(x, (45 + k * 45 + rnd() * 5) * S); ctx.rotate(rnd() * 0.08); ctx.fillText(w, 0, 0); ctx.restore();
          x += ctx.measureText(w + ' ').width + rnd() * 6 * S;
        }
      });
    });
    const t = await recognise();
    const handFonts = ['hand', 'caveat', 'pangolin', 'marck', 'badscript'];
    check('J: handwriting becomes text in a handwriting font, straight and sharp', t.length >= 2 && t.every((q) => handFonts.includes(q.ff) && !q.fx && !q.q),
      JSON.stringify(t.map((q) => [q.text, q.ff, q.fx || 0])));
    if (onDesktop('cloud OCR', 'requires the simulated Google service')) {
      const btn = win.locator('.toast-action', { hasText: 'Read better with Google' });
      check('J: "Read better with Google" is offered', await btn.count() === 1);
      if (await btn.count()) {
        await btn.click();
        await win.waitForFunction(() => window.__app.active.pageData(window.__app.active.pages[0].id).texts.some((q) => q.text === 'Google line ok'), null, { timeout: 20000 }).catch(() => {});
        const t2 = await ed(() => window.__app.active.pageData(window.__app.active.pages[0].id).texts);
        check('J: Google\'s reading replaces the text (one undo step)', t2.length === t.length && t2.every((q) => q.text === 'Google line ok'), JSON.stringify(t2.map((q) => q.text)));
        await ed(() => window.__app.active.undo());
        const t3 = await ed(() => window.__app.active.pageData(window.__app.active.pages[0].id).texts);
        check('J: undo brings the offline reading back', t3.length === t.length && t3.every((q) => q.text !== 'Google line ok'));
      }
    }
  }

  // ===================================================================== K. perspective and light
  if (sections.includes('K')) {
    await picture(async (ctx, S) => {
      await document.fonts.load('400 30px "SN Sans"');
      // a page photographed at a slant: letters lean, the right side is nearer (larger), light falls off
      const lines = ['The tenant agrees to pay the monthly rent', 'before the third working day of each month.', 'Please check the size of every room carefully.'];
      lines.forEach((t, k) => {
        let x = 20 * S;
        for (const ch of t) {
          const f = 1 + 0.45 * ((x / S - 20) / 460);
          const v = Math.round(17 + 120 * Math.min(1, (x / S - 20) / 400));
          ctx.fillStyle = `rgb(${v},${v},${v})`;
          ctx.font = `400 ${13 * f * S}px "SN Sans"`;
          ctx.save(); ctx.translate(x, (50 + k * 40) * S); ctx.transform(1, 0, -0.18, 1, 0, 0); ctx.fillText(ch, 0, 0); ctx.restore();
          x += ctx.measureText(ch).width;
        }
      });
    });
    const t = await recognise();
    check('K: perspective is measured (t.q)', t.length >= 2 && t.filter((q) => Array.isArray(q.q)).length >= 2, JSON.stringify(t.map((q) => [q.text, q.q])));
    check('K: the light along the line is measured (t.cg)', t.filter((q) => Array.isArray(q.cg) && q.cg.length >= 2).length >= 2, JSON.stringify(t.map((q) => q.cg)));
    const tr = await ed(() => [...document.querySelectorAll('.textbox.fx.warp')].map((el) => getComputedStyle(el).transform));
    check('K: shown in perspective (matrix3d) when matched', tr.length >= 2 && tr.every((v) => v.startsWith('matrix3d')), tr.join(' | '));
    await shot(win, 'perspective');
  }

  // ===================================================================== L. searchable scans (contribution #1)
  // ===================================================================== M. bold words inside a regular line
  if (sections.includes('M')) {
    await picture(async (ctx, S) => {
      await document.fonts.load('400 30px "SN Sans"'); await document.fonts.load('700 30px "SN Sans"');
      ctx.fillStyle = '#1a1a1a';
      const parts = [['The ', 400], ['deposit', 700], [' is paid in three equal parts', 400]];
      let x = 20 * S;
      for (const [w, wt] of parts) { ctx.font = `${wt} ${16 * S}px "SN Sans"`; ctx.fillText(w, x, 50 * S); x += ctx.measureText(w).width; }
      ctx.font = `400 ${16 * S}px "SN Sans"`; ctx.fillText('before the end of the first month.', 20 * S, 90 * S);
    });
    const ts = await recognise();
    const l1 = ts[0] || {}, l2 = ts[1] || {};
    check('M: a bold word inside a regular line becomes bold on its own', !l1.b && /<b>deposit<\/b>/.test(l1.html || '') && ((l1.html || '').match(/<b>/g) || []).length === 1, JSON.stringify([l1.text, l1.html, l1.b]));
    check('M: … a regular line stays without bold', !l2.b && !/<b>/.test(l2.html || ''), JSON.stringify([l2.text, l2.html, l2.b]));
  }

  // ===================================================================== X. logos stay as they are
  if (sections.includes('X')) {
    await loadTestFonts();
    await picture(async (ctx, S) => {
      await document.fonts.load('400 30px "SN Sans"');
      ctx.fillStyle = '#1a1a1a';
      ctx.font = `400 ${15 * S}px "SN Sans"`;
      ctx.fillText('The tenant pays the deposit in three parts.', 20 * S, 40 * S);
      ctx.fillText('Every part is due at the end of a month.', 20 * S, 62 * S);
      ctx.font = `400 ${22 * S}px TLobster`; ctx.fillText('Summer Festival', 20 * S, 110 * S);
      ctx.font = `400 ${22 * S}px TBangers`; ctx.fillText('BIG SALE TODAY', 260 * S, 110 * S);
      // a logo: a solid green mark with the name next to it
      ctx.fillStyle = '#84b817';
      ctx.fillRect(20 * S, 140 * S, 9 * S, 46 * S); ctx.fillRect(12 * S, 150 * S, 26 * S, 8 * S);
      ctx.fillRect(44 * S, 150 * S, 8 * S, 30 * S); ctx.fillRect(66 * S, 150 * S, 8 * S, 36 * S); ctx.fillRect(44 * S, 178 * S, 30 * S, 8 * S);
      ctx.fillStyle = '#222'; ctx.font = `400 ${13 * S}px "SN Sans"`;
      ctx.fillText('technische universität', 84 * S, 160 * S); ctx.fillText('dortmund', 84 * S, 178 * S);
      ctx.font = `400 ${15 * S}px TComic`; ctx.fillStyle = '#1a1a1a'; ctx.fillText('See you at the party tonight!', 260 * S, 170 * S);
    }, 520, 210);
    const ts = await recognise();
    if (process.env.DBG) console.log(JSON.stringify(await ed(() => [window.__ocrDebug.raw, window.__ocrDebug.best, window.__ocrDebug.wf])), JSON.stringify(ts.map((t) => [t.text, t.ff])));
    const all = ts.map((t) => t.text).join('\n');
    check('X: normal text is made editable', /tenant pays the deposit/.test(all) && /end of a month/.test(all), JSON.stringify(all));
    check('X: a logo (name next to its sign) stays as it is', !/technische|dortmund/i.test(all), JSON.stringify(all));
  }

  // ===================================================================== Y. paragraphs, centred titles, spacing
  if (sections.includes('Y')) {
    await picture(async (ctx, S) => {
      await document.fonts.load('400 30px "SN Sans"'); await document.fonts.load('700 30px "SN Sans"');
      ctx.fillStyle = '#1a1a1a'; ctx.textAlign = 'center';
      ctx.font = `700 ${18 * S}px "SN Sans"`;
      ctx.fillText('Rental agreement', 260 * S, 34 * S); ctx.fillText('for the flat', 260 * S, 58 * S);
      ctx.textAlign = 'left'; ctx.font = `400 ${13 * S}px "SN Sans"`;
      const p1 = ['The tenant pays the deposit in three equal', 'parts. Every part is due at the end of a', 'month, starting with the first month.'];
      p1.forEach((l, k) => ctx.fillText(l, 20 * S, (100 + k * 20) * S));
      const p2 = ['Pets are allowed after asking the landlord', 'in writing.'];
      p2.forEach((l, k) => ctx.fillText(l, 20 * S, (185 + k * 20) * S));
    }, 520, 240);
    const ts = await recognise();
    const title = ts.find((t) => /Rental/.test(t.text)) || {}, para = ts.find((t) => /tenant/.test(t.text)) || {}, p2 = ts.find((t) => /Pets/.test(t.text)) || {};
    check('Y: a centred title of two lines is one centred box', title.text === 'Rental agreement\nfor the flat' && title.al === 'center' && title.b, JSON.stringify([title.text, title.al, title.b]));
    check('Y: a paragraph is one box with its lines and spacing', (para.text || '').split('\n').length === 3 && Math.abs((para.lh || 0) * para.fs - 20) < 1.2, JSON.stringify([para.text, para.lh, para.fs]));
    check('Y: the gap between paragraphs keeps them apart', (p2.text || '').split('\n').length === 2 && p2.id !== para.id && ts.length === 3, JSON.stringify(ts.map((t) => t.text)));
    // the box's lines sit where the scan's lines were (first and last line)
    const pos = await ed(() => {
      const el = document.querySelector('.textbox-wrap .textbox');
      const boxes = [...document.querySelectorAll('.textbox')].filter((x) => /tenant/.test(x.textContent));
      const r = boxes[0].getBoundingClientRect(), z = window.__app.active.viewer.zoom, pr = window.__app.active.viewer.pageClientRect(0);
      void el;
      return { top: (r.top - pr.top) / z, bottom: (r.bottom - pr.top) / z };
    });
    // lines' centres: 60 + (100 + 40 - 13*0.35)·… (the picture is at y 60, scale 1): first line top ≈ 60+100-13·1.05, last line bottom ≈ 60+140+13·0.35
    check('Y: the paragraph box covers the lines of the scan', pos.top > 60 + 100 - 22 && pos.top < 60 + 100 - 6 && pos.bottom > 60 + 140 && pos.bottom < 60 + 140 + 14, JSON.stringify(pos));
    await win.screenshot({ path: path.join(out, 'v17-Y-paragraphs.png') });
  }

  // ===================================================================== U. underlined words
  if (sections.includes('U')) {
    await picture(async (ctx, S) => {
      await document.fonts.load('400 30px "SN Sans"');
      ctx.fillStyle = '#1a1a1a'; ctx.font = `400 ${15 * S}px "SN Sans"`;
      const y = 50 * S;
      const parts = ['Please sign ', 'before Friday', ' and send it back.'];
      let x = 20 * S, ux = 0, uw = 0;
      parts.forEach((w, k) => { const ww = ctx.measureText(w).width; if (k === 1) { ux = x; uw = ww; } ctx.fillText(w, x, y); x += ww; });
      ctx.fillRect(ux, y + 3 * S, uw, 1.2 * S);
      ctx.fillText('The whole next line is underlined.', 20 * S, 100 * S);
      ctx.fillRect(20 * S, 103 * S, ctx.measureText('The whole next line is underlined.').width, 1.2 * S);
      ctx.fillText('A line with descenders: going, jumping, pygmy.', 20 * S, 150 * S);
    }, 520, 180);
    const ts = await recognise();
    if (process.env.DBG) console.log(JSON.stringify([ts.map((t) => t.text), await ed(() => [window.__ocrDebug.raw, window.__ocrDebug.best, window.__ocrDebug.wf])]));
    const a = ts.find((t) => /sign/.test(t.text)) || {}, b = ts.find((t) => /whole/.test(t.text)) || {}, c = ts.find((t) => /descenders/.test(t.text)) || {};
    check('U: underlined words in a line are underlined', /<u>before Friday<\/u>/.test(a.html || '') && !a.u, JSON.stringify([a.text, a.html]));
    check('U: a fully underlined line is underlined', b.u === true, JSON.stringify([b.text, b.u, b.html]));
    check('U: descenders are not an underline', c.text && !c.u && !/<u>/.test(c.html || ''), JSON.stringify([c.text, c.u, c.html]));
    // the underline of the scan is cleaned away (no double line under the text)
    const d = await ed(() => { const e = window.__app.active; return e.pageData(e.pages[0].id).items.length; });
    check('U: the scan is cleaned under the text', d === 2);
  }

  if (sections.includes('L')) {
    const pdfFile = path.join(tmp, 'Scan.pdf');
    await writeScannedPdf(ed, pdfFile);
    const ready = await ed(async () => (await window.api.ocrStatus()).installed);
    await ed(async (f) => { const [r] = await window.api.importFiles('', [f]); await window.__app.openNotebook(r); }, pdfFile);
    if (ready && onDesktop('L: automatic OCR', 'background indexing is disabled on web')) {
      // recognition there (built in): the scan becomes searchable by itself
      await win.waitForFunction(() => { const e = window.__app.active; return e.doc.ocr && e.doc.ocr.main && Object.keys(e.doc.ocr.main.pages).length > 0 && !e._ocrRun; }, null, { timeout: 60000 }).catch(() => {});
      check('L: a scanned PDF is made searchable by itself when it is opened', await ed(() => { const e = window.__app.active; return !!(e.doc.ocr && e.doc.ocr.main && e.doc.ocr.main.pages[1]); }));
    }
    await win.waitForTimeout(1500);
    await ed(() => { window.__ocrRun = window.__app.active.runOcr('main'); });
    await win.waitForTimeout(300);
    await ed(() => window.__ocrRun);
    const st = await ed(() => { const e = window.__app.active; return { idx: e.doc.textIndexes.main && e.doc.textIndexes.main.pages, ocr: e.doc.ocr && e.doc.ocr.main && Object.keys(e.doc.ocr.main.pages).length, texts: e.pageData(e.pages[0].id).texts.length }; });
    const txt = st.idx ? Object.values(st.idx).join(' ') : '';
    check('L: scanned PDF: text recognised into the search index, the page itself unchanged', /Kaution/.test(txt) && /Monatsende/.test(txt) && st.ocr === 1 && st.texts === 0, JSON.stringify(st));
    const rects = await ed(() => window.__app.active.findTextRects(0, 'Kaution'));
    check('L: the recognised word can be found on the page (search highlight / selection)', Array.isArray(rects) && rects.length >= 1, JSON.stringify(rects));
    if (onDesktop('L: missing desktop language data', 'requires the Electron OCR IPC stub')) {
      const failed = await ed(async () => {
        const e = window.__app.active;
        delete e.doc.ocr.main.pages[1];
        e.doc.textIndexes.main.pages[1] = '';
        window.__testApi.stub('ocr:recognize', () => { throw new Error('Text recognition data is missing or damaged – please reinstall StudyNotes'); });
        try {
          await e.runOcr('main');
          return { showedError: [...document.querySelectorAll('.toast')].some((el) => el.textContent.includes('please reinstall StudyNotes')), saved: !!e.doc.ocr.main.pages[1] };
        } finally {
          window.__testApi.unstub('ocr:recognize');
        }
      });
      check('L: a language load error on a single page shows a reinstall message and saves no OCR', failed.showedError && !failed.saved, JSON.stringify(failed));
    }

    // Hold the first OCR run until the inserted source has completed indexing.
    await ed(async (file) => {
      const e = window.__app.active;
      const pdf = e.doc.pdfs.get('main');
      const readText = pdf.pageText.bind(pdf);
      pdf.pageText = (...args) => new Promise((resolve) => {
        window.__releaseFirstOcr = () => { pdf.pageText = readText; resolve(readText(...args)); };
      });
      window.__firstOcr = e.runOcr('main');
      const startIndexing = e.startIndexing.bind(e);
      e.startIndexing = (src) => {
        e.startIndexing = startIndexing;
        return window.__secondIndex = startIndexing(src);
      };
      window.__insertScan = e.insertPdfFile(file, 0);
    }, pdfFile);
    await win.getByRole('button', { name: 'Insert', exact: true }).click();
    await ed(async () => {
      await window.__insertScan;
      await window.__secondIndex;
      window.__releaseFirstOcr();
      await window.__firstOcr;
    });
    const secondRecognised = () => {
      const e = window.__app.active;
      return !!e.doc.ocr[e.pages[1].src]?.pages[1] && !e._ocrRun;
    };
    if (onDesktop('L: auto OCR after insertion', 'web requires explicit recognition')) {
      check('L: the second scan is recognised after indexing during the first OCR run',
        await win.waitForFunction(secondRecognised, null, { timeout: 20000 }).then(() => true, () => false));
    }

    await ed(() => {
      const e = window.__app.active;
      const src = e.pages[1].src;
      if (e.doc.ocr[src]) delete e.doc.ocr[src].pages[1];
      e.doc.textIndexes[src].pages[1] = '';
      e.viewer.scrollToPage(1, null, true);
      e.searchPanel.open();
    });
    const recognize = win.getByRole('button', { name: 'Recognize text (OCR)', exact: true });
    check('L: the Search OCR button recognises the current secondary PDF',
      await recognize.isVisible() && await recognize.click().then(() =>
        win.waitForFunction(secondRecognised, null, { timeout: 20000 }).then(() => true, () => false)));
  }

  // ===================================================================== Z. (local only) a real screenshot
  if (sections.includes('Z') && process.env.SN_IMG) {
    const bytes = [...fs.readFileSync(process.env.SN_IMG)];
    await ed(async (b) => {
      const e = window.__app.active;
      const src = await window.api.writeAsset(e.rel, new Uint8Array(b), 'png');
      const bmp = await createImageBitmap(await (await fetch(e.assetUrl(src))).blob());
      const w = 520, h = w * bmp.height / bmp.width;
      e.viewer.fitWidth(); e.viewer.scrollToPage(0);
      e.setPageData(e.pages[0].id, { strokes: [], texts: [], items: [{ id: 'real', type: 'img', x: 30, y: 60, w, h, src }] });
    }, bytes);
    await win.waitForTimeout(400);
    await win.waitForTimeout(300);
    const r0 = await ed(() => window.__app.active.viewer.pageClientRect(0));
    const z0 = await ed(() => window.__app.active.viewer.zoom);
    const ph = await ed(() => window.__app.active.pageData(window.__app.active.pages[0].id).items[0].h);
    const clipZ = { x: r0.left + 25 * z0, y: r0.top + 55 * z0, width: 530 * z0, height: Math.min(ph + 10, 760) * z0 };
    const tag = process.env.SN_TAG || 'real';
    await win.screenshot({ path: path.join(out, `v17-${tag}-before.png`), clip: clipZ });
    const t0 = Date.now();
    await ed(() => { window.__ocrDebug = []; window.__mk = window.__app.active.makePageEditable(0); });
    await win.waitForTimeout(300);
    await ed(() => window.__mk);
    const d = await ed(() => { const e = window.__app.active; return e.pageData(e.pages[0].id); });
    if (process.env.DBG) console.log(JSON.stringify(await ed(() => ({ best: window.__ocrDebug.best, wf: window.__ocrDebug.wf, deco: window.__ocrDebug.deco, marks: window.__ocrDebug.marks }))));
    console.log(`time ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    for (const q of d.texts) console.log(JSON.stringify([q.text, q.ff, !!q.b, !!q.i, q.fs, q.c, q.r || 0, q.fx || 0]));
    if (process.env.SN_CSS) await ed((css) => { const st = document.createElement('style'); st.textContent = css; document.head.append(st); }, process.env.SN_CSS);
    await win.waitForTimeout(800);
    await win.screenshot({ path: path.join(out, `v17-${tag}-after.png`), clip: clipZ });
  }

  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  finish(errors);
})().catch((e) => { console.error(e); process.exit(1); });
