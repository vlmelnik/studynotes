'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseRich, richToPlain, layoutRich, plainToHtml } = require('../../../src/shared/richtext');

test('rich text: parse, plain text, wrapping', () => {
  const p = parseRich('Hello <b>bold <i>both</i></b> <u>u</u><div>second</div><div><br></div><div>x &amp; y</div>');
  assert.strictEqual(richToPlain('a<br>b<div>c</div>'), 'a\nb\nc');
  assert.deepStrictEqual(p[0].map((r) => [r.t, r.b, r.i, r.u]), [['Hello ', false, false, false], ['bold ', true, false, false], ['both', true, true, false], [' ', false, false, false], ['u', false, false, true]]);
  assert.strictEqual(p[1][0].t, 'second');
  assert.strictEqual(richToPlain(plainToHtml('a < b\nc')), 'a < b\nc');
  const lines = layoutRich(parseRich('aaa bbb ccc'), 6, (t) => t.length);
  assert.deepStrictEqual(lines.map((l) => l.runs.map((r) => r.t).join('')), ['aaa', 'bbb', 'ccc']);
  const long = layoutRich(parseRich('abcdefghij'), 4, (t) => t.length);
  assert.deepStrictEqual(long.map((l) => l.runs.map((r) => r.t).join('')), ['abcd', 'efgh', 'ij']);
});

test('richtext: out-of-range character references do not crash export parsing', () => {
  const { parseRich } = require('../../../src/shared/richtext');
  assert.doesNotThrow(() => parseRich('a &#99999999; b &#x110000; c'));
});

test('an extension inline element is one atomic run with its fallback text', () => {
  const { parseRich, richToPlain, layoutRich } = require('../../../src/shared/richtext');
  const html = 'a <span data-x="rich-paste:math" data-v="\\frac{1}{2} &amp; x" data-display="1">$$\\frac{1}{2}$$</span> <b>c d</b>';
  const runs = parseRich(html)[0];
  const f = runs.find((r) => r.ix);
  assert.strictEqual(f.ix, 'rich-paste:math');
  assert.strictEqual(f.iv, '\\frac{1}{2} & x');
  assert.strictEqual(f.disp, true);
  assert.strictEqual(f.t, '$$\\frac{1}{2}$$');
  assert.strictEqual(richToPlain(html), 'a $$\\frac{1}{2}$$ c d');
  // never broken, even when wider than the line
  const lines = layoutRich(parseRich(html), 20, (t) => t.length * 5);
  const placed = lines.flatMap((l) => l.runs).filter((r) => r.ix);
  assert.strictEqual(placed.length, 1);
  assert.strictEqual(placed[0].t, '$$\\frac{1}{2}$$');
  // a bad kind is an ordinary span; an unclosed element still ends up as one run
  assert.ok(!parseRich('<span data-x="Bad Kind" data-v="1">t</span>')[0].some((r) => r.ix));
  assert.strictEqual(parseRich('<span data-x="k" data-v="1">$1$')[0][0].ix, 'k');
});

test('richtext: breaking a too-long word never splits a surrogate pair', () => {
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  const lines = layoutRich(parseRich('\u{1F1E9}\u{1F1EA}\u{1F1EB}\u{1F1F7}\u{1D400}x'), 3, (t) => t.length);
  const parts = lines.flatMap((l) => l.runs.map((r) => r.t));
  assert.ok(parts.length > 1, 'the word is broken');
  for (const t of parts) assert.ok(!lone.test(t), `no lone surrogate in ${JSON.stringify(t)}`);
  assert.strictEqual(parts.join(''), '\u{1F1E9}\u{1F1EA}\u{1F1EB}\u{1F1F7}\u{1D400}x');
});

test('editedPlain: the lines of a box without formatting, one per line shown', () => {
  const { editedPlain } = require('../../../src/shared/richtext');
  // [sanitized markup, text]; the browser's innerText agrees on every case not marked "fix"
  const cases = [
    ['', ''],
    ['a', 'a'],
    ['a<br>b', 'a\nb'],
    ['a<br><br>b', 'a\n\nb'],
    ['<br>a', '\na'],
    ['a<br>', 'a'], // (a line break at the very end only holds the caret's empty line)
    ['a<br><br>', 'a\n'],
    ['<br>', ''],
    ['a<div>b</div>', 'a\nb'],
    ['<div>a</div><div>b</div>', 'a\nb'],
    ['<div>a<br>b</div>', 'a\nb'],
    ['a<div><br></div>', 'a\n'], // (the empty last line the caret stands on)
    ['<div>a</div><div><br></div>', 'a\n'],
    ['<div><br></div>', ''],
    ['a<div><br></div><div>b</div>', 'a\n\nb'], // fix: innerText "a\n\n\nb"
    ['<div>a</div><div><br></div><div>b</div>', 'a\n\nb'], // fix
    ['<div>a</div><div><br></div><div><br></div><div>b</div>', 'a\n\n\nb'], // fix: one empty line each
    ['<div>a</div><div><br></div><div><br></div>', 'a\n\n'], // fix
    ['<div><br></div><div>a</div>', '\na'], // fix: innerText "\n\na"
    ['<div>a<br></div><div>b</div>', 'a\nb'], // fix: a <br> ending a block makes no line
    ['<div><div>a</div><div>b</div></div>', 'a\nb'],
    ['a<div>b<div>c</div>d</div>', 'a\nb\nc\nd'],
    ['<div></div>a', 'a'],
    ['a &amp; b &lt;c&gt;', 'a & b <c>'],
    ['x<span>y</span>z', 'xyz'],
    ['a\tb', 'a\tb'],
    ['• a<br>• <br><div>• b</div>', '• a\n• \n• b'],
    ['• <span data-x="rich-paste:math" data-v="x">$x$</span><br>• b', '• $x$\n• b'],
  ];
  for (const [html, text] of cases) assert.strictEqual(editedPlain(html), text, html);
});

test('richToPlain: blank lines typed with Enter (rich boxes keep their text as before)', () => {
  assert.strictEqual(richToPlain('<div>a</div><div><br></div><div>b</div>'), 'a\n\nb');
  assert.strictEqual(richToPlain('a<div><br></div><div>b</div>'), 'a\n\nb');
  assert.strictEqual(richToPlain('<div><br></div><div>a</div>'), '\na');
  assert.strictEqual(richToPlain('a<br><br>b'), 'a\n\nb');
  assert.strictEqual(richToPlain('<b>• a</b><br>• b'), '• a\n• b');
});
