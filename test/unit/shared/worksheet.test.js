const { test } = require('node:test');
const assert = require('node:assert/strict');
const { closePath, fill, lineTo, moveTo, rgb, setFillingColor } = require('pdf-lib');
const { worksheetPage, worksheetPdf } = require('../../fixtures/worksheet');
const { detectWorksheet, areaFilled, cachedWorksheet } = require('../../../src/shared/pdf-worksheet');
const { layoutAnswer } = require('../../../src/shared/notes-layout');

async function detect(options, userRotation = 0, pdf = worksheetPdf(options)) {
  const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: await pdf, useSystemFonts: true });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const [ops, text] = await Promise.all([page.getOperatorList(), page.getTextContent()]);
    const vp = page.getViewport({ scale: 1, rotation: (page.rotate + userRotation) % 360 });
    const start = performance.now();
    const worksheet = detectWorksheet(ops, text, OPS, vp);
    return { ...worksheet, detectionMs: performance.now() - start };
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

test('native rotation and user rotation both detect in the displayed reading viewport', async () => {
  const upright = await detect();
  for (const [rotate, userRotation] of [[90, 0], [0, 90]]) {
    const { areas } = await detect({ rotate, sideways: true }, userRotation);
    assert.deepEqual(areas.map((a) => a.label), ['(a)', 'Case one:', 'Case two:', '(c)']);
    assert.deepEqual(areas[3].origin, [65, 455]);
    assert.deepEqual(areas[1].inside, upright.areas[1].inside);
    const answer = layoutAnswer(areas[1], paragraph('Displayed reading direction.'), { ...ctx, pageHeight: 530 });
    assert.equal(answer.texts[0].x, 44);
    assert.ok(answer.texts[0].y >= 223 && answer.texts[0].y < 267);
  }
});

test('recently read worksheet pages stay cached and failed reads can retry', async () => {
  const cache = new Map(), worksheet = await detect();
  const load = () => Promise.resolve(worksheet);
  const first = cachedWorksheet(cache, '1:0', load, 2);
  cachedWorksheet(cache, '2:0', load, 2);
  assert.equal(cachedWorksheet(cache, '1:0', load, 2), first);
  cachedWorksheet(cache, '3:0', load, 2);
  assert.deepEqual([...cache.keys()], ['1:0', '3:0']);
  await assert.rejects(cachedWorksheet(cache, '4:0', () => Promise.reject(new Error('PDF is loading')), 2), /PDF is loading/);
  assert.equal(await cachedWorksheet(cache, '4:0', load, 2), worksheet);
});

const area = { kind: 'box', x0: 0, x1: 100, y0: 0, y1: 30, inside: { x0: 4, x1: 96, y0: 4, y1: 26 } };
const ctx = { fs: 15, ff: 'inter', measure: (text, run) => text.length * run.fs / 2, pageHeight: 85, marks: [], newId: () => 'text' };
const paragraph = (text) => [{ type: 'paragraph', text }];
const black = rgb(0, 0, 0), white = rgb(1, 1, 1);
const rect = (p, x, y, width, height, options) => p.drawRectangle({ x, y, width, height, borderColor: black, borderWidth: 1, ...options });
const line = (p, x, y, x1, y1) => p.drawLine({ start: { x, y }, end: { x: x1, y: y1 }, color: black });
const draw = (fn, options) => detect(undefined, 0, worksheetPage(fn, options));

test('white backgrounds, white strokes and transparent paint leave room for a white-filled answer box', async () => {
  const { areas, marks } = await draw((p) => {
    p.drawRectangle({ x: 0, y: 0, width: 500, height: 530, color: white });
    rect(p, 40, 440, 180, 34, { color: white });
    rect(p, 250, 440, 180, 34, { borderColor: white });
    rect(p, 250, 380, 180, 34, { borderOpacity: 0 });
    rect(p, 40, 340, 180, 34, { color: black, opacity: 0 });
    p.drawRectangle({ x: 40, y: 405, width: 180, height: 32, color: black, opacity: 0 });
  });
  assert.deepEqual(areas.map(({ x0, y0 }) => [x0, y0]), [[40, 56], [40, 156]]);
  const answer = layoutAnswer(areas[0], paragraph('word '.repeat(38)), { ...ctx, marks, pageHeight: 530, obstacles: [areas[1]] });
  assert.equal(answer.texts.length, 2);
});

test('contiguous table cells are skipped, a pair stays separate and double borders keep the inner box', async () => {
  const { areas } = await draw((p) => {
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) rect(p, 30 + c * 80, 460 - r * 25, 80, 25);
    for (let c = 0; c < 3; c++) rect(p, 30 + c * 80, 320, 80, 25);
    rect(p, 30, 240, 150, 44);
    rect(p, 180, 240, 150, 44);
    rect(p, 30, 124, 170, 53);
    rect(p, 32, 126, 166, 49);
  });
  assert.deepEqual(areas.map(({ x0, y0 }) => [x0, y0]), [[30, 246], [180, 246], [32, 355]]);
});

