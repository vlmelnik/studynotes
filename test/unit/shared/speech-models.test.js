'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {
  DEFAULT_MODEL,
  MODELS,
  LANGUAGES,
  dtypeSuffix,
  requiredOnnxFiles,
  resolveLanguage,
  transcribeOptions,
  formatModelSize,
  formatApproxSize,
  speechInfoPayload,
} = require('../../../src/shared/speech-models');
const ru = require('../../../src/shared/i18n-ru');

test('speech-models: catalog keeps base/small and default base, adds stronger multilingual and English-only models', () => {
  assert.strictEqual(DEFAULT_MODEL, 'base');
  assert.deepStrictEqual(Object.keys(MODELS), ['base', 'small', 'medium', 'large-v3-turbo', 'distil-small-en']);
  for (const key of ['base', 'small', 'medium', 'large-v3-turbo']) {
    assert.strictEqual(MODELS[key].multilingual, true, `${key} should be multilingual`);
    assert.ok(MODELS[key].id.startsWith('onnx-community/'), `${key} repo`);
    assert.ok(MODELS[key].sizeMB > 0, `${key} sizeMB`);
  }
  assert.strictEqual(MODELS['distil-small-en'].multilingual, false);
  assert.match(MODELS['distil-small-en'].label, /English only/i);
  assert.ok(LANGUAGES.includes('russian') && LANGUAGES.includes('german') && LANGUAGES.includes('english'));
});

test('speech-models: dtype suffixes and required ONNX files', () => {
  assert.strictEqual(dtypeSuffix('q8'), '_quantized');
  assert.strictEqual(dtypeSuffix('q4'), '_q4');
  assert.strictEqual(dtypeSuffix('fp32'), '');
  assert.strictEqual(dtypeSuffix('unknown'), '_quantized');
  for (const key of Object.keys(MODELS)) {
    assert.deepStrictEqual(requiredOnnxFiles(key), ['encoder_model_quantized.onnx', 'decoder_model_merged_quantized.onnx']);
  }
  assert.throws(() => requiredOnnxFiles('nonexistent'), /Unknown model/);
});

test('speech-models: transcribeOptions handles multilingual vs English-only models', () => {
  assert.deepStrictEqual(transcribeOptions('large-v3-turbo', 'russian'), {
    language: 'russian',
    task: 'transcribe',
    chunk_length_s: 30,
    stride_length_s: 5,
  });
  assert.deepStrictEqual(transcribeOptions('medium', 'klingon'), {
    language: 'german',
    task: 'transcribe',
    chunk_length_s: 30,
    stride_length_s: 5,
  });
  // English-only models must not receive language or task (transformers.js rejects them)
  const enOpts = transcribeOptions('distil-small-en', 'russian');
  assert.deepStrictEqual(enOpts, { chunk_length_s: 30, stride_length_s: 5 });
  assert.strictEqual('language' in enOpts, false);
  assert.strictEqual('task' in enOpts, false);
  assert.strictEqual(resolveLanguage('distil-small-en', 'russian'), 'english');
  assert.strictEqual(resolveLanguage('large-v3-turbo', 'german'), 'german');
  assert.throws(() => transcribeOptions('nope', 'english'), /Unknown model/);
});

test('speech-models: size formatting and info payload', () => {
  assert.strictEqual(formatModelSize(0), '0 MB');
  assert.strictEqual(formatModelSize(1), '1 MB');
  assert.strictEqual(formatModelSize(80e6), '80 MB');
  assert.strictEqual(formatModelSize(989929511), '990 MB');
  assert.strictEqual(formatModelSize(1087527940), '1.1 GB');
  assert.strictEqual(formatApproxSize(80), '80 MB');
  assert.strictEqual(formatApproxSize(990), '990 MB');
  assert.strictEqual(formatApproxSize(1100), '1.1 GB');

  const info = speechInfoPayload();
  assert.deepStrictEqual(Object.keys(info.models), Object.keys(MODELS));
  assert.strictEqual(info.details['large-v3-turbo'].multilingual, true);
  assert.strictEqual(info.details['distil-small-en'].multilingual, false);
  assert.strictEqual(info.details.medium.sizeMB, 990);
  assert.deepStrictEqual(info.languages, LANGUAGES);
});

test('speech-models: every model label and size string has a Russian translation', () => {
  const tr = (s) => {
    if (ru.words[s]) return ru.words[s];
    for (const [re, rep] of ru.patterns) if (re.test(s)) return s.replace(re, rep);
    return s;
  };
  for (const m of Object.values(MODELS)) {
    assert.ok(ru.words[m.label], `missing Russian translation for label: ${m.label}`);
  }
  assert.strictEqual(tr('1.1 GB in the StudyNotes data folder.'), '1.1 ГБ в папке данных StudyNotes.');
  assert.strictEqual(tr('About 1.1 GB download from Hugging Face; after that everything stays on this computer.'), 'Загрузка около 1.1 ГБ с Hugging Face; дальше всё остаётся на этом компьютере.');
  assert.strictEqual(tr('About 990 MB download (once); then dictation works offline.'), 'Загрузка около 990 МБ (один раз); дальше диктовка работает офлайн.');
  assert.strictEqual(tr('This model only supports English.'), 'Эта модель поддерживает только английский язык.');
  assert.strictEqual(tr('Other downloaded models'), 'Другие скачанные модели');
});
