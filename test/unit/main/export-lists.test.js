'use strict';
// Lists in the PDF export: the markers exist in every font, a level indents its item and
// the item's wrapped lines start after the marker (a hanging indent), like the editor.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const fontkit = require('@pdf-lib/fontkit');
const { exportNotebook } = require('../../../src/core/export');
const { FONTS, fontFiles } = require('../../../src/shared/fonts');
const { BULLETS, LEVEL_INDENT } = require('../../../src/shared/bullets');

const ROOT = path.join(__dirname, '..', '..', '..');
const readFontSync = (file) => fs.readFileSync(file === 'DejaVuSans.ttf' ? path.join(ROOT, 'assets', file) : path.join(ROOT, 'assets', 'fonts', file));
const readFont = async (file) => readFontSync(file);
const fkCache = new Map();
const loadFk = (file) => { if (!fkCache.has(file)) fkCache.set(file, fontkit.create(readFontSync(file))); return fkCache.get(file); };

test('every export font (with its fallback chain) has the list markers', () => {
  const missing = [];
  for (const ff of Object.keys(FONTS)) {
    for (const [b, i] of [[false, false], [true, false], [false, true]]) {
      const chain = fontFiles(ff, b, i).map((s) => loadFk(s.file));
      for (const ch of [...BULLETS, ...'0123456789.abcdefghijklmnopqrstuvwxyz']) {
        if (!chain.some((f) => f.hasGlyphForCodePoint(ch.codePointAt(0)))) missing.push(`${ff} b=${b} i=${i}: ${ch}`);
      }
    }
  }
  assert.deepStrictEqual(missing, []);
});

async function textItems(pdfBytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdfBytes), useWorkerFetch: false, isEvalSupported: false }).promise;
  const page = await doc.getPage(1);
  const { height } = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  return content.items.filter((it) => it.str.trim()).map((it) => ({ str: it.str, x: it.transform[4], y: height - it.transform[5] }));
}

test('export: a level indents a list item, its wrapped lines hang after the marker', async () => {
  const x = 40, fsz = 20, w = 260;
  const html = '<div data-li="1">1. First item</div><div data-li="2">a. A second level item that is long enough to wrap onto more lines</div>';
  const notebook = { title: 'lists', pages: [{ id: 'p', kind: 'paper', paper: 'plain', w: 600, h: 600 }] };
  const texts = [{ id: 't', x, y: 40, w, fs: fsz, c: '#111111', ff: 'sans', html, text: '1. First item\na. A second level item that is long enough to wrap onto more lines' }];
  const items = await textItems(await exportNotebook({ notebook, pages: { p: { strokes: [], texts, items: [] } }, readFont }));
  const rows = [];
  for (const it of items) {
    let row = rows.find((r) => Math.abs(r.y - it.y) < fsz * 0.4);
    if (!row) rows.push(row = { y: it.y, x: it.x, str: '' });
    row.x = Math.min(row.x, it.x);
    row.str += it.str;
  }
  rows.sort((a, b) => a.y - b.y);
  assert.ok(rows.length >= 3, JSON.stringify(rows));
  const fk = loadFk(FONTS.sans.files.r);
  const markerW = fk.layout('a. ').positions.reduce((s, p) => s + (p.xAdvance * fsz) / fk.unitsPerEm, 0);
  const pad = 1; // (the box's inner padding is the same for every line)
  const base = rows[0].x;
  assert.ok(rows[0].str.startsWith('1.'), rows[0].str);
  assert.ok(rows[1].str.startsWith('a.'), rows[1].str);
  assert.ok(Math.abs(rows[1].x - (base + LEVEL_INDENT * fsz)) < pad, `level 2 starts ${rows[1].x - base} right of level 1`);
  for (const row of rows.slice(2)) assert.ok(Math.abs(row.x - (base + LEVEL_INDENT * fsz + markerW)) < pad, `a wrapped line starts at ${row.x - base}, expected ${LEVEL_INDENT * fsz + markerW}`);
});
