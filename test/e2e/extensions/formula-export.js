// Formulas in a text box or a table cell are exported to the PDF as typeset
// pictures, not as their LaTeX source, and the lines keep the heights they
// have on screen. Run after npm run build: node test/e2e/extensions/formula-export.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { check, errors, finish } = require('../harness/report');
const { launch } = require('../harness/app');

const TEXT = String.raw`Reverse current $I_{RRM}$ at $650\text{ V}$ and $25^\circ\text{C}$ grows (see $\oint \vec{E}\cdot d\vec{A} = Q^{\beta}$), then it falls.
\[\frac{U_{max}}{\sqrt{2}} \approx 459\text{ V}\]
Also $\sqrt{x^2+1}\,\overline{AB}\left(\frac{a}{b}\right)\xrightarrow{t} \colorbox{yellow}{k} \color{red}{\widehat{xyz}} \boxed{q}$ ok.
Last line end.`;
const FORMULAS = 6;
const WORDS = ['Reverse', 'falls.', 'Also', 'Last', 'end.'];
const MATH = 'rich-paste:math';

// formulas whose glyphs overhang their layout box (right, left+right, bottom, bottom, top, top)
const OVERHANG = ['\\vec{f}', '\\mathit{fy}', '\\tilde{J}', '\\mathcal{T}^{2}', '\\mathscr{Z}', '\\wp'];
const RED = '\\color{red}{x}';

