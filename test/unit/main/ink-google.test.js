'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { inkRequest, inkAnswer, recognizeGoogle } = require('../../../src/main/ink-google');

test('Google handwriting: strokes from the top-left of the writing, language and context', () => {
  const r = inkRequest([[100, 50, 110, 60], [120, 50, 130, 70]], { lang: 'de', pre: 'Ein Erdschluss liegt vor, wenn ein Außenleiter' });
  const q = r.requests[0];
  assert.deepStrictEqual(q.ink[0], [[0, 10], [0, 10]]);
  assert.deepStrictEqual(q.ink[1], [[20, 30], [0, 20]]);
  assert.strictEqual(q.language, 'de');
  assert.strictEqual(q.pre_context.length, 40);
  assert.deepStrictEqual(q.writing_guide, { writing_area_width: 30, writing_area_height: 20 });
});

test('Google handwriting: the best reading, errors are said', async () => {
  assert.strictEqual(inkAnswer(['SUCCESS', [['id', ['Erdschluss', 'Erdschlus'], [], {}]]]), 'Erdschluss');
  assert.throws(() => inkAnswer(['FAILED_TO_PARSE_REQUEST_BODY']), /could not read/);
  const fetch = async (url, o) => ({ ok: true, json: async () => ['SUCCESS', [['x', [JSON.parse(o.body).requests[0].language]]]] });
  assert.deepStrictEqual(await recognizeGoogle([[0, 0, 5, 5]], { lang: 'ru' }, fetch), { text: 'ru' });
});

test('Google handwriting, language by itself: Russian or German from what each reads', () => {
  const { pickLanguage } = require('../../../src/main/ink-google');
  // clearly Russian: only Cyrillic, not the same letters as the German reading
  assert.strictEqual(pickLanguage({ de: 'Mpubem', ru: 'привет' }, ''), 'ru');
  // the Russian model reads Latin writing as Latin (or mixed): German
  assert.strictEqual(pickLanguage({ de: 'Strom', ru: 'Strom' }, ''), 'de');
  assert.strictEqual(pickLanguage({ de: 'Spannung', ru: 'Spаннунг' }, ''), 'de');
  // letters that look the same in both scripts: the words before decide
  assert.strictEqual(pickLanguage({ de: 'ok', ru: 'ок' }, 'Der Strom ist'), 'de');
  assert.strictEqual(pickLanguage({ de: 'ok', ru: 'ок' }, 'Ток течёт и'), 'ru');
  assert.strictEqual(pickLanguage({ de: 'ok', ru: 'ок' }, ''), 'de');
  // the start of a page (no words before): the app's language decides – КТО ТАМ in a Russian app
  assert.strictEqual(pickLanguage({ de: 'KTO TAM', ru: 'КТО ТАМ' }, '', 'ru'), 'ru');
  assert.strictEqual(pickLanguage({ de: 'KTO TAM', ru: 'КТО ТАМ' }, '', 'de'), 'de');
  // one model read nothing: the other one
  assert.strictEqual(pickLanguage({ de: '', ru: 'да' }, ''), 'ru');
  assert.strictEqual(pickLanguage({ de: 'ja', ru: '' }, ''), 'de');
});

test('Google handwriting, lang auto: asks German and Russian, gives the chosen reading', async () => {
  const asked = [];
  const fetch = async (url, o) => { const l = JSON.parse(o.body).requests[0].language; asked.push(l); return { ok: true, json: async () => ['SUCCESS', [['x', [l === 'ru' ? 'привет' : 'Mpubem']]]] }; };
  assert.deepStrictEqual(await recognizeGoogle([[0, 0, 5, 5]], { lang: 'auto', pre: '' }, fetch), { text: 'привет' });
  assert.deepStrictEqual(asked.sort(), ['de', 'ru']);
});

test('Google handwriting, language by itself: review cases', async () => {
  const { pickLanguage } = require('../../../src/main/ink-google');
  // Russian notes with a Latin symbol or abbreviation stay Russian
  assert.strictEqual(pickLanguage({ de: 'Hanpaxenue U', ru: 'напряжение U' }, ''), 'ru');
  assert.strictEqual(pickLanguage({ de: 'qpaun PDF', ru: 'файл PDF' }, ''), 'ru');
  // mixing inside a word: German
  assert.strictEqual(pickLanguage({ de: 'Strom', ru: 'Stрom' }, ''), 'de');
  // printed / uppercase look-alikes, umlauts, digits: the words before decide
  assert.strictEqual(pickLanguage({ de: 'T', ru: 'Т' }, 'Der Wert'), 'de');
  assert.strictEqual(pickLanguage({ de: 'TOM', ru: 'ТОМ' }, 'Der Wert'), 'de');
  assert.strictEqual(pickLanguage({ de: 'Höre', ru: 'Нёре' }, 'Ich'), 'de');
  assert.strictEqual(pickLanguage({ de: '3a', ru: 'За' }, 'Ток'), 'ru');
  assert.strictEqual(pickLanguage({ de: 'Mope.', ru: 'Море' }, 'Ток'), 'ru');
});

test('Google handwriting, lang auto: one recognizer failing, the other one reads', async () => {
  const fetch = (bad) => async (url, o) => { const l = JSON.parse(o.body).requests[0].language; if (l === bad) return { ok: false, status: 429 }; return { ok: true, json: async () => ['SUCCESS', [['x', [l === 'ru' ? 'привет' : 'Hallo']]]] }; };
  assert.deepStrictEqual(await recognizeGoogle([[0, 0, 5, 5]], { lang: 'auto' }, fetch('ru')), { text: 'Hallo' });
  assert.deepStrictEqual(await recognizeGoogle([[0, 0, 5, 5]], { lang: 'auto' }, fetch('de')), { text: 'привет' });
  await assert.rejects(recognizeGoogle([[0, 0, 5, 5]], { lang: 'auto' }, async () => ({ ok: false, status: 500 })), /500/);
});
