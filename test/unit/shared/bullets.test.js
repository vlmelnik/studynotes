'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { paragraphsOf, selectedParagraphs, markerFor, listItem, renumber, listsState, setList, shiftLevels } = require('../../../src/shared/bullets');
const { richToPlain, plainToHtml, parseRich, layoutRich } = require('../../../src/shared/richtext');

const texts = (html, opts) => paragraphsOf(html, opts).map((p) => p.text);

test('paragraphs: blocks are paragraphs, a <br> inside a block is only a line break', () => {
  assert.deepStrictEqual(texts('one<div>two<br>still two</div><div>three</div>'), ['one', 'two\nstill two', 'three']);
  assert.deepStrictEqual(texts('<div>a</div><div><br></div><div>b</div>'), ['a', '', 'b']);
});

test('paragraphs: a <br> between loose lines starts a new paragraph', () => {
  assert.deepStrictEqual(texts('one<br>two<br><br>four'), ['one', 'two', '', 'four']);
  assert.deepStrictEqual(texts('<div>a</div>b'), ['a', 'b']); // text after a block is a new line
});

test('paragraphs: with soft=false every <br> splits, like the plain-text model', () => {
  assert.deepStrictEqual(texts('<div>a<br>b</div><div>c</div>', { soft: false }), ['a', 'b', 'c']);
});

test('paragraphs: styled runs, entities and inline elements belong to their paragraph', () => {
  assert.deepStrictEqual(texts('<b>bold</b> and <i>it</i> &amp; <span data-fs="20">big</span><div>x</div>'), ['bold and it & big', 'x']);
  const ext = 'a <span data-x="rich-paste:math" data-v="x" data-display="1">$$x$$</span> b<div>c</div>';
  assert.deepStrictEqual(texts(ext), ['a $$x$$ b', 'c']);
});

test('bullets on: one bullet per paragraph, none inside a line break', () => {
  const html = 'Intro<div>First<br>continued</div><div>Second</div>';
  const out = setList(html, 'bullet', true);
  assert.strictEqual(out, '<div data-li="1">• Intro</div><div data-li="1">• First<br>continued</div><div data-li="1">• Second</div>');
  assert.strictEqual(richToPlain(out), '• Intro\n• First\ncontinued\n• Second');
});

test('markers never cut through inline tags', () => {
  const html = '<div><b>bold<br>still bold</b></div><div><i>ital</i> tail</div>';
  const out = setList(html, 'bullet', true);
  assert.strictEqual(out, '<div data-li="1"><b>• bold<br>still bold</b></div><div data-li="1"><i>• ital</i> tail</div>');
  assert.strictEqual(setList(out, 'bullet', false), html);
  // loose lines become blocks: the tag is closed at the end of each and opened again
  assert.strictEqual(setList('<b>one<br>two</b>', 'bullet', true), '<div data-li="1"><b>• one</b></div><div data-li="1"><b>• two</b></div>');
  assert.strictEqual(setList('<b>a<div>b</div>c</b>', 'number', true), '<div data-li="1"><b>1. a</b></div><div data-li="1"><b>2. b</b></div><div data-li="1"><b>3. c</b></div>');
});

test('a marker before an inline element goes in front of it', () => {
  const html = '<div><span data-x="rich-paste:math" data-v="x">$$x$$</span> tail</div>';
  assert.strictEqual(setList(html, 'bullet', true), '<div data-li="1">• <span data-x="rich-paste:math" data-v="x">$$x$$</span> tail</div>');
  assert.strictEqual(setList('<div data-li="1">• <span data-x="rich-paste:math" data-v="x">$$x$$</span> tail</div>', 'bullet', false), html);
});

test('markers are not added twice and empty paragraphs stay empty', () => {
  const html = '<div>• one</div><div><br></div><div>two</div><div>   </div>';
  assert.strictEqual(setList(html, 'bullet', true), '<div data-li="1">• one</div><div><br></div><div data-li="1">• two</div><div>   </div>');
});

test('list off removes the markers from every paragraph that has one, a no-break space after one counts', () => {
  assert.strictEqual(setList('• a<div>• b<br>c</div><div>d</div>', 'bullet', false), 'a<div>b<br>c</div><div>d</div>');
  assert.strictEqual(setList('•&nbsp;a<div>• b</div>', 'bullet', false), 'a<div>b</div>');
});

test('lists can be limited to a range of paragraphs', () => {
  const html = 'a<div>b</div><div>c</div><div>d</div>';
  assert.strictEqual(setList(html, 'bullet', true, { first: 1, last: 2 }), 'a<div data-li="1">• b</div><div data-li="1">• c</div><div>d</div>');
  assert.strictEqual(setList('• a<div>• b</div><div>• c</div>', 'bullet', false, { first: 1, last: 1 }), '• a<div>b</div><div>• c</div>');
});

