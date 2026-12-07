'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const fontkit = require('@pdf-lib/fontkit');
const { exportNotebook } = require('../../../src/core/export');
const { FONTS, fontFiles } = require('../../../src/shared/fonts');
const { parseRich, plainToHtml, layoutRich } = require('../../../src/shared/richtext');

const ROOT = path.join(__dirname, '..', '..', '..');
const NO_LIGATURES = { liga: false, clig: false, calt: false, rlig: false, dlig: false };

const fontBytesCache = new Map();
function readFontSync(file) {
  if (!fontBytesCache.has(file)) {
    const p = file === 'DejaVuSans.ttf' ? path.join(ROOT, 'assets', file) : path.join(ROOT, 'assets', 'fonts', file);
    fontBytesCache.set(file, fs.readFileSync(p));
  }
  return fontBytesCache.get(file);
}
const readFont = async (file) => readFontSync(file);

const fkCache = new Map();
function loadFk(file) {
  if (!fkCache.has(file)) fkCache.set(file, fontkit.create(readFontSync(file)));
  return fkCache.get(file);
}

// Independent fallback-chain measurement matching browser per-glyph CSS fallback.
function measureIndependent(text, ff, b, i, fs) {
  const chain = fontFiles(ff, b, i).map((s) => loadFk(s.file));
  let total = 0;
  let curFk = null;
  let buf = '';
  const flush = () => {
    if (!buf) return;
    const run = curFk.layout(buf, NO_LIGATURES);
    for (const pos of run.positions) total += (pos.xAdvance * fs) / curFk.unitsPerEm;
    buf = '';
  };
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    const fk = /\s/.test(ch)
      ? chain[0]
      : (chain.find((f) => f.hasGlyphForCodePoint(cp)) || chain[chain.length - 1]);
    if (fk !== curFk) { flush(); curFk = fk; }
    buf += ch;
  }
  flush();
  return total;
}

async function extractLines(pdfBytes, pageHeight, fs) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdfBytes), useWorkerFetch: false, isEvalSupported: false }).promise;
  const page = await doc.getPage(1);
  const content = await page.getTextContent();
  const rows = [];
  for (const item of content.items) {
    if (!item.str || !item.str.trim()) continue;
    const x0 = item.transform[4];
    const yPdf = item.transform[5];
    const yScreen = pageHeight - yPdf;
    const x1 = x0 + item.width;
    let row = rows.find((r) => Math.abs(r.y - yScreen) < fs * 0.45);
    if (!row) { row = { y: yScreen, items: [] }; rows.push(row); }
    row.items.push({ str: item.str, x0, x1 });
  }
  rows.sort((a, b) => a.y - b.y);
  return rows.map((r) => {
    r.items.sort((a, b) => a.x0 - b.x0);
    const x0 = Math.min(...r.items.map((it) => it.x0));
    const x1 = Math.max(...r.items.map((it) => it.x1));
    // Rejoin pieces placed adjacent on the same line, inserting a space when there is a word gap.
    let text = '';
    for (let k = 0; k < r.items.length; k++) {
      const it = r.items[k];
      if (k > 0 && it.x0 - r.items[k - 1].x1 > fs * 0.12 && !text.endsWith(' ') && !it.str.startsWith(' ')) text += ' ';
      text += it.str;
    }
    return { y: r.y, x0, x1, width: x1 - x0, text: text.replace(/\s+/g, ' ').trim() };
  });
}

