'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { notebookTerms } = require('../../../src/shared/notebook-terms');

const page = (texts = [], items = []) => ({ texts, items, strokes: [] });

test('terms: headings, bold words and table header cells, not the rest', () => {
  const got = notebookTerms([page(
    [{ html: '<span data-heading="1" data-fs="20">Ferranti effect</span><br>On a long <b>unloaded</b> line the voltage rises.' }],
    [{ type: 'table', hdr: true, cells: [[{ t: 'Snubber' }, { t: 'Hysterese' }], [{ t: 'plain' }, { t: 'Tastgrad', b: true }]] }],
  )]);
  assert.deepStrictEqual(got, ['Ferranti', 'effect', 'unloaded', 'Snubber', 'Hysterese', 'Tastgrad']);
});

test('terms: a table without a header row gives only its bold cells', () => {
  assert.deepStrictEqual(notebookTerms([page([], [{ type: 'table', cells: [[{ t: 'Spannung' }]] }, { type: 'image' }])]), []);
});

test('terms: each word once, with letters only; short words only when they are abbreviations', () => {
  const html = '<b>Zener-Diode, zener-diode: the PWM of H2O in 2026 (IGBT) – R1 $\\frac{U}{I}$ \\omega Об ШИМ скважность.</b>';
  assert.deepStrictEqual(notebookTerms([page([{ html }])]), ['Zener-Diode', 'PWM', 'IGBT', 'ШИМ', 'скважность']);
});

test('terms: a box that is bold as a whole, with or without html; contents pages and formulas are left out', () => {
  const got = notebookTerms([page([
    { b: true, text: 'Kirchhoff <and> Ohm' },
    { b: true, html: 'Thevenin' },
    { b: true, html: 'Contents', contents: true },
    { html: '<b><span data-x="math" data-v="x">formula</span> Norton</b>' },
    { html: 'ordinary text' },
  ])]);
  assert.deepStrictEqual(got, ['Kirchhoff', 'Thevenin', 'Norton']);
});

test('terms: at most 40, from the first pages given, and nothing past them is read', () => {
  const word = (i) => `Wort${'abcdefghij'[i % 10]}${'abcdefghij'[(i / 10) | 0]}`;
  const pages = (function* () {
    yield page([{ b: true, text: Array.from({ length: 60 }, (_, i) => word(i)).join(' ') }]);
    throw new Error('a further page was read');
  })();
  assert.deepStrictEqual(notebookTerms(pages), Array.from({ length: 40 }, (_, i) => word(i)));
  assert.deepStrictEqual(notebookTerms([{}, undefined, page()]), []);
});