const span = (tex) => `<span data-x="${MATH}" data-v="${tex.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">${tex}</span>`;
const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-formula-export-'));
  const { app, win, ed } = await launch({ tmp });
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  try {
    win.setDefaultTimeout(15000);
    await win.waitForFunction(() => document.querySelector('.library'));

    // --- helpers -----------------------------------------------------------
    const open = async (title, pc) => {
      const rel = await ed(async ([t, c]) => { const r = await window.api.createNotebook('', { title: t, paper: 'blank', pageCount: 1, ...(c ? { pc: c } : {}) }); await window.__app.openNotebook(r); return r; }, [title, pc]);
      await win.waitForFunction((r) => window.__app.active?.rel === r && window.__app.active.viewer?.views.size > 0, rel);
      return rel;
    };
    // the page's data set directly (stored form: html with the formulas' spans)
    const setPage = async (data) => {
      await ed((d) => { const e = window.__app.active; e.setPageData(e.pages[0].id, { strokes: [], texts: [], items: [], ...d }); }, data);
      await win.waitForFunction(() => document.querySelectorAll('[data-x="rich-paste:math"] .katex, [data-x="rich-paste:math"] .katex-error').length > 0);
      await ed(() => document.fonts.ready);
      await win.waitForTimeout(300);
    };
    // where the words, the box and each formula are on screen, in page units
    const screenOf = (tid, words) => ed(([id, ws]) => {
      const e = window.__app.active;
      const t = e.pageData(e.pages[0].id).texts.find((x) => x.id === id);
      const el = document.querySelector(`.textbox[data-id="${id}"]`);
      const r = el.getBoundingClientRect();
      const k = r.width / el.offsetWidth;
      const at = {};
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement.closest('.katex') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
      for (let n; (n = walk.nextNode());) {
        for (const w of ws) {
          const i = n.nodeValue.indexOf(w);
          if (i < 0 || at[w]) continue;
          const range = document.createRange();
          range.setStart(n, i); range.setEnd(n, i + w.length);
          const wr = range.getBoundingClientRect();
          at[w] = { cy: t.y + ((wr.top + wr.bottom) / 2 - r.top) / k, x: t.x + (wr.left - r.left) / k };
        }
      }
      // each formula's own box (KaTeX's struts and bases)
      const forms = {};
      for (const f of el.querySelectorAll('[data-x="rich-paste:math"]')) {
        const rs = (sel) => [...f.querySelectorAll(sel)].map((x) => x.getBoundingClientRect());
        const struts = rs('.katex-html > .base > .strut'), bases = rs('.katex-html > .base');
        if (!struts.length) continue; // (an invalid formula: its text)
        forms[f.dataset.v] = {
          w: (Math.max(...bases.map((q) => q.right)) - Math.min(...bases.map((q) => q.left))) / k,
          h: (Math.max(...struts.map((q) => q.bottom)) - Math.min(...struts.map((q) => q.top))) / k,
        };
      }
      return { x: t.x, y: t.y, w: el.offsetWidth, h: el.offsetHeight, fs: t.fs || 14, at, forms };
    }, [tid, words]);
    // the pictures the renderer makes: size, ink bounds (picture px), pixels on the border, red and mean colour of the solid ink
    const picturesOf = () => ed(async () => {
      const imgs = await window.__app.active.inlineImages(null);
      const out = [];
      for (const [key, m] of Object.entries(imgs || {})) {
        const bmp = await createImageBitmap(new Blob([m.png], { type: 'image/png' }));
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext('2d');
        g.drawImage(bmp, 0, 0);
        const px = g.getImageData(0, 0, bmp.width, bmp.height).data;
        let ink = 0, clear = 0, edge = 0, red = 0, solid = 0;
        const sum = [0, 0, 0], box = { l: bmp.width, t: bmp.height, r: 0, b: 0 };
        for (let i = 3; i < px.length; i += 4) {
          const p = (i - 3) / 4, x = p % bmp.width, y = (p - x) / bmp.width;
          if (px[i] > 128) {
            ink++;
            box.l = Math.min(box.l, x); box.r = Math.max(box.r, x + 1); box.t = Math.min(box.t, y); box.b = Math.max(box.b, y + 1);
            if (!x || !y || x === bmp.width - 1 || y === bmp.height - 1) edge++;
            if (px[i - 3] > 150 && px[i - 2] < 90 && px[i - 1] < 90) red++;
          } else if (px[i] === 0) clear++;
          if (px[i] > 240) { solid++; sum[0] += px[i - 3]; sum[1] += px[i - 2]; sum[2] += px[i - 1]; }
        }
        out.push({ key, value: key.split('|')[1], color: key.split('|')[4], width: m.width, height: m.height, baseline: m.baseline, pad: m.pad, pw: bmp.width, ph: bmp.height, box, edge, red, mean: sum.map((s) => s / (solid || 1)), ink: ink / (px.length / 4), clear: clear / (px.length / 4) });
      }
      return out;
    });
    // the ink of the formula nr `i` of the page as drawn on screen (a screenshot), relative to its layout box, in page units
    const screenInk = async (tid, i) => {
      const loc = win.locator(`.textbox[data-id="${tid}"] [data-x="${MATH}"]`).nth(i);
      await loc.scrollIntoViewIfNeeded();
      await win.mouse.move(2, 2);
      await win.waitForTimeout(150);
      const geo = await loc.evaluate((f) => {
        const el = f.closest('.textbox');
        const k = el.getBoundingClientRect().width / el.offsetWidth;
        const rs = (sel) => [...f.querySelectorAll(sel)].map((x) => x.getBoundingClientRect());
        const struts = rs('.katex-html > .base > .strut'), bases = rs('.katex-html > .base');
        return { k, left: Math.min(...bases.map((q) => q.left)), right: Math.max(...bases.map((q) => q.right)), top: Math.min(...struts.map((q) => q.top)), bottom: Math.max(...struts.map((q) => q.bottom)) };
      });
      const m = Math.ceil(geo.k * 4);
      const clip = { x: Math.floor(geo.left) - m, y: Math.floor(geo.top) - m };
      clip.width = Math.ceil(geo.right) + m - clip.x; clip.height = Math.ceil(geo.bottom) + m - clip.y;
      const shot = (await win.screenshot({ clip })).toString('base64');
      const box = await ed(async (b64) => {
        const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
        const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext('2d');
        g.drawImage(bmp, 0, 0);
        const px = g.getImageData(0, 0, bmp.width, bmp.height).data;
        const bg = [px[0], px[1], px[2]];
        const r = { l: bmp.width, t: bmp.height, r: 0, b: 0 };
        for (let p = 0; p < px.length; p += 4) {
          if (Math.abs(px[p] - bg[0]) + Math.abs(px[p + 1] - bg[1]) + Math.abs(px[p + 2] - bg[2]) < 120) continue;
          const q = p / 4, x = q % bmp.width, y = (q - x) / bmp.width;
          r.l = Math.min(r.l, x); r.r = Math.max(r.r, x + 1); r.t = Math.min(r.t, y); r.b = Math.max(r.b, y + 1);
        }
        return r;
      }, shot);
      const ox = geo.left - clip.x, oy = geo.top - clip.y;
      return { l: (box.l - ox) / geo.k, r: (box.r - ox) / geo.k, t: (box.t - oy) / geo.k, b: (box.b - oy) / geo.k };
    };
    const exportPdf = async (rel, name) => {
      const out = path.join(tmp, name);
      // the formulas' LaTeX, as the notebook holds it
      const values = await ed(() => [...document.querySelectorAll('[data-x="rich-paste:math"]')].map((el) => el.dataset.v));
      await ed(async ([r, f]) => { const imgs = await window.__app.active.inlineImages(null); await window.__app.active.flush(); await window.api.exportTo(r, null, f, imgs); }, [rel, out]);
      const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(out)), useWorkerFetch: false, isEvalSupported: false }).promise;
      const page = await doc.getPage(1);
      const ops = await page.getOperatorList();
      const drawn = ops.fnArray.filter((f) => f === pdfjs.OPS.paintImageXObject).length;
      const pageH = page.getViewport({ scale: 1 }).height;
      const items = (await page.getTextContent()).items;
      const base = (words) => {
        const b = {};
        for (const item of items) for (const w of words) if (!b[w] && item.str.split(/\s+/).includes(w)) b[w] = pageH - item.transform[5];
        return b;
      };
      return { out, txt: execFileSync('pdftotext', [out, '-']).toString(), drawn, base, values };
    };
    // every formula can be copied from the PDF as its LaTeX (invisible text on the picture)
    // (spaces count: "\cdot d" must not come out as "\cdotd")
    const one = (t) => t.replace(/\s+/g, ' ');
    const copyable = (r) => r.values.length > 0 && r.values.every((v) => one(r.txt).includes(one(v).trim()));

    // --- 1. a text box: the formulas' sizes, no cut-off, the lines' places ---------
    const rel = await open('Formula export');
    const id = await ed(async (text) => {
      const e = window.__app.active;
      await e.pasteData({ text, html: '', files: [] });
      return e.pageData(e.pages[0].id).texts.at(-1).id;
    }, TEXT);
    const box = win.locator(`.textbox[data-id="${id}"]`);
    await win.waitForFunction(([tid, n]) => document.querySelectorAll(`.textbox[data-id="${tid}"] [data-x="rich-paste:math"] .katex-html`).length === n, [id, FORMULAS]);
    await ed(() => document.fonts.ready);
    await win.waitForTimeout(300);
    check('the box holds the formulas, set by KaTeX', await box.locator('[data-x="rich-paste:math"]').count() === FORMULAS);

    const screen = await screenOf(id, WORDS);
    check('every reference word is on screen', WORDS.every((w) => screen.at[w]), JSON.stringify(screen.at));

    const pics = await picturesOf();
    check('one picture per formula', pics.length === FORMULAS, JSON.stringify(pics.map((p) => p.key)));
    check('each picture has ink on a transparent background, its baseline inside it',
      pics.every((p) => p.ink > 0.03 && p.clear > 0.3 && p.baseline > 0 && p.baseline <= p.height), JSON.stringify(pics));
    check('no formula is cut off: the border pixels of each picture stay clear', pics.every((p) => p.edge === 0), JSON.stringify(pics.map((p) => [p.key, p.edge])));
    // (KaTeX at the box's font size like on screen, not its default 1.21em)
    const sizes = pics.map((p) => ({ v: p.value, pic: [p.width - 2 * p.pad, p.height - 2 * p.pad], screen: screen.forms[p.value] && [screen.forms[p.value].w, screen.forms[p.value].h] }));
    check('each picture is drawn at 4 px per page unit and is the size of the formula on screen (±0.5 units)',
      pics.every((p) => Math.abs(p.pw / p.width - 4) < 0.01 && p.pad > 0) && sizes.every((z) => z.screen && Math.abs(z.pic[0] - z.screen[0]) <= 0.5 && Math.abs(z.pic[1] - z.screen[1]) <= 0.5), JSON.stringify(sizes));
    check('a formula in a colour (\\color{red}) is drawn in it', (pics.find((p) => p.value.includes('\\color{red}')) || {}).red > 20, JSON.stringify(pics.map((p) => [p.value, p.red])));

    const main = await exportPdf(rel, 'formulas.pdf');
    check('copying from the PDF gives each formula\'s LaTeX, and the words around it', copyable(main) && main.txt.includes('Reverse') && main.txt.includes('end.'), main.txt);
    check('the page draws a picture per formula', main.drawn === FORMULAS, String(main.drawn));
    const base = main.base(WORDS);
    check('every reference word is in the PDF', WORDS.every((w) => base[w] !== undefined), JSON.stringify(base));
    // lines as far apart as on screen (formula lines included); nothing below the box
    const drift = WORDS.map((w) => Math.abs((base[w] - base.Reverse) - (screen.at[w].cy - screen.at.Reverse.cy)));
    check('the words after the formula lines sit where they are on screen (±1.5 units)', drift.every((d) => d <= 1.5), JSON.stringify({ drift, base, screen: screen.at }));
    check('the text stays inside the box', base['end.'] + 0.25 * screen.fs <= screen.y + screen.h + 1, JSON.stringify({ end: base['end.'], box: screen }));

    // --- 2. glyphs that overhang their box: the picture grows, the geometry is the screen's ----------
    const relO = await open('Formula overhang');
    const tex = [...OVERHANG, RED];
    const oid = 'ov1';
    await setPage({ texts: [{ id: oid, x: 80, y: 80, w: 300, fs: 20, c: '#1c1c1e', html: tex.map(span).join('<br><br>'), text: tex.join('\n\n') }] });
    check('the overhang formulas are valid LaTeX for KaTeX', await win.locator('.textbox .katex-error').count() === 0);
    const ov = await picturesOf();
    check('one picture per overhang formula', ov.length === tex.length, JSON.stringify(ov.map((p) => p.key)));
    check('no ink on the border of any picture (vector, italics, tilde, calligraphic, script, wp)', ov.every((p) => p.edge === 0), JSON.stringify(ov.map((p) => [p.value, p.edge])));
    check('the red formula has red pixels', (ov.find((p) => p.value === RED) || {}).red > 20, JSON.stringify(ov.map((p) => [p.value, p.red])));
    // the picture's ink against the screen's: both measured as pixels, relative to the formula's layout box
    const dev = [];
    for (let i = 0; i < tex.length; i++) {
      const p = ov.find((q) => q.value === tex[i]);
      const s = await screenInk(oid, i);
      const f = p.pw / p.width; // px per page unit
      const pic = { l: p.box.l / f - p.pad, r: p.box.r / f - p.pad, t: p.box.t / f - p.pad, b: p.box.b / f - p.pad };
      dev.push({ v: tex[i], d: ['l', 'r', 't', 'b'].map((k) => +(pic[k] - s[k]).toFixed(2)) });
    }
    check('the ink of each picture is where the formula is on screen (±1 unit on every side)', dev.every((d) => d.d.every((x) => Math.abs(x) <= 1)), JSON.stringify(dev));
    const overhang = await exportPdf(relO, 'overhang.pdf');
    check('overhang: each formula copyable as LaTeX, a picture per formula', copyable(overhang) && overhang.drawn === tex.length, JSON.stringify({ drawn: overhang.drawn, txt: overhang.txt }));

    // --- 3. an invalid formula keeps one line; a box with its own line height ----------------------
    const rel3 = await open('Formula lines');
    const bad = '\\frac{ x';
    const lhBox = 'lh1';
    await setPage({ texts: [
      { id: 'bad1', x: 80, y: 80, w: 300, fs: 14, c: '#1c1c1e', html: `Before<br>${span(bad)}<br>After line`, text: `Before\n${bad}\nAfter line` },
      { id: lhBox, x: 80, y: 300, w: 320, fs: 14, lh: 2, c: '#1c1c1e', html: `Alpha ${span('\\frac{a}{b}')} beta<br>Gamma ${span('\\sqrt{x^2+1}')}<br>Delta end`, text: 'Alpha a/b beta\nGamma x\nDelta end' },
    ] });
    const badScreen = await screenOf('bad1', ['Before', 'After']);
    const lhScreen = await screenOf(lhBox, ['Alpha', 'Gamma', 'Delta']);
    const line = 14 * 1.3;
    const pic3 = await picturesOf();
    const badPic = pic3.find((p) => p.value === bad);
    check('an invalid formula (with a space) is one line: its picture is no taller than the line', !!badPic && badPic.height - 2 * badPic.pad <= line * 1.2, JSON.stringify(pic3.map((p) => [p.value, p.height, p.pad])));
    const lines = await exportPdf(rel3, 'lines.pdf');
    const w3 = ['Before', 'After', 'Alpha', 'Gamma', 'Delta'];
    const b3 = lines.base(w3);
    check('lines: every reference word is in the PDF', w3.every((w) => b3[w] !== undefined), JSON.stringify(b3));
    const gap = (a, b, sc) => (b3[b] - b3[a]) - (sc.at[b].cy - sc.at[a].cy);
    check('an invalid formula does not make its line taller (±1.5 units, as on screen)', Math.abs(gap('Before', 'After', badScreen)) <= 1.5, JSON.stringify({ pdf: b3.After - b3.Before, screen: badScreen.at.After.cy - badScreen.at.Before.cy }));
    check('the box with line height 2: lines as far apart as on screen (±1.5 units)',
      Math.abs(gap('Alpha', 'Gamma', lhScreen)) <= 1.5 && Math.abs(gap('Gamma', 'Delta', lhScreen)) <= 1.5,
      JSON.stringify({ pdf: [b3.Gamma - b3.Alpha, b3.Delta - b3.Gamma], screen: [lhScreen.at.Gamma.cy - lhScreen.at.Alpha.cy, lhScreen.at.Delta.cy - lhScreen.at.Gamma.cy] }));
    check('lines: each formula copyable as LaTeX, a picture per formula', copyable(lines) && lines.drawn === 3, JSON.stringify({ drawn: lines.drawn, txt: lines.txt }));

    // --- 3b. a formula over several lines: copied on one line, the next paragraph untouched -------
    const relM = await open('Formula multiline');
    const multi = 'x = a\\cdot d +\n  b';
    await setPage({ texts: [
      { id: 'multi', x: 80, y: 80, w: 320, fs: 14, c: '#1c1c1e', html: `Start ${span(multi)} here<br>Next paragraph line`, text: `Start ${multi} here\nNext paragraph line` },
    ] });
    const ml = await exportPdf(relM, 'multiline.pdf');
    check('a formula with a line break is copied on one line, the next paragraph stays whole',
      copyable(ml) && one(ml.txt).includes('Next paragraph line') && one(ml.txt).includes('\\cdot d'), JSON.stringify(ml.txt));

    // --- 4. a table cell on light and on dark paper -------------------------------------------------
    for (const dark of [false, true]) {
      const relT = await open(dark ? 'Formula table dark' : 'Formula table light', dark ? 'dark' : '');
      await ed(({ cells, own }) => {
        const e = window.__app.active;
        const t = e.makeTable(cells.map((r) => r.map((x) => ({ t: x }))), { x: 300, y: 140 });
        t.c = '#336699'; // (dark blue: turns light on dark paper)
        t.cells[0][0] = { t: 'a', h: cells[0][0] };
        t.cells[0][1] = { t: 'b', h: cells[0][1], c: own };
        e.setPageData(e.pages[0].id, { strokes: [], texts: [], items: [t] });
      }, { cells: [[`${span('\\sqrt{x^2+1}')} and ${span('\\frac{a}{b}')}`, `${span('\\vec{f}')}`]], own: '#ff8a80' });
      await win.waitForFunction(() => document.querySelectorAll('.table-item [data-x="rich-paste:math"] .katex').length === 3);
      await ed(() => document.fonts.ready);
      await win.waitForTimeout(300);
      const pt = await picturesOf();
      const want = dark ? '#e6e7ea' : '#336699';
      const name = dark ? 'dark' : 'light';
      check(`table on ${name} paper: one picture per formula`, pt.length === 3, JSON.stringify(pt.map((p) => p.key)));
      check(`table on ${name} paper: the pictures are keyed and drawn in the colour the PDF text uses (${want}, own cell colour #ff8a80)`,
        pt.filter((p) => p.color === want).length === 2 && pt.filter((p) => p.color === '#ff8a80').length === 1
        && pt.every((p) => { const c = hex(p.color); return p.mean.every((v, k) => Math.abs(v - c[k]) <= 12); }), JSON.stringify(pt.map((p) => [p.color, p.mean.map(Math.round)])));
      const tp = await exportPdf(relT, `table-${name}.pdf`);
      check(`table on ${name} paper: each formula copyable as LaTeX, a picture per formula`, copyable(tp) && tp.drawn === 3, JSON.stringify({ drawn: tp.drawn, txt: tp.txt }));
    }
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  finish(errors);
})().catch((e) => { console.error(e); process.exitCode = 2; });