test('list state: all (non-empty) paragraphs in range are items of the kind', () => {
  assert.strictEqual(listsState('• a<div>• b</div><div><br></div>', 'bullet'), true);
  assert.strictEqual(listsState('• a<div>b</div>', 'bullet'), false);
  assert.strictEqual(listsState('• a<div>b</div>', 'bullet', { first: 0, last: 0 }), true);
  assert.strictEqual(listsState('', 'bullet'), false);
  assert.strictEqual(listsState('<div><br></div>', 'bullet'), false);
});

test('a box without formatting (its plain lines): one marker per non-empty line', () => {
  const out = setList(plainToHtml('a\n\nb\nc'), 'bullet', true);
  assert.strictEqual(richToPlain(out), '• a\n\n• b\n• c');
  assert.strictEqual(richToPlain(setList(plainToHtml('a\nb\nc'), 'bullet', true, { first: 1, last: 1 })), 'a\n• b\nc');
  assert.strictEqual(richToPlain(setList(out, 'bullet', false)), 'a\n\nb\nc');
});

test('stored text stays readable: the marker is a literal prefix', () => {
  assert.strictEqual(markerFor('bullet', 1), '• ');
  const out = setList('<b>x</b><div>y</div>', 'bullet', true);
  assert.strictEqual(richToPlain(out), '• x\n• y');
});

test('selectedParagraphs: marker positions to a paragraph range', () => {
  const a = 'MARK-A', b = 'MARK-B';
  const range = (html, soft = true) => selectedParagraphs(html, a, b, { soft });
  // from the middle of paragraph 1 to the middle of paragraph 2
  assert.deepStrictEqual(range('one<div>tMARK-Awo</div><div>thrMARK-Bee</div><div>four</div>'), { first: 1, last: 2 });
  // the selection ends at the very start of a paragraph: that paragraph is not selected
  assert.deepStrictEqual(range('one<div>tMARK-Awo</div><div>MARK-Bthree</div>'), { first: 1, last: 1 });
  // a line break inside the paragraph does not start another one
  assert.deepStrictEqual(range('<div>aMARK-A<br>bMARK-B</div><div>c</div>'), { first: 0, last: 0 });
  // the markers are not text: a bullet right behind one is still the paragraph's bullet
  assert.deepStrictEqual(range('MARK-A• one<div>• twMARK-Bo</div>'), { first: 0, last: 1 });
  assert.strictEqual(range('no markers'), null);
});

test('marks never count as text and stay where they are', () => {
  const marks = ['MARK-A', 'MARK-B'];
  const html = 'MARK-Aone<div>tMARK-Bwo</div><div>three</div>';
  assert.deepStrictEqual(paragraphsOf(html, { marks }).map((p) => p.text), ['one', 'two', 'three']);
  // a marker goes behind a mark that opens a paragraph, so the selection includes it
  const on = setList(html, 'bullet', true, { first: 0, last: 1 }, { marks });
  assert.strictEqual(on, '<div data-li="1">MARK-A• one</div><div data-li="1">• tMARK-Bwo</div><div>three</div>');
  assert.strictEqual(listsState(on, 'bullet', { first: 0, last: 1 }, { marks }), true);
  assert.strictEqual(setList(on, 'bullet', false, null, { marks }), '<div>MARK-Aone</div><div>tMARK-Bwo</div><div>three</div>');
  // a mark standing alone between tags does not hide the paragraph's first text
  assert.strictEqual(setList('<div><b>MARK-A</b>text</div>', 'bullet', true, null, { marks }), '<div data-li="1"><b>MARK-A</b>• text</div>');
});

// ---- list levels and numbers ----

test('markers: bullets and numbers by level', () => {
  assert.deepStrictEqual([1, 2, 3, 4, 5].map((l) => markerFor('bullet', l)), ['• ', '◦ ', '▪ ', '• ', '◦ ']);
  assert.deepStrictEqual([1, 2, 3, 4, 5].map((l) => markerFor('number', l, 4)), ['4. ', 'd. ', 'iv. ', '4. ', 'd. ']);
  assert.strictEqual(markerFor('number', 2, 28), 'ab. ');
  assert.strictEqual(markerFor('number', 3, 9), 'ix. ');
});

test('list items: a bullet anywhere, a number only in a block with a level', () => {
  assert.deepStrictEqual(listItem('• a'), { kind: 'bullet', level: 1, len: 2 });
  assert.deepStrictEqual(listItem('◦ a', 2), { kind: 'bullet', level: 2, len: 2 });
  assert.strictEqual(listItem('1. a'), null); // typed text without a level is no list item
  assert.deepStrictEqual(listItem('12. a', 1), { kind: 'number', level: 1, len: 4 });
  assert.deepStrictEqual(listItem('iv. a', 3), { kind: 'number', level: 3, len: 4 });
  assert.strictEqual(listItem('plain', 2), null);
});

