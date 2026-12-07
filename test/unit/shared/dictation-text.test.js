'use strict';
// The text filter and the automatic language choice of dictation.
const test = require('node:test');
const assert = require('node:assert');
const { isNoise, languageChoice, dictationLanguages, pickLanguage } = require('../../../src/shared/speech-models');

test('dictation: what Whisper writes into silence is dropped', () => {
  for (const text of [
    '', ' ... ', '?!', '(Musik)', '[BLANK_AUDIO]', '♪ ♪',
    '(Musik) (Applaus)', '[Music] [Applause]', '(Musik), [Lachen].', '♪ (Musik) ♪ (Applaus) ♪',
    'Untertitel', 'Untertitel der Amara.org-Community', 'Untertitelung aufgrund der Amara.org-Community',
    'Untertitel im Auftrag des ZDF für funk, 2017', 'Untertitelung des ZDF, 2020', 'Untertitel von Alex Muster',
    'Subtitles by the Amara.org community', 'Thanks for watching!', 'Thank you for watching.', 'Thank you so much for watching. Thank you for watching.',
    'Субтитры', 'Субтитры сделал ExampleUser', 'Субтитры создавал ExampleUser', 'Субтитры подготовлены сообществом Amara.org',
    'Редактор субтитров А.Иванов Корректор Б.Петров', 'Продолжение следует...',
  ]) assert.strictEqual(isNoise(text), true, JSON.stringify(text));
});

test('dictation: a sentence that only mentions such words is typed', () => {
  for (const text of [
    'Untertitel sind für die Barrierefreiheit wichtig.',
    'Die Untertitel von Videos soll man prüfen.',
    'Subtitles by hand take a long time to write.',
    'He said thank you for watching the children.',
    'Нужно добавить субтитры к лекции.',
    'Субтитры делают видео понятнее.',
    'Продолжение следует из второй теоремы.',
    'Bitte die Folie speichern. Thanks for watching!',
    'f(x) = 2x (see above)',
    '(a) plus (b)',
    '[1] and [2]',
    'Yes.',
  ]) assert.strictEqual(isNoise(text), false, JSON.stringify(text));
});

test('dictation languages: automatic among Russian, German and English by default, whatever the app language', () => {
  for (const lang of [undefined, 'en', 'de', 'ru']) {
    assert.strictEqual(languageChoice({ lang }), 'auto');
    assert.deepStrictEqual(dictationLanguages({ lang }), ['russian', 'german', 'english']);
  }
  // older settings hold a language that may only have been the silent default
  assert.strictEqual(languageChoice({ speech: { language: 'english' } }), 'auto');
});

test('dictation languages: the set is a list from the settings', () => {
  assert.deepStrictEqual(dictationLanguages({ speech: { languages: ['german', 'french', 'klingon'] } }), ['german', 'french']);
  assert.deepStrictEqual(dictationLanguages({ speech: { languages: [] } }), ['russian', 'german', 'english']);
});

test('dictation languages: one picked by hand overrides', () => {
  assert.deepStrictEqual(dictationLanguages({ speech: { fixedLanguage: 'german', language: 'german' } }), ['german']);
  // older settings: a language outside the set can only have been picked by hand
  assert.deepStrictEqual(dictationLanguages({ speech: { language: 'french' } }), ['french']);
  assert.strictEqual(languageChoice({ speech: { language: 'french', fixedLanguage: 'auto' } }), 'auto');
});

test('language detection: the likeliest allowed language wins', () => {
  const logits = { french: 20, german: 12, russian: 9, english: 11 };
  assert.strictEqual(pickLanguage(logits, ['russian', 'german', 'english']), 'german');
  assert.strictEqual(pickLanguage(logits, ['russian', 'english']), 'english');
});

test('language detection: the previous phrase counts a little, more for a short phrase', () => {
  const set = ['russian', 'german', 'english'];
  const close = { russian: 10, german: 10.5, english: 2 };
  assert.strictEqual(pickLanguage(close, set, 'russian', 8), 'russian'); // a near tie does not flap
  assert.strictEqual(pickLanguage({ russian: 10, german: 12, english: 2 }, set, 'russian', 8), 'german'); // a clear switch happens
  assert.strictEqual(pickLanguage({ russian: 10, german: 12, english: 2 }, set, 'russian', 1.5), 'russian');
  assert.strictEqual(pickLanguage({ russian: 10, german: 16, english: 2 }, set, 'russian', 1.5), 'german');
});

test('language detection: without scores the previous or first language stays', () => {
  assert.strictEqual(pickLanguage({}, ['russian', 'german'], 'german'), 'german');
  assert.strictEqual(pickLanguage({}, ['russian', 'german'], 'french'), 'russian');
});

test('dictation languages: an older stored language stays unless it was the silent default of the app language', () => {
  // the silent default followed the app language: German, Russian, otherwise English
  for (const [lang, language] of [['de', 'german'], ['ru', 'russian'], ['en', 'english'], ['fr', 'english'], [undefined, 'english']]) {
    assert.strictEqual(languageChoice({ lang, speech: { language } }), 'auto', `${lang}: ${language}`);
  }
  // anything else was picked by hand, also when it is one of the user's languages
  for (const [lang, language] of [['de', 'english'], ['de', 'russian'], ['ru', 'german'], ['en', 'german'], [undefined, 'russian']]) {
    assert.strictEqual(languageChoice({ lang, speech: { language } }), language, `${lang}: ${language}`);
    assert.deepStrictEqual(dictationLanguages({ lang, speech: { language } }), [language]);
  }
});

test('dictation languages: "Automatic" has a Russian translation', () => {
  const { words } = require('../../../src/shared/i18n-ru');
  assert.strictEqual(words.Automatic, 'Автоматически');
});
