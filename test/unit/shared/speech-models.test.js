'use strict';
const test = require('node:test');
const assert = require('node:assert');
const catalog = require('../../../src/main/speech-catalog.json');
const sm = require('../../../src/shared/speech-models');

const models = (installed = []) => catalog.models.map((m) => ({ ...m, state: installed.includes(m.id) ? 'installed' : 'downloadable', active: false }));
const ULTRA = 'handy-computer/parakeet-ultra-gguf';

test('the catalog is the pinned one T3 Code ships (engine 0.4.1), every file with a revision and sha256', () => {
  assert.equal(catalog.engineVersion, '0.4.1');
  assert.ok(catalog.models.length > 40);
  for (const m of catalog.models) {
    assert.match(m.revision, /^[0-9a-f]{40}$/, m.id);
    assert.match(m.sha256, /^[0-9a-f]{64}$/, m.id);
    assert.ok(m.size > 0 && m.filename.endsWith('.gguf') && m.license, m.id);
  }
});

test('Russian, German and English: Parakeet Ultra is recommended on CPU and GPU', () => {
  for (const tier of ['cpu', 'accelerated']) {
    const roles = sm.recommendSpeechModels(models(), ['ru', 'de', 'en'], tier);
    assert.equal(roles.get(ULTRA), 'recommended', tier);
    assert.equal([...roles.values()].filter((r) => r === 'recommended').length, 1);
  }
  assert.equal(sm.recommendSpeechModels(models(), [], 'cpu').size, 0);
  assert.equal(sm.recommendSpeechModels(models(), ['ru'], undefined).size, 0);
});

test('default model: the recommendation, or a model already on this computer', () => {
  assert.equal(sm.defaultSpeechModel(models(), ['ru', 'de', 'en'], 'accelerated').id, ULTRA);
  // a model that is there wins over downloading the recommendation
  const v3 = 'handy-computer/parakeet-tdt-0.6b-v3-gguf';
  assert.equal(sm.defaultSpeechModel(models([v3]), ['ru', 'de', 'en'], 'cpu').id, v3);
  // among several there, the best for the languages
  assert.equal(sm.defaultSpeechModel(models([v3, ULTRA, 'handy-computer/whisper-tiny-gguf']), ['ru', 'de', 'en'], 'cpu').id, ULTRA);
  // one that covers only some of the languages still beats nothing
  const giga = 'handy-computer/gigaam-v3-e2e-ctc-gguf';
  assert.equal(sm.defaultSpeechModel(models([giga]), ['ru', 'de', 'en'], 'cpu').id, giga);
});

test('model list: search, language filter, downloaded only, sorts', () => {
  const list = models([ULTRA]);
  list.find((m) => m.id === ULTRA).active = true;
  const rec = sm.filterSpeechModels(list, { languages: ['ru', 'de', 'en'], tier: 'cpu' });
  assert.equal(rec[0].id, ULTRA, 'selected first');
  assert.ok(rec.every((m) => ['ru', 'de', 'en'].every((l) => m.languages.includes(l))));
  assert.deepEqual(sm.filterSpeechModels(list, { downloadedOnly: true }).map((m) => m.id), [ULTRA]);
  const found = sm.filterSpeechModels(list, { search: 'WHISPER LARGE' });
  assert.ok(found.length >= 3 && found.every((m) => /whisper large/i.test(m.name)), found.map((m) => m.name).join());
  const small = sm.filterSpeechModels(list, { sort: 'size' });
  for (let i = 1; i < small.length; i++) assert.ok(small[i - 1].size <= small[i].size);
  const fast = sm.filterSpeechModels(list, { sort: 'speed', tier: 'cpu', languages: ['de'] });
  for (let i = 1; i < fast.length; i++) assert.ok((fast[i - 1].benchmark.secondsPer30s.cpu ?? Infinity) <= (fast[i].benchmark.secondsPer30s.cpu ?? Infinity));
  const acc = sm.filterSpeechModels(list, { sort: 'accuracy', accuracyLanguage: 'ru', languages: ['ru'] });
  const err = (m) => m.benchmark.accuracy.ru?.errorPercent ?? Infinity;
  for (let i = 1; i < acc.length; i++) assert.ok(err(acc[i - 1]) <= err(acc[i]));
});

test('settings of older versions: Whisper model dropped, language back to Auto, live text kept as streaming', () => {
  const sp = sm.speechSettings({ speech: { enabled: true, model: 'large-v3-turbo', fixedLanguage: 'russian', language: 'russian', live: false, aiFix: true, languages: ['russian', 'german'] } });
  assert.deepEqual(sp, { enabled: true, modelId: null, language: 'auto', languages: ['ru', 'de'], device: 'auto', unload: 'min_15', streaming: false, filterSilence: true, removeFillers: true, version: 2 });
  // new settings are kept as they are
  const now = sm.speechSettings({ speech: { ...sp, modelId: 'x/y', language: 'de', device: 'cpu', unload: 'never', streaming: true, filterSilence: false, removeFillers: false } });
  assert.deepEqual(now, { ...sp, modelId: 'x/y', language: 'de', device: 'cpu', unload: 'never', streaming: true, filterSilence: false, removeFillers: false });
  assert.deepEqual(sm.speechSettings({}).languages, ['ru', 'de', 'en']);
  assert.equal(sm.speechSettings({ speech: { version: 2, device: 'tpu', unload: 'soon' } }).device, 'auto');
});

test('language: the model\'s own spelling, Auto where it can detect', () => {
  const ultra = catalog.models.find((m) => m.id === ULTRA);
  assert.equal(sm.effectiveSpeechLanguage(ultra, 'de'), 'de');
  assert.equal(sm.effectiveSpeechLanguage({ languages: ['en'], supportsLanguageDetection: false }, 'ru'), 'en');
  assert.equal(sm.effectiveSpeechLanguage({ languages: ['de', 'en'], supportsLanguageDetection: true }, 'auto'), 'auto');
  assert.equal(sm.effectiveSpeechLanguage({ languages: ['de', 'en'], supportsLanguageDetection: false }, 'auto'), 'en');
  assert.equal(sm.nativeSpeechLanguage(['en-US', 'de-DE'], 'de'), 'de-DE');
  assert.equal(sm.nativeSpeechLanguage(['en', 'de'], 'de'), 'de');
  assert.equal(sm.nativeSpeechLanguage(['en'], 'auto'), undefined);
});

test('filler words go, words that contain them stay', () => {
  assert.equal(sm.removeFillerWords('Uh, so äh the hmm humble umbrella', 'de'), 'so the humble umbrella');
  assert.equal(sm.removeFillerWords('um I think, uh, yes', 'en'), 'I think, yes');
  assert.equal(sm.removeFillerWords('хм, ну да', 'ru'), 'ну да');
  assert.equal(sm.removeFillerWords('line one\n  uh line two', undefined), 'line one\nline two');
});

test('helpers', () => {
  assert.equal(sm.formatModelSize(740e6), '740 MB');
  assert.equal(sm.formatModelSize(2.4e9), '2.4 GB');
  assert.equal(sm.downloadPercent(100, 100), 99);
  assert.equal(sm.previewText({ committed: 'Hello ', tentative: ' world' }), 'Hello world');
  assert.equal(sm.previewText(null), '');
  assert.equal(sm.joinSpoken('a', 'b'), ' b');
  assert.equal(sm.languageName('de'), 'German');
});
