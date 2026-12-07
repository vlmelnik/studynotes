const { test } = require('node:test');
const assert = require('node:assert/strict');
const { degrees } = require('pdf-lib');
const { worksheetPdf } = require('../../fixtures/worksheet');
const { detectWorksheet, areaFilled } = require('../../../src/shared/pdf-worksheet');
const { layoutAnswer } = require('../../../src/shared/notes-layout');

async function detect(options, rotation) {
  const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: await worksheetPdf(options), useSystemFonts: true });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    return detectWorksheet(await page.getOperatorList(), await page.getTextContent(), OPS,
      page.getViewport({ scale: 1, rotation: 0 }), rotation ?? page.rotate);
  } finally { await task.destroy(); }
}

test('finds both path formats, side-by-side labels and question text in a real operator list', async () => {
  const { areas } = await detect();
  assert.deepEqual(areas.map(({ kind, label, question }) => [kind, label, question]), [
    ['box', '(a)', '(a) Explain the result.'],
    ['box', 'Case one:', '(b) Compare the two cases.'],
    ['box', 'Case two:', '(b) Compare the two cases.'],
    ['figure', '(c)', '(c) Sketch the graph.'],
  ]);
  assert.deepEqual(areas[3].origin, [65, 455]);
  assert.deepEqual(areas[3].axes, { x: [[65, 455], [265, 455]], y: [[65, 455], [65, 335]] });
  assert.ok(areas[1].inside.y0 > 223, 'the caption is kept clear');
  assert.equal(areaFilled(areas[1], { texts: [{ x: 50, y: 233, w: 60, h: 16, text: 'An answer' }] }), true);
  assert.equal(areaFilled(areas[2], { texts: [{ x: 50, y: 233, w: 60, h: 16, text: 'An answer' }] }), false);
  assert.equal((await detect({ drawInFigure: true })).areas.some((a) => a.kind === 'figure'), false);
});

test('rotation preserves the area order and rotates the caption clearance and figure axes', async () => {
  const { areas } = await detect({ rotate: degrees(90) });
  assert.deepEqual(areas.map((a) => a.label), ['(a)', 'Case one:', 'Case two:', '(c)']);
  assert.deepEqual(areas[3].origin, [75, 65]);
  assert.equal(areas[1].inside.x1 < areas[1].x1 - 4, true);
});

const area = { kind: 'box', x0: 0, x1: 100, y0: 0, y1: 30, inside: { x0: 4, x1: 96, y0: 4, y1: 26 } };
const ctx = { fs: 15, ff: 'inter', measure: (text, run) => text.length * run.fs / 2, pageHeight: 85, marks: [], newId: () => 'text' };
const paragraph = (text) => [{ type: 'paragraph', text }];

test('answers keep rich formatting, default to black and shrink before using space below', () => {
  const normal = layoutAnswer(area, paragraph('**Bold** *it* __u__ $x$'), ctx);
  assert.equal(normal.size_used, 15);
  assert.equal(normal.texts[0].c, '#000000');
  assert.match(normal.texts[0].html, /<b>Bold<\/b> <i>it<\/i> <u>u<\/u> .*data-v="x"/);
  const shrunken = layoutAnswer(area, paragraph('word '.repeat(4).trim()), ctx);
  assert.ok(shrunken.size_used < 15 && shrunken.size_used >= 9);
  assert.equal(shrunken.texts.length, 1);
  const overflow = layoutAnswer(area, paragraph('word '.repeat(16).trim()), { ...ctx, color: '#334455' });
  assert.equal(overflow.size_used, 9);
  assert.equal(overflow.texts.length, 2);
  assert.equal(overflow.texts[1].c, '#334455');
  assert.ok(overflow.texts[1].y >= 34 && overflow.texts[1].y + overflow.texts[1].h <= 81);
});

test('oversized answers place nothing and report a shorter length at the first obstacle', () => {
  const blocks = paragraph('word '.repeat(30).trim());
  const obstacle = { x0: 20, x1: 80, y0: 52, y1: 60 };
  const drawing = layoutAnswer(area, blocks, { ...ctx, marks: [obstacle] });
  const note = layoutAnswer(area, blocks, { ...ctx, marks: [obstacle], obstacles: [{ ...obstacle, y0: 34 }] });
  assert.equal(drawing.texts.length, 0);
  assert.ok(drawing.fits_chars > 0 && drawing.fits_chars < blocks[0].text.length);
  assert.equal(note.texts.length, 0);
  assert.ok(note.fits_chars < drawing.fits_chars);
});