test('export: Russian paragraphs in non-Cyrillic fonts wrap identically to independent fallback-chain layout', async () => {
  const paragraph = 'Современные методы анализа данных позволяют точно измерять ширину каждой строки и сохранять верстку без наложений.';
  const cases = [
    { ff: 'georgia', fs: 18, w: 320, b: false, i: false },
    { ff: 'georgia', fs: 28, w: 460, b: false, i: false },
    { ff: 'georgia', fs: 40, w: 680, b: true, i: false },
    { ff: 'cambria', fs: 20, w: 340, b: false, i: true },
    { ff: 'cambria', fs: 28, w: 420, b: true, i: true },
    { ff: 'lato', fs: 16, w: 280, b: false, i: false },
    { ff: 'lato', fs: 32, w: 500, b: true, i: false },
  ];

  for (const c of cases) {
    const pageW = 1000, pageH = 1200, x = 60, y = 80;
    const expected = layoutRich(
      parseRich(plainToHtml(paragraph), { b: c.b, i: c.i }),
      Math.max(4, c.w - 1),
      (t, st) => measureIndependent(t, st.ff || c.ff, !!st.b, !!st.i, st.fs || c.fs),
    ).map((l) => l.runs.map((r) => r.t).join('').replace(/\s+/g, ' ').trim());

    const notebook = { title: 'fb', pages: [{ id: 'p', kind: 'paper', paper: 'plain', w: pageW, h: pageH }] };
    const texts = [{ id: 't1', x, y, w: c.w, fs: c.fs, c: '#111111', ff: c.ff, b: c.b, i: c.i, text: paragraph }];
    const pdfBytes = await exportNotebook({ notebook, pages: { p: { strokes: [], texts, items: [] } }, readFont });
    const got = await extractLines(pdfBytes, pageH, c.fs);

    const tag = `${c.ff} ${c.fs}pt b=${c.b} i=${c.i} w=${c.w}`;
    assert.strictEqual(got.length, expected.length, `${tag}: line count ${got.length} !== expected ${expected.length}\ngot: ${JSON.stringify(got.map((l) => l.text))}\nexp: ${JSON.stringify(expected)}`);
    assert.deepStrictEqual(got.map((l) => l.text), expected, `${tag}: line breaks differ`);
    for (const line of got) {
      assert.ok(line.x0 >= x - 1, `${tag}: line starts left of box (${line.x0} < ${x})`);
      assert.ok(line.x1 <= x + c.w + 1, `${tag}: line wider than box (${line.x1} > ${x + c.w}) "${line.text}"`);
    }
  }
});

test('export: Latin-only paragraph in Gelasio is unchanged (pure Gelasio metrics)', async () => {
  const paragraph = 'Typography requires accurate glyph measurements so line wrapping matches between the editor and exported PDF documents.';
  const pageW = 800, pageH = 800, x = 50, y = 60, w = 310, fs = 22;
  const fk = loadFk(FONTS.georgia.files.r);
  const measureGelasio = (t) => fk.layout(t, NO_LIGATURES).positions.reduce((s, p) => s + (p.xAdvance * fs) / fk.unitsPerEm, 0);
  const expected = layoutRich(parseRich(plainToHtml(paragraph)), Math.max(4, w - 1), measureGelasio)
    .map((l) => l.runs.map((r) => r.t).join('').replace(/\s+/g, ' ').trim());

  const notebook = { title: 'lat', pages: [{ id: 'p', kind: 'paper', paper: 'plain', w: pageW, h: pageH }] };
  const texts = [{ id: 't1', x, y, w, fs, c: '#000000', ff: 'georgia', text: paragraph }];
  const pdfBytes = await exportNotebook({ notebook, pages: { p: { strokes: [], texts, items: [] } }, readFont });
  const got = await extractLines(pdfBytes, pageH, fs);

  assert.strictEqual(got.length, expected.length);
  assert.deepStrictEqual(got.map((l) => l.text), expected);
  for (const line of got) assert.ok(line.x1 <= x + w + 1);
});

