'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseRich, richToPlain, layoutRich, plainToHtml, inlineKey } = require('../../../src/shared/richtext');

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

test('lineBox: a formula picture is placed on the baseline like a CSS inline box, not as 115% of its height', () => {
  const { lineBox } = require('../../../src/shared/richtext');
  const m = { asc: 0.9, desc: -0.25 };
  const strut = lineBox({ size: 12, lh: 1.3, ...m, imgs: [] });
  // text only: the line is the strut, the baseline sits half-leading + ascent from the top
  assert.ok(Math.abs(strut.h - 15.6) < 1e-9);
  assert.ok(Math.abs(strut.base - ((15.6 - 1.15 * 12) / 2 + 0.9 * 12)) < 1e-9);
  // a formula that fits inside the strut leaves the line as it is (115% of 14 would be 16.1)
  const small = lineBox({ size: 12, lh: 1.3, ...m, imgs: [{ height: 14, baseline: 11 }] });
  assert.ok(Math.abs(small.h - strut.h) < 1e-9 && Math.abs(small.base - strut.base) < 1e-9);
  // a tall formula grows the line only by what sticks out above or below the strut
  const tall = lineBox({ size: 12, lh: 1.3, ...m, imgs: [{ height: 30, baseline: 20 }, { height: 10, baseline: 4 }] });
  const below = strut.h - strut.base;
  assert.ok(Math.abs(tall.base - 20) < 1e-9);
  assert.ok(Math.abs(tall.h - (20 + Math.max(below, 10))) < 1e-9);
  // a picture's transparent margin (pad) is not part of the line: the formula's own box is
  const padded = lineBox({ size: 12, lh: 1.3, ...m, imgs: [{ height: 31, baseline: 20.5, pad: 0.5 }, { height: 11, baseline: 4.5, pad: 0.5 }] });
  assert.ok(Math.abs(padded.h - tall.h) < 1e-9 && Math.abs(padded.base - tall.base) < 1e-9);
});

test('layoutRich keeps closing punctuation with a formula and an opening bracket with the formula after it', () => {
  const f = '<span data-x="rich-paste:math" data-v="I_{RRM}">$I_{RRM}$</span>';
  const measure = (t, st) => (st.ix ? 30 : t.length * 5);
  const text = (lines) => lines.map((l) => l.runs.map((r) => (r.ix ? '[F]' : r.t)).join(''));
  // "aaaa bbb [F]" fills 75 of 80; ")," does not fit: the formula moves down with it
  assert.deepStrictEqual(text(layoutRich(parseRich(`aaaa bbb ${f}), x`), 80, measure)), ['aaaa bbb', '[F]), x']);
  // "(" is kept with the formula after it
  assert.deepStrictEqual(text(layoutRich(parseRich(`aaaa bbbb (${f}) x`), 80, measure)), ['aaaa bbbb', '([F]) x']);
  // the x positions start again on the new line
  const lines = layoutRich(parseRich(`aaaa bbb ${f}), x`), 80, measure);
  assert.deepStrictEqual(lines[1].runs.map((r) => r.x), [0, 30, 40, 45]);
  assert.strictEqual(lines[1].width, 50);
  assert.strictEqual(lines[0].width, 40);
  // nothing to carry: a line made only of glued pieces still breaks
  assert.deepStrictEqual(text(layoutRich(parseRich(`${f}).`), 20, measure)), ['[F]', ').']);
});

test('an inline element inside nested spans: the run carries the merged size and colour (the export picture is looked up by them)', () => {
  const html = '<span data-c="#D62828">a<span data-fs="20">b <span data-x="rich-paste:math" data-v="x^2">x</span></span></span>';
  const run = parseRich(html)[0].find((r) => r.ix);
  assert.equal(run.fs, 20);
  assert.equal(run.c, '#d62828');
  assert.equal(inlineKey(run.ix, run.iv, run.disp, run.fs || 14, run.c || '#000000'), 'rich-paste:math|x^2|0|20|#d62828');
});
