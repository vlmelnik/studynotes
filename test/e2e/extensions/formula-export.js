// Formulas in a text box are exported to the PDF as typeset pictures, not as
// their LaTeX source, and the lines keep the heights they have on screen.
// Run after npm run build: node test/e2e/extensions/formula-export.js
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

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-formula-export-'));
  const { app, win, ed } = await launch({ tmp });
  try {
    win.setDefaultTimeout(15000);
    await win.waitForFunction(() => document.querySelector('.library'));
    const rel = await ed(async () => { const r = await window.api.createNotebook('', { title: 'Formula export', paper: 'blank', pageCount: 1 }); await window.__app.openNotebook(r); return r; });
    await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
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

    // where the words and the box are on screen, in page units
    const screen = await ed(([tid, words]) => {
      const e = window.__app.active;
      const t = e.pageData(e.pages[0].id).texts.find((x) => x.id === tid);
      const el = document.querySelector(`.textbox[data-id="${tid}"]`);
      const r = el.getBoundingClientRect();
      const k = r.width / el.offsetWidth;
      const at = {};
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement.closest('.katex') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
      for (let n; (n = walk.nextNode());) {
        for (const w of words) {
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
        forms[f.dataset.v] = {
          w: (Math.max(...bases.map((q) => q.right)) - Math.min(...bases.map((q) => q.left))) / k,
          h: (Math.max(...struts.map((q) => q.bottom)) - Math.min(...struts.map((q) => q.top))) / k,
        };
      }
      return { x: t.x, y: t.y, w: el.offsetWidth, h: el.offsetHeight, fs: t.fs || 14, at, forms };
    }, [id, WORDS]);
    check('every reference word is on screen', WORDS.every((w) => screen.at[w]), JSON.stringify(screen.at));

    // the pictures the renderer makes
    const pics = await ed(async () => {
      const imgs = await window.__app.active.inlineImages(null);
      const out = [];
      for (const [key, m] of Object.entries(imgs || {})) {
        const bmp = await createImageBitmap(new Blob([m.png], { type: 'image/png' }));
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext('2d');
        g.drawImage(bmp, 0, 0);
        const px = g.getImageData(0, 0, bmp.width, bmp.height).data;
        let ink = 0, clear = 0, edge = 0;
        for (let i = 3; i < px.length; i += 4) {
          if (px[i] > 128) { ink++; const p = (i - 3) / 4, x = p % bmp.width, y = (p - x) / bmp.width; if (!x || !y || x === bmp.width - 1 || y === bmp.height - 1) edge++; } else if (px[i] === 0) clear++;
        }
        out.push({ key, value: key.split('|')[1], width: m.width, height: m.height, baseline: m.baseline, pad: m.pad, pw: bmp.width, ph: bmp.height, ink: ink / (px.length / 4), clear: clear / (px.length / 4), edge });
      }
      return out;
    });
    check('one picture per formula', pics.length === FORMULAS, JSON.stringify(pics.map((p) => p.key)));
    check('each picture has ink on a transparent background, its baseline inside it',
      pics.every((p) => p.ink > 0.03 && p.clear > 0.3 && p.baseline > 0 && p.baseline <= p.height), JSON.stringify(pics));
    check('no formula is cut off: the border pixels of each picture stay clear', pics.every((p) => p.edge === 0), JSON.stringify(pics.map((p) => [p.key, p.edge])));
    // (KaTeX at the box's font size like on screen, not its default 1.21em)
    const sizes = pics.map((p) => ({ v: p.value, pic: [p.width - 2 * p.pad, p.height - 2 * p.pad], screen: screen.forms[p.value] && [screen.forms[p.value].w, screen.forms[p.value].h] }));
    check('each picture is drawn at 4 px per page unit and is the size of the formula on screen (±0.5 units)',
      pics.every((p) => Math.abs(p.pw / p.width - 4) < 0.01 && p.pad > 0) && sizes.every((z) => z.screen && Math.abs(z.pic[0] - z.screen[0]) <= 0.5 && Math.abs(z.pic[1] - z.screen[1]) <= 0.5), JSON.stringify(sizes));

    const out = path.join(tmp, 'formulas.pdf');
    await ed(async ([r, f]) => { const imgs = await window.__app.active.inlineImages(null); await window.__app.active.flush(); await window.api.exportTo(r, null, f, imgs); }, [rel, out]);
    const txt = execFileSync('pdftotext', [out, '-']).toString();
    check('the PDF text has no LaTeX source', !['_{', '\\text', '^\\circ', '\\oint', '\\frac', '\\sqrt', '\\colorbox', '$'].some((s) => txt.includes(s)) && txt.includes('Reverse') && txt.includes('end.'), txt);
    // pdf.js: the pictures drawn and the words' baselines (top-down page units)
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(out)), useWorkerFetch: false, isEvalSupported: false }).promise;
    const page = await doc.getPage(1);
    const ops = await page.getOperatorList();
    const drawn = ops.fnArray.filter((f) => f === pdfjs.OPS.paintImageXObject).length;
    check('the page draws a picture per formula', drawn === FORMULAS, String(drawn));
    const pageH = page.getViewport({ scale: 1 }).height;
    const base = {};
    for (const item of (await page.getTextContent()).items) {
      for (const w of WORDS) if (!base[w] && item.str.split(/\s+/).includes(w)) base[w] = pageH - item.transform[5];
    }
    check('every reference word is in the PDF', WORDS.every((w) => base[w] !== undefined), JSON.stringify(base));
    // lines as far apart as on screen (formula lines included); nothing below the box
    const drift = WORDS.map((w) => Math.abs((base[w] - base.Reverse) - (screen.at[w].cy - screen.at.Reverse.cy)));
    check('the words after the formula lines sit where they are on screen (±1.5 units)', drift.every((d) => d <= 1.5), JSON.stringify({ drift, base, screen: screen.at }));
    check('the text stays inside the box', base['end.'] + 0.25 * screen.fs <= screen.y + screen.h + 1, JSON.stringify({ end: base['end.'], box: screen }));
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  finish(errors);
})().catch((e) => { console.error(e); process.exitCode = 2; });