test('export: mixed Cyrillic, Latin, and fallback symbols in tables and auto-width boxes lay out without premature wraps', async () => {
  const pageW = 1000, pageH = 800;
  const notebook = { title: 'mix', pages: [{ id: 'p', kind: 'paper', paper: 'plain', w: pageW, h: pageH }] };
  // Auto-width box with stale narrow w (e.g. after bumping font size): should stay 1 line like CSS max-content.
  const awText = 'Заголовок раздела 2026';
  const texts = [
    { id: 'aw1', x: 50, y: 60, w: 120, aw: true, al: 'center', fs: 28, c: '#000000', ff: 'georgia', b: true, text: awText },
    // Mixed script + symbol falling through to DejaVuSans (№ / ≈)
    { id: 'mix1', x: 50, y: 150, w: 420, fs: 22, c: '#000000', ff: 'lato', text: 'Formula №1: энергия ≈ 3.14 eV и test word' },
  ];
  // Table with Cyrillic in georgia
  const items = [
    {
      id: 'tbl1', type: 'table', x: 50, y: 280, cw: [260, 260], rh: [40, 120], fs: 18, c: '#000000', ff: 'georgia', hdr: true,
      cells: [
        [{ t: 'Параметр' }, { t: 'Описание' }],
        [{ t: 'Длина волны' }, { t: 'Среднее значение измерения по образцу' }],
      ],
    },
  ];
  const pdfBytes = await exportNotebook({ notebook, pages: { p: { strokes: [], texts, items } }, readFont });
  const got = await extractLines(pdfBytes, pageH, 18);

  const awLines = got.filter((l) => l.y < 130);
  assert.strictEqual(awLines.length, 1, `aw box should stay 1 line, got ${JSON.stringify(awLines)}`);
  assert.strictEqual(awLines[0].text, awText);
  // Centered single-line max-content box starts at x=50 (not shifted right to page center).
  assert.ok(Math.abs(awLines[0].x0 - 50) < 2, `aw single-line starts near x=50, got ${awLines[0].x0}`);

  const mixText = got.filter((l) => l.y >= 130 && l.y < 260).map((l) => l.text).join(' ');
  assert.ok(mixText.includes('Formula') && mixText.includes('энергия') && mixText.includes('≈'), mixText);

  const tblLines = got.filter((l) => l.y >= 260);
  assert.ok(tblLines.length >= 2, 'table rendered');
  for (const line of tblLines) assert.ok(line.x1 <= 50 + 520 + 2, `table line exceeds table width: ${line.x1}`);
});

test('export: a narrow box with characters beyond U+FFFF exports without crashing', async () => {
  const notebook = { title: 'astral', pages: [{ id: 'p', kind: 'paper', paper: 'plain', w: 400, h: 400 }] };
  for (const ff of ['inter', 'garamond', 'notosans']) {
    const texts = [{ id: 't', x: 20, y: 20, w: 30, fs: 24, c: '#111111', ff, text: '\u{1F1E9}\u{1F1EA}\u{1F1EB}\u{1F1F7}\u{1F1EC}\u{1F1E7}' }];
    const pdf = await exportNotebook({ notebook, pages: { p: { strokes: [], texts, items: [] } }, readFont });
    assert.ok(pdf.length > 0, ff);
  }
});

test('export: a board sizes auto-width text by its laid-out width, not a stale saved width', async () => {
  const notebook = { title: 'board', pages: [{ id: 'b', kind: 'board', paper: 'board', ox: 0, oy: 0, w: 2000, h: 2000 }] };
  const text = 'A heading that is much wider than its saved width';
  const texts = [{ id: 't', x: 0, y: 0, w: 120, lines: 1, aw: true, fs: 20, c: '#111111', ff: 'inter', text }];
  const pdfBytes = await exportNotebook({ notebook, pages: { b: { strokes: [], texts, items: [] } }, readFont });
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdfBytes), useWorkerFetch: false, isEvalSupported: false }).promise;
  const page = await doc.getPage(1);
  const { width } = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const right = Math.max(...content.items.filter((it) => it.str.trim()).map((it) => it.transform[4] + it.width));
  assert.ok(right <= width, `text ends at ${right}, page is ${width} wide`);
  assert.ok(content.items.map((it) => it.str).join('').replace(/\s+/g, ' ').includes('much wider'), 'the whole heading is on the page');
});
