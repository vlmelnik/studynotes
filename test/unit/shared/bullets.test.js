'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { BULLET, paragraphsOf, setBullets, bulletsState, setBulletLines, bulletLinesState, selectedParagraphs } = require('../../../src/shared/bullets');
const { richToPlain } = require('../../../src/shared/richtext');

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
  const out = setBullets(html, true);
  assert.strictEqual(out, '• Intro<div>• First<br>continued</div><div>• Second</div>');
  assert.strictEqual(richToPlain(out), '• Intro\n• First\ncontinued\n• Second');
});

test('bullets never cut through inline tags', () => {
  const html = '<div><b>bold<br>still bold</b></div><div><i>ital</i> tail</div>';
  const out = setBullets(html, true);
  assert.strictEqual(out, '<div><b>• bold<br>still bold</b></div><div><i>• ital</i> tail</div>');
  assert.strictEqual(setBullets(out, false), html);
  // loose lines: the tag stays whole, each line gets its bullet inside it
  assert.strictEqual(setBullets('<b>one<br>two</b>', true), '<b>• one<br>• two</b>');
});

test('bullets before an inline element go in front of it', () => {
  const html = '<span data-x="rich-paste:math" data-v="x">$$x$$</span> tail';
  assert.strictEqual(setBullets(html, true), '• <span data-x="rich-paste:math" data-v="x">$$x$$</span> tail');
  assert.strictEqual(setBullets('• <span data-x="rich-paste:math" data-v="x">$$x$$</span> tail', false), html);
});

test('bullets are not added twice and empty paragraphs stay empty', () => {
  const html = '• one<div><br></div><div>two</div><div>   </div>';
  assert.strictEqual(setBullets(html, true), '• one<div><br></div><div>• two</div><div>   </div>');
});

test('bullets off removes them from every paragraph that has one', () => {
  const html = '• a<div>• b<br>c</div><div>d</div>';
  assert.strictEqual(setBullets(html, false), 'a<div>b<br>c</div><div>d</div>');
});

test('bullets: a non-breaking space after the bullet counts', () => {
  assert.strictEqual(setBullets('•&nbsp;a<div>• b</div>', false), 'a<div>b</div>');
});

test('bullets can be limited to a range of paragraphs', () => {
  const html = 'a<div>b</div><div>c</div><div>d</div>';
  assert.strictEqual(setBullets(html, true, { first: 1, last: 2 }), 'a<div>• b</div><div>• c</div><div>d</div>');
  assert.strictEqual(setBullets('• a<div>• b</div><div>• c</div>', false, { first: 1, last: 1 }), '• a<div>b</div><div>• c</div>');
});

test('bullets state: all (non-empty) paragraphs in range have one', () => {
  assert.strictEqual(bulletsState('• a<div>• b</div><div><br></div>'), true);
  assert.strictEqual(bulletsState('• a<div>b</div>'), false);
  assert.strictEqual(bulletsState('• a<div>b</div>', { first: 0, last: 0 }), true);
  assert.strictEqual(bulletsState(''), false);
  assert.strictEqual(bulletsState('<div><br></div>'), false);
});

test('plain text: one bullet per non-empty line, optional range, toggle off', () => {
  assert.strictEqual(setBulletLines('a\n\nb\nc', true), '• a\n\n• b\n• c');
  assert.strictEqual(setBulletLines('a\nb\nc', true, { first: 1, last: 1 }), 'a\n• b\nc');
  assert.strictEqual(setBulletLines('• a\n• b', false), 'a\nb');
  assert.strictEqual(setBulletLines('• a\nb', false, { first: 1, last: 1 }), '• a\nb');
  assert.strictEqual(bulletLinesState('• a\n• b'), true);
  assert.strictEqual(bulletLinesState('• a\nb'), false);
  assert.strictEqual(bulletLinesState('• a\nb', { first: 0, last: 0 }), true);
});

test('stored text stays readable: the bullet is a literal "• " prefix', () => {
  assert.strictEqual(BULLET, '• ');
  const out = setBullets('<b>x</b><div>y</div>', true);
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
  // a bullet goes behind a mark that opens a paragraph, so the selection includes it
  const on = setBullets(html, true, { first: 0, last: 1 }, { marks });
  assert.strictEqual(on, 'MARK-A• one<div>• tMARK-Bwo</div><div>three</div>');
  assert.strictEqual(bulletsState(on, { first: 0, last: 1 }, { marks }), true);
  assert.strictEqual(setBullets(on, false, null, { marks }), html);
  // a mark standing alone between tags does not hide the paragraph's first text
  assert.strictEqual(setBullets('<b>MARK-A</b>text', true, null, { marks }), '<b>MARK-A</b>• text');
});
