'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { TOOLS, pageText, notebookText, freeSpot, findNotebook } = require('../../../src/shared/mcp-tools');

const nb = { title: 'Power electronics', pages: [
  { id: 'a', kind: 'pdf', pdfPage: 1, w: 595, h: 842, bm: 1 },
  { id: 'b', kind: 'paper', w: 595, h: 842 },
  { id: 'c', kind: 'pdf', pdfPage: 2, src: 's1', w: 595, h: 842 },
] };
const data = {
  a: { texts: [{ id: 't2', x: 40, y: 300, text: 'second note', fs: 14 }, { id: 't1', x: 40, y: 100, text: 'first note', fs: 14 }], items: [], strokes: [] },
  b: { texts: [], items: [{ type: 'table', cells: [[{ t: 'U' }, { t: 'I' }], [{ t: '230 V' }, { t: '2 A' }]] }], strokes: [] },
  c: { texts: [], items: [], strokes: [] },
};
const text = { main: { pages: { 1: 'Buck converter   \nduty cycle' } }, s1: { pages: { 2: 'Second source page' } } };

test('the tool list is complete and every tool has a schema', () => {
  assert.deepStrictEqual(TOOLS.map((t) => t.name), ['list_notebooks', 'read_notebook', 'search_notes', 'add_text', 'add_page', 'apply_edit_plan', 'write_notes', 'fill_answers', 'draw', 'clear_page', 'bookmark_page']);
  for (const t of TOOLS) assert.strictEqual(t.inputSchema.type, 'object');
  for (const t of TOOLS) assert.doesNotMatch(t.description, /[a-z]\.[A-Z]/, `${t.name}: a sentence runs into the next`);
});

test('page text: PDF text of the right source, boxes top to bottom, tables', () => {
  assert.strictEqual(pageText(nb.pages[0], data.a, text), 'Buck converter\nduty cycle\n\nfirst note\n\nsecond note');
  assert.strictEqual(pageText(nb.pages[1], data.b, text), 'U | I\n230 V | 2 A');
  assert.strictEqual(pageText(nb.pages[2], data.c, text), 'Second source page');
  assert.strictEqual(pageText(nb.pages[0], undefined, { pages: { 1: 'old style index' } }), 'old style index');
});

test('notebook text: headings, bookmarks, ranges and the size limit', async () => {
  const all = await notebookText(nb, data, text);
  assert.ok(all.text.includes('## Page 1 (bookmarked)') && all.text.includes('## Page 3') && !all.more);
  assert.ok(all.text.includes('duty cycle\n\n[t:t1] first note\n\n[t:t2] second note'), all.text);
  const two = await notebookText(nb, data, text, { from: 2, to: 2 });
  assert.ok(!two.text.includes('## Page 1') && two.text.includes('## Page 2') && two.to === 2);
  const small = await notebookText(nb, data, text, { max: 120 });
  assert.ok(small.more && small.to >= 1 && small.text.includes('from=' + (small.to + 1)));
});

test('a worksheet that uses the remaining character budget stops further detection', async () => {
  const called = [];
  const result = await notebookText(nb, {}, null, {
    max: 200,
    loadWorksheet: async (p) => {
      called.push(p.id);
      return { areas: [{ kind: 'box', label: '(a)', question: 'Question '.repeat(30) }] };
    },
  });
  assert.deepStrictEqual(called, ['a']);
  assert.match(result.text, /p1:a1/);
  assert.equal(result.to, 1);
  assert.equal(result.more, true);
});

test('worksheet areas tell their drawing size and a figure its data range', async () => {
  const figure = {
    kind: 'figure', label: '(c)', question: 'Sketch', x0: 65, y0: 335, x1: 265, y1: 455,
    origin: [165, 395], axes: { x: [[65, 395], [265, 395]], y: [[165, 455], [165, 335]] },
  };
  const box = { kind: 'box', label: '', question: 'Draw', x0: 40, y0: 95, x1: 460, y1: 148, inside: { x0: 44, y0: 99, x1: 456, y1: 144 } };
  const { text: out } = await notebookText(nb, data, text, { to: 1, loadWorksheet: async () => ({ areas: [box, figure] }) });
  assert.match(out, /"id":"p1:a1","kind":"box".*"size":\[412,45\]/);
  assert.match(out, /"id":"p1:a2","kind":"figure".*"size":\[200,120\],"data_range":\{"x":\[-1\.11,1\.11\],"y":\[-1\.11,1\.11\]\}/);
});

test('free spot: below the lowest object, null when the page is full', () => {
  const s = freeSpot(nb.pages[0], data.a, { fs: 14, lines: 2 });
  assert.ok(s.y > 300 + 14 && s.x === 40 && s.w === 515);
  assert.deepStrictEqual(freeSpot(nb.pages[2], data.c), { x: 40, y: 40, w: 515 });
  assert.strictEqual(freeSpot(nb.pages[0], { texts: [{ x: 0, y: 800, fs: 14 }] }, { lines: 3 }), null);
  assert.ok(freeSpot(nb.pages[1], { strokes: [{ p: [10, 500, 0.5] }] }).y > 500);
});

test('findNotebook: path, title, title start (newest first)', () => {
  const list = [{ path: 'S1/PE', title: 'Power electronics', modified: 1 }, { path: 'S2/PE', title: 'Power electronics 2', modified: 5 }];
  assert.strictEqual(findNotebook(list, 'S1/PE').path, 'S1/PE');
  assert.strictEqual(findNotebook(list, 'power electronics').path, 'S1/PE');
  assert.strictEqual(findNotebook(list, 'Power').path, 'S2/PE');
  assert.strictEqual(findNotebook(list, 'Physics'), null);
});