test('numbered list on: loose lines become blocks with a level, numbered in order', () => {
  const out = setList('a<br>b<br>c', 'number', true);
  assert.strictEqual(out, '<div data-li="1">1. a</div><div data-li="1">2. b</div><div data-li="1">3. c</div>');
  assert.strictEqual(richToPlain(out), '1. a\n2. b\n3. c');
  assert.ok(listsState(out, 'number'));
  assert.ok(!listsState(out, 'bullet'));
  assert.strictEqual(setList(out, 'number', false), '<div>a</div><div>b</div><div>c</div>');
});

test('list on for one loose line: the loose lines become blocks, the paragraphs stay', () => {
  const out = setList('a<br>b<br>c', 'bullet', true, { first: 1, last: 1 });
  assert.strictEqual(out, '<div>a</div><div data-li="1">• b</div><div>c</div>');
  assert.strictEqual(richToPlain(out), 'a\n• b\nc');
  // a blank line stays one blank line
  assert.strictEqual(setList('a<br><br>b', 'bullet', true), '<div data-li="1">• a</div><div><br></div><div data-li="1">• b</div>');
  assert.strictEqual(richToPlain(setList('a<br><br>b', 'bullet', true)), '• a\n\n• b');
  // a number typed before the paragraph is replaced, not doubled
  assert.strictEqual(setList('Shopping<div>1. Milk</div>', 'number', true, { first: 1, last: 1 }), 'Shopping<div data-li="1">1. Milk</div>');
});

test('bullets to numbers and back keep levels; the bullet button gives blocks with level 1', () => {
  const html = 'Intro<div>Alpha<br>soft line</div><div><b>Beta</b> <i>tail</i></div>';
  const on = setList(html, 'bullet', true);
  assert.strictEqual(on, '<div data-li="1">• Intro</div><div data-li="1">• Alpha<br>soft line</div><div data-li="1"><b>• Beta</b> <i>tail</i></div>');
  const nested = shiftLevels(on, 1, { first: 1, last: 2 });
  assert.strictEqual(nested, '<div data-li="1">• Intro</div><div data-li="2">◦ Alpha<br>soft line</div><div data-li="2"><b>◦ Beta</b> <i>tail</i></div>');
  const numbered = setList(nested, 'number', true);
  assert.strictEqual(numbered, '<div data-li="1">1. Intro</div><div data-li="2">a. Alpha<br>soft line</div><div data-li="2"><b>b. Beta</b> <i>tail</i></div>');
});

test('levels: Tab and Shift+Tab stay within 1..5, each level counts on its own', () => {
  let h = setList('a<br>b<br>c<br>d<br>e', 'number', true);
  h = shiftLevels(h, 1, { first: 1, last: 2 });
  assert.deepStrictEqual(texts(h), ['1. a', 'a. b', 'b. c', '2. d', '3. e']);
  h = shiftLevels(h, 1, { first: 2, last: 2 });
  assert.deepStrictEqual(texts(h), ['1. a', 'a. b', 'i. c', '2. d', '3. e']);
  h = shiftLevels(h, 1, { first: 4, last: 4 });
  assert.deepStrictEqual(texts(h), ['1. a', 'a. b', 'i. c', '2. d', 'a. e']);
  for (let k = 0; k < 6; k++) h = shiftLevels(h, 1, { first: 2, last: 2 });
  assert.deepStrictEqual(paragraphsOf(h).map((p) => p.li), [1, 2, 5, 1, 2]);
  assert.strictEqual(shiftLevels(h, -1, { first: 0, last: 0 }), h); // level 1 stays
  h = shiftLevels(h, -1);
  assert.deepStrictEqual(texts(h), ['1. a', '2. b', '1. c', '3. d', '4. e']); // (level 4 counts 1. 2. …)
});

test('renumber: after an insert or delete, a plain paragraph ends the list, bullets get their level\'s glyph', () => {
  assert.deepStrictEqual(texts(renumber('<div data-li="1">5. a</div><div data-li="1">1. b</div><div data-li="1">1. c</div>')), ['1. a', '2. b', '3. c']);
  assert.deepStrictEqual(texts(renumber('<div data-li="1">1. a</div><div>x</div><div data-li="1">7. c</div>')), ['1. a', 'x', '1. c']);
  assert.deepStrictEqual(texts(renumber('<div data-li="3">• a</div><div data-li="2">▪ b</div>')), ['▪ a', '◦ b']);
  const same = '<div data-li="1">1. a</div><div data-li="1">2. b</div>';
  assert.strictEqual(renumber(same), same); // the very same string when nothing changes
  // a bullet from before list levels is left as it is, typed numbers without a level too
  assert.strictEqual(renumber('• a<br>3. b'), '• a<br>3. b');
});