test('four-quadrant axes accept closed arrowheads, ticks and labels', async () => {
  const make = (drawCurve) => draw((p) => {
    line(p, 40, 170, 285, 170);
    line(p, 160, 70, 160, 290);
    for (const [x, y, a, b, c, d] of [[285, 170, 276, 174, 276, 166], [160, 290, 156, 281, 164, 281]]) {
      p.pushOperators(setFillingColor(black), moveTo(x, y), lineTo(a, b), lineTo(c, d), lineTo(x, y), closePath(), fill());
    }
    line(p, 100, 166, 100, 174);
    line(p, 156, 225, 164, 225);
    p.drawText('B', { x: 166, y: 275, size: 10 });
    p.drawText('H', { x: 270, y: 175, size: 10 });
    p.drawText('0', { x: 147, y: 156, size: 10 });
    if (drawCurve) line(p, 73, 100, 252, 245);
  });
  const { areas } = await make(false);
  assert.deepEqual(areas.map((a) => a.origin), [[160, 360]]);
  assert.deepEqual(areas[0].axes.x, [[40, 360], [285, 360]]);
  assert.equal((await make(true)).areas.length, 0);
});

test('staggered boxes keep their own overhanging header and the shared question with numbered sub-items', async () => {
  const question = '(a) Describe both cases.\n1. Show the start.\n2. Explain the end.';
  const { areas } = await draw((p) => {
    p.drawText(question, { x: 40, y: 486, size: 12, lineHeight: 16 });
    p.drawText('Unipolar:', { x: 30, y: 430, size: 12 });
    p.drawText('Bipolar:', { x: 250, y: 406, size: 12 });
    rect(p, 44, 352, 190, 62);
    rect(p, 266, 328, 185, 62);
  });
  assert.deepEqual(areas.map((a) => [a.label, a.question]), [['Unipolar:', question], ['Bipolar:', question]]);
});

test('a single box under an unnumbered prompt ending in a colon keeps it as the question', async () => {
  const { areas } = await draw((p) => {
    p.drawText('Sketch the circuit:', { x: 40, y: 460, size: 12 });
    rect(p, 40, 390, 400, 55);
  });
  assert.deepEqual(areas.map((a) => [a.label, a.question]), [['', 'Sketch the circuit:']]);
});

test('a column header set in two styles stays one label', async () => {
  const { areas } = await draw(async (p) => {
    const bold = await p.doc.embedFont('Helvetica-Bold');
    p.drawText('Compare the two cases.', { x: 40, y: 475, size: 12 });
    p.drawText('Low', { x: 40, y: 440, size: 12 });
    p.drawText('voltage:', { x: 67, y: 440, size: 12, font: bold });
    p.drawText('High', { x: 270, y: 440, size: 12 });
    p.drawText('voltage:', { x: 299, y: 440, size: 12, font: bold });
    rect(p, 40, 370, 175, 55);
    rect(p, 270, 370, 175, 55);
  });
  assert.deepEqual(areas.map((a) => [a.label, a.question]), [
    ['Low voltage:', 'Compare the two cases.'], ['High voltage:', 'Compare the two cases.'],
  ]);
});

test('a thick border leaves the clear space below available', async () => {
  const { areas, marks } = await draw((p) => {
    rect(p, 40, 414, 120, 45, { borderWidth: 14 });
    p.drawText('Next question', { x: 40, y: 318, size: 12 });
  });
  const answer = layoutAnswer(areas[0], paragraph('word '.repeat(28)), { ...ctx, marks, pageHeight: 530 });
  assert.equal(answer.texts.length, 2);
  assert.ok(answer.texts[1].y >= 127);
});

test('dense vector pages detect without scanning every short diagonal against each shaft', async () => {
  const { detectionMs } = await draw((p) => {
    for (let i = 0; i < 2500; i++) {
      const x = 20 + i % 330, y = 40 + i % 450;
      line(p, x, y, x + 80, y);
      line(p, x, y, x + 8, y + 3);
    }
  });
  assert.ok(detectionMs < 200, `detection took ${Math.round(detectionMs)} ms`);
});

test('headings, lists and formulas preserve real breaks while wrapped paragraphs reflow', () => {
  const answer = layoutAnswer({ ...area, y1: 190, inside: { ...area.inside, y1: 186, x0: 4.1234 } }, [
    { type: 'heading', text: 'Result' }, { type: 'list', items: ['First', 'Second'], ordered: true },
    { type: 'formula', latex: 'x=2' }, ...paragraph('word '.repeat(8).trim()),
  ], { ...ctx, pageHeight: 220 });
  assert.equal(answer.texts[0].x, 4.12);
  assert.match(answer.texts[0].html, /<b>Result<\/b><br>1\. First<br>2\. Second<br>.*data-v="x=2".*<br>word word word word word word word word$/);
});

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
