'use strict';
const test = require('node:test');
const assert = require('node:assert');

test('Russian dictionary: patterns and plurals', () => {
  const ru = require('../../../src/shared/i18n-ru');
  const tr = (s) => { if (ru.words[s]) return ru.words[s]; for (const [re, rep] of ru.patterns) if (re.test(s)) return s.replace(re, rep); return s; };
  assert.strictEqual(tr('Import PDF'), 'Импорт PDF');
  assert.strictEqual(tr('Page 12'), 'Страница 12');
  assert.strictEqual(tr('1 page · 26.10.2026'), '1 страница · 26.10.2026');
  assert.strictEqual(tr('3 pages · x'), '3 страницы · x');
  assert.strictEqual(tr('11 pages · x'), '11 страниц · x');
  assert.strictEqual(tr('Could not save: disk full'), 'Не удалось сохранить: disk full');
  assert.strictEqual(tr('My own notebook title'), 'My own notebook title');
});

test('Russian dictionary covers both OCR startup messages by exact text', () => {
  const ru = require('../../../src/shared/i18n-ru');
  const { OCR_DATA_ERROR } = require('../../../src/shared/ocr-errors');
  assert.match(ru.words[OCR_DATA_ERROR], /переустановите StudyNotes/);
  assert.match(ru.words['Text recognition did not answer – please try again'], /попробуйте ещё раз/);
});

test('Russian dictionary covers study review picture/text role strings', () => {
  const ru = require('../../../src/shared/i18n-ru');
  for (const key of [
    'Text', 'Picture', 'All as text', 'All as pictures',
    'Text pictures are read by the AI and become text in your notes; pictures are inserted as pictures.',
  ]) {
    assert.strictEqual(typeof ru.words[key], 'string', key);
    assert.ok(ru.words[key].length > 0, key);
  }
});

test('Russian dictionary covers the notes style page', () => {
  const ru = require('../../../src/shared/i18n-ru');
  // as the app translates: the whole trimmed text, then the first pattern that matches
  const tr = (s) => ru.words[s] || ru.patterns.reduce((out, [re, rep]) => out ?? (re.test(s) ? s.replace(re, rep) : null), null) || s;
  for (const key of ['Colours', 'Marker behind headings', 'Classic', 'Pastel markers', 'Night pastel', 'White paper', 'Dark paper',
    'Text', 'Heading 1', 'Marker heading 1', 'Marker heading 2', 'Formulas', 'Side notes', 'Warnings', 'Text with a', '← side note', 'warning',
    'Notes style preset']) {
    assert.notStrictEqual(tr(key), key, key);
  }
  assert.strictEqual(tr('Heading 1 (white paper)'), 'Заголовок 1 (белая бумага)');
  assert.strictEqual(tr('Text (dark paper)'), 'Текст (тёмная бумага)');
});