test('renumber keeps selection marks, also one inside the marker', () => {
  const A = '\u2063A', B = '\u2063B';
  const out = renumber(`<div data-li="1">1. a</div><div data-li="1">9${A}. b${B}</div>`, { marks: [A, B] });
  assert.strictEqual(out, `<div data-li="1">1. a</div><div data-li="1">2. ${A}b${B}</div>`);
  const lead = setList(`${A}x`, 'number', true, null, { marks: [A] });
  assert.strictEqual(lead, `<div data-li="1">${A}1. x</div>`);
});

test('a level on a paragraph without a marker counts for nothing', () => {
  assert.strictEqual(setList('<div data-li="2">◦ a</div>', 'bullet', false), '<div>a</div>');
  assert.strictEqual(setList('<div data-li="2">a</div>', 'bullet', true), '<div data-li="1">• a</div>');
});

test('parseRich: list levels of paragraphs, soft lines as continuations, text after a block on its own line', () => {
  const paras = parseRich('<div data-li="2">◦ a<br>more</div>after<div>x</div>');
  assert.deepStrictEqual(paras.map((p) => p.map((r) => r.t).join('')), ['◦ a', 'more', 'after', 'x']);
  assert.deepStrictEqual(paras.map((p) => [p.li || 0, !!p.cont]), [[2, false], [2, true], [0, false], [0, false]]);
  assert.strictEqual(richToPlain('a<div>b</div>c'), 'a\nb\nc');
});

test('layoutRich: a list item hangs – its wrapped lines start after the marker, the level indents it', () => {
  const measure = (t) => t.length * 10; // 10 per character
  const para = parseRich('<div data-li="2">◦ one two three four</div>')[0];
  para.indent = 30; para.hang = 20; // what the export sets: (level − 1) · 1.5 em, the marker's width
  const lines = layoutRich([para], 130, measure);
  assert.deepStrictEqual(lines.map((l) => [l.x0, l.runs.map((r) => r.t).join('')]), [[30, '◦ one two'], [50, 'three'], [50, 'four']]);
  assert.ok(lines.every((l) => l.x0 + l.width <= 130));
  // without a level nothing moves
  assert.deepStrictEqual(layoutRich(parseRich('• a b'), 100, measure).map((l) => l.x0), [0]);
});

test('numbering keeps a date or other number the line starts with, and gives it back', () => {
  const { setList } = require('../../../src/shared/bullets');
  const { richToPlain } = require('../../../src/shared/richtext');
  for (const text of ['24. Dezember', '3. Mai frei']) {
    const on = setList(text, 'number', true);
    assert.strictEqual(richToPlain(on), '1. ' + text);
    assert.strictEqual(richToPlain(setList(on, 'number', false)), text);
  }
  assert.strictEqual(richToPlain(setList('1. a<br>2. b', 'number', true)), '1. a\n2. b');
});

test('renumbering does not take a word or an abbreviation with a dot for a number', () => {
  const { renumber } = require('../../../src/shared/bullets');
  for (const html of [
    '<div data-li="1">1. a</div><div data-li="1">ca. 5 kg</div>',
    '<div data-li="1">1. a</div><div data-li="1">z. B. das</div>',
    '<div data-li="2">a. x</div><div data-li="2">z. B. das</div>',
    '<div data-li="2">a. x</div><div data-li="2">etc. und so</div>',
  ]) assert.strictEqual(renumber(html), html);
  assert.strictEqual(renumber('<div data-li="2">c. x</div><div data-li="2">c. y</div>'), '<div data-li="2">a. x</div><div data-li="2">b. y</div>');
  assert.strictEqual(renumber('<div data-li="3">iv. x</div>'), '<div data-li="3">i. x</div>');
});

test('undo and redo keys follow the letter of the layout, the key position only without one', () => {
  const { historyKey } = require('../../../src/shared/bullets');
  const k = (key, code, shiftKey = false) => historyKey({ ctrlKey: true, altKey: false, shiftKey, key, code });
  assert.strictEqual(k('z', 'KeyZ'), 'undo');
  assert.strictEqual(k('y', 'KeyZ'), 'redo'); // German keyboard: Y sits where Z is in the US one
  assert.strictEqual(k('z', 'KeyY'), 'undo');
  assert.strictEqual(k('Z', 'KeyZ', true), 'redo');
  assert.strictEqual(k('я', 'KeyZ'), 'undo');
  assert.strictEqual(k('н', 'KeyY'), 'redo');
  assert.strictEqual(k('a', 'KeyA'), null);
  assert.strictEqual(historyKey({ ctrlKey: false, key: 'z', code: 'KeyZ' }), null);
});
