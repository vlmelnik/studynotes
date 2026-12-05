const test = require('node:test');
const assert = require('node:assert/strict');
const { buildContents, pageHeadings, flattenContents, layoutContents, pageRanges } = require('../../../src/shared/contents');
const { parseRich } = require('../../../src/shared/richtext');

const heading = (level, title) => `<span data-heading="${level}" data-fs="18"><b>${title}</b></span>`;
const page = (id) => ({ id, kind: 'paper' });
const pdf = (id, src, pdfPage) => ({ id, kind: 'pdf', src, pdfPage });
const node = (title, page, items = []) => ({ title, page, items });

test('headings nest in notebook order and PDF outlines keep their source and stable destinations', () => {
  const pages = [page('one'), page('contents'), pdf('first', 'a', 2), page('three'), pdf('last', 'b', 1), pdf('copy', 'a', 2)];
  const note = { id: 'notes', x: 10, y: 20, html: `Body<br>${heading(2, 'Details')}<br>${heading(3, 'Example')}` };
  const data = {
    one: { texts: [{ id: 'top', x: 10, y: 10, html: heading(1, 'Topic') }] },
    three: { texts: [{ id: 'next', x: 10, y: 80, html: heading(1, '&lt;Next&gt;') }, note] },
  };
  const outlines = new Map([
    ['a', [node('A section', 1, [node('Child', 2)]), node('No destination', null)]],
    ['b', [node('B section', 1)]],
  ]);
  const build = (order) => buildContents(order, (id) => pageHeadings(data[id]?.texts || []), { a: { name: 'A.pdf' }, b: { name: 'B.pdf' } }, outlines, 'PDF');
  const entries = build(pages);
  assert.deepEqual(entries.map((e) => e.title), ['Topic', 'A.pdf', '<Next>', 'B.pdf']);
  const details = entries[0].items[0];
  assert.deepEqual([details.title, details.number, details.paragraph, details.items[0].title], ['Details', 4, 1, 'Example']);
  const a = entries[1], b = entries[3];
  assert.deepEqual(a.pages.map((p) => p.number), [3, 6]);
  assert.equal(pageRanges(a.pages), '3, 6');
  assert.equal(pageRanges([{ number: 2 }, { number: 3 }, { number: 4 }]), '2–4');
  assert.deepEqual(a.items.map((e) => [e.pageId, e.number]), [['first', 3], [null, undefined]]);
  assert.equal(a.items[0].items[0].pageId, 'first');
  assert.equal(b.items[0].pageId, 'last');
  const reordered = build([pages[5], ...pages.slice(0, -1)]);
  assert.equal(reordered[0].items[0].pageId, 'copy');
  assert.equal(reordered[0].items[0].number, 1);
});

test('printed rows have numbered leaders, safe link targets, indentation, and room to grow', () => {
  const entries = [{ title: 'Topic & scope', pageId: 'p1', textId: 't1', paragraph: 0, level: 1, number: 1, items: [
    { title: 'Example '.repeat(60), pageId: 'p2', textId: 't2', paragraph: 1, level: 3, number: 3, items: [] },
    { title: 'Missing', number: undefined, items: [] },
  ] }];
  const opts = { newId: () => 'id', ff: 'inter', measure: (s, size) => [...s].length * size / 2 };
  const { texts, height } = layoutContents(entries, { id: 'toc', w: 400, h: 140 }, 'Contents', opts);
  assert.deepEqual(flattenContents(entries).map((e) => e.indent), [0, 2, 1]);
  assert.equal(texts[0].contents, 'toc');
  assert.equal(texts[0].contentsLink, undefined);
  assert.equal(texts.length, 3);
  assert.match(texts[1].text, /Topic & scope \.{4,} 1/);
  assert.equal(texts[1].html, undefined);
  assert.match(texts[2].text, /… \.{4,} 3$/);
  assert.ok(texts[2].x > texts[1].x);
  assert.ok(height > texts[2].y + texts[2].h);
  assert.deepEqual(texts[2].contentsLink, { pageId: 'p2', textId: 't2', paragraph: 1 });
  assert.deepEqual(pageHeadings([{ ...texts[0], html: heading(1, 'Bold title') }]), []);
});

test('heading markup remains ordinary sized, bold text to the PDF layout', () => {
  const [[run]] = parseRich(heading(2, 'An equation'));
  assert.deepEqual(run, { t: 'An equation', b: true, i: false, u: false, fs: 18, heading: 2 });
  assert.equal(parseRich(heading(9, 'Body'))[0][0].heading, undefined);
});
