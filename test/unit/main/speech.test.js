'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('speech: checks the audio, the length and the language before anything runs', async () => {
  process.env.STUDYNOTES_SPEECH_FAKE = '1';
  const { Speech, MODELS, LANGUAGES } = require('../../../src/main/speech');
  const s = new Speech(path.join(os.tmpdir(), 'sn-speech-test'));
  assert.deepStrictEqual(Object.keys(MODELS), ['base', 'small', 'medium', 'large-v3-turbo', 'distil-small-en']);
  assert.ok(LANGUAGES.includes('german') && LANGUAGES.includes('russian'));
  await assert.rejects(() => s.transcribe(new Float32Array(0)), /No audio/);
  await assert.rejects(() => s.transcribe([1, 2, 3]), /No audio/);
  await assert.rejects(() => s.transcribe(new Float32Array(16000 * 60 * 60 * 2 + 16000)), /longer than 2 hours/);
  assert.strictEqual(await s.transcribe(new Float32Array(16000 * 3), { language: 'klingon' }), 'fake transcript: 3.0 s, german, base');
  assert.strictEqual(await s.transcribe(new Float32Array(16000 * 2), { model: 'large-v3-turbo', language: 'russian' }), 'fake transcript: 2.0 s, russian, large-v3-turbo');
  assert.strictEqual(await s.transcribe(new Float32Array(16000 * 2), { model: 'distil-small-en', language: 'russian' }), 'fake transcript: 2.0 s, english, distil-small-en');
  await assert.rejects(() => s.transcribe(new Float32Array(16000), { model: 'huge' }), /Unknown model/);
  await assert.rejects(() => s.status('huge'), /Unknown model/);
  await assert.rejects(() => s.remove('huge'), /Unknown model/);
  await assert.rejects(() => s.download('huge', () => {}), /Unknown model/);
  delete process.env.STUDYNOTES_SPEECH_FAKE;
});

test('speech: status checks both ONNX files and remove deletes model files from disk', async () => {
  delete process.env.STUDYNOTES_SPEECH_FAKE;
  const { Speech } = require('../../../src/main/speech');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-speech-fs-'));
  try {
    const s = new Speech(dir);
    assert.deepStrictEqual(await s.status('large-v3-turbo'), { downloaded: false, size: 0 });

    // Partial download (only decoder present) is not marked downloaded, but reports size
    const onnxDir = path.join(s.modelDir('large-v3-turbo'), 'onnx');
    fs.mkdirSync(onnxDir, { recursive: true });
    fs.writeFileSync(path.join(onnxDir, 'decoder_model_merged_quantized.onnx'), Buffer.alloc(128));
    assert.deepStrictEqual(await s.status('large-v3-turbo'), { downloaded: false, size: 128 });

    // Complete download (encoder + decoder)
    fs.writeFileSync(path.join(onnxDir, 'encoder_model_quantized.onnx'), Buffer.alloc(256));
    assert.deepStrictEqual(await s.status('large-v3-turbo'), { downloaded: true, size: 384 });

    // Removing deletes the directory and frees space
    await s.remove('large-v3-turbo');
    assert.deepStrictEqual(await s.status('large-v3-turbo'), { downloaded: false, size: 0 });
    assert.strictEqual(fs.existsSync(s.modelDir('large-v3-turbo')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// a stand-in for the transformers.js pipeline that counts the language detections
function fakeAsr(config) {
  const asked = [];
  const asr = async (samples, options) => { asked.push(options); return { text: 'hello' }; };
  asr.asked = asked;
  asr.detections = 0;
  asr.processor = async () => ({ input_features: 'features' });
  asr.model = {
    generation_config: config,
    generate: async ({ logits_processor }) => { asr.detections++; logits_processor?.[0]([], [{ data: new Float32Array(4) }]); },
  };
  return asr;
}

async function withAsr(model, asr) {
  delete process.env.STUDYNOTES_SPEECH_FAKE;
  const { Speech } = require('../../../src/main/speech');
  const s = new Speech(path.join(os.tmpdir(), 'sn-speech-test'));
  s.pipes.set(model, Promise.resolve(asr));
  return s;
}

const IDS = { decoder_start_token_id: 0, lang_to_id: { '<|en|>': 1, '<|de|>': 2, '<|ru|>': 3 } };

test('speech: a language listed twice is one language and needs no detection', async () => {
  const asr = fakeAsr(IDS);
  const s = await withAsr('base', asr);
  assert.deepStrictEqual(await s.transcribe(new Float32Array(16000), { languages: ['german', 'german'], detail: true }), { text: 'hello', language: 'german' });
  assert.strictEqual(asr.detections, 0);
});

test('speech: a model without language tokens or generation_config still transcribes, in the first allowed language', async () => {
  for (const cfg of [{ decoder_start_token_id: 0 }, { lang_to_id: IDS.lang_to_id }, undefined]) {
    const asr = fakeAsr(cfg);
    const s = await withAsr('base', asr);
    assert.deepStrictEqual(await s.transcribe(new Float32Array(16000), { languages: ['german', 'english'], detail: true }), { text: 'hello', language: 'german' });
    assert.strictEqual(asr.detections, 0);
  }
});

test('speech: the English-only model skips detection and is given no language or task', async () => {
  const asr = fakeAsr(IDS);
  const s = await withAsr('distil-small-en', asr);
  const got = await s.transcribe(new Float32Array(16000), { model: 'distil-small-en', languages: ['russian', 'german', 'english'], detail: true });
  assert.deepStrictEqual(got, { text: 'hello', language: 'english' });
  assert.strictEqual(asr.detections, 0);
  assert.deepStrictEqual(Object.keys(asr.asked[0]).filter((k) => k === 'language' || k === 'task'), []);
});

// The real transformers.js Whisper generate() loop (token order, begin
// suppression, stopping, length) around a made-up neural network. `fed` is
// what the decoder was given step by step: the same feeds mean the same numbers.
const { WhisperForConditionalGeneration, Tensor } = require('@huggingface/transformers');

const T = { eot: 1, space: 2, sot: 3, en: 4, de: 5, ru: 6, fr: 7, translate: 8, transcribe: 9, prev: 10, banned: 11, hallo: 12, welt: 13, nospeech: 14, notimestamps: 15, time: 16 };
const CONFIG = {
  decoder_start_token_id: T.sot, eos_token_id: T.eot, max_length: 448, is_multilingual: true, return_timestamps: false,
  lang_to_id: { '<|en|>': T.en, '<|de|>': T.de, '<|ru|>': T.ru, '<|fr|>': T.fr }, task_to_id: { transcribe: T.transcribe, translate: T.translate },
  no_timestamps_token_id: T.notimestamps, prev_sot_token_id: T.prev, begin_suppress_tokens: [T.space, T.eot], suppress_tokens: [T.banned, T.sot, T.translate, T.transcribe, T.prev],
};
const WORDS = { [T.hallo]: ' Hallo', [T.welt]: ' Welt', [T.space]: ' ', [T.banned]: ' BANNED', [T.time]: '<|0.00|>' };

// languages: logit per language token, as heard right after <|startoftranscript|>;
// noise: how strongly it says there that nobody is speaking
function whisper(languages = { de: 9 }, { endless = false, noise = 0 } = {}) {
  const asr = async (samples, options) => { asr.chunked.push(options); return { text: ' chunked text ' }; };
  Object.assign(asr, { chunked: [], encodes: 0, generates: 0, fed: [], longest: 0 });
  const model = Object.create(WhisperForConditionalGeneration.prototype);
  Object.assign(model, { config: { is_encoder_decoder: true, model_type: 'whisper' }, configs: { generation_config: CONFIG }, can_generate: true, main_input_name: 'input_features', forward_params: ['input_features', 'decoder_input_ids', 'decoder_attention_mask', 'past_key_values'] });
  let cache = [];
  model._prepare_encoder_decoder_kwargs_for_generation = async ({ model_inputs }) => { asr.encodes++; return { ...model_inputs, encoder_outputs: 'heard' }; };
  model.prepare_inputs_for_generation = (all, inputs) => ({ ...inputs, decoder_input_ids: ids(inputs.past_key_values ? [all[0].at(-1)] : all[0]) });
  model.forward = async (inputs) => {
    assert.strictEqual(inputs.encoder_outputs, 'heard');
    const fed = inputs.decoder_input_ids.tolist()[0].map(Number);
    cache = inputs.past_key_values ? [...cache, ...fed] : fed;
    assert.strictEqual(inputs.decoder_attention_mask.dims[1], cache.length, 'the mask covers what the decoder has seen');
    asr.fed.push(fed);
    asr.longest = Math.max(asr.longest, cache.length);
    const data = new Float32Array(20);
    const said = cache.slice(cache.indexOf(T.sot) + 1);
    if (!said.length) { for (const [code, v] of Object.entries(languages)) data[T[code]] = v; data[T.nospeech] = noise; }
    // first word: it would rather stop or say a space (suppressed at the beginning), or a banned token
    else if (said.length === 3) { data[T.eot] = 9; data[T.space] = 8; data[T.banned] = 7; data[T.hallo] = 6; }
    else if (endless) data[T.hallo] = 9;
    else if (said.length === 4) data[T.time] = 9;
    else if (said.length === 5) data[T.welt] = 9;
    else data[T.eot] = 9;
    return { logits: new Tensor('float32', data, [1, 1, 20]) };
  };
  model.generate = async function generate(args) {
    asr.generates++;
    return WhisperForConditionalGeneration.prototype.generate.call(this, args);
  };
  asr.model = model;
  asr.processor = async () => ({ input_features: new Tensor('float32', new Float32Array(1), [1, 1, 1]) });
  asr.tokenizer = {
    encode: (text) => [...text].map((c) => 100 + c.codePointAt(0)),
    decode: (tokens) => tokens.map((t) => WORDS[Number(t)] || (Number(t) >= 100 ? 'PROMPT' : '')).join(''),
  };
  return asr;
}

const ids = (tokens) => new Tensor('int64', BigInt64Array.from(tokens, BigInt), [1, tokens.length]);
const SECOND = 16000;
const LANGS = ['russian', 'german', 'english'];
const START = [T.sot, T.de, T.transcribe, T.notimestamps];

test('speech: detects and transcribes a phrase in one generate call with one encoder pass', async () => {
  const asr = whisper({ fr: 30, de: 9, ru: 6, en: 5 }); // French is likeliest, but not allowed
  const s = await withAsr('base', asr);
  const got = await s.transcribe(new Float32Array(SECOND * 5), { languages: LANGS, detail: true });
  assert.deepStrictEqual(got, { text: 'Hallo Welt', language: 'german' });
  assert.deepStrictEqual([asr.generates, asr.encodes, asr.chunked.length], [1, 1, 0]);
  assert.deepStrictEqual(asr.fed, [[T.sot], START, [T.hallo], [T.time], [T.welt]]);
});

test('speech: one pass feeds the decoder exactly what detection plus a call with that language feed it', async () => {
  for (const [code, language] of [['de', 'german'], ['ru', 'russian']]) {
    const asr = whisper({ [code]: 9 });
    const s = await withAsr('base', asr);
    assert.strictEqual((await s.transcribe(new Float32Array(SECOND), { languages: LANGS, detail: true })).language, language);
    const one = asr.fed.splice(0);
    const inputs = (await asr.processor()).input_features;
    await asr.model.generate({ inputs, decoder_input_ids: [T.sot], max_new_tokens: 1 }); // detection
    await asr.model.generate({ inputs, language: code, task: 'transcribe' }); // what the pipeline asks for
    assert.deepStrictEqual(one, asr.fed);
  }
});

test('speech: one pass has the same room for text as a call with a known language', async () => {
  const asr = whisper({ de: 9 }, { endless: true });
  const s = await withAsr('base', asr);
  await s.transcribe(new Float32Array(SECOND), { languages: LANGS });
  const one = asr.longest;
  asr.longest = 0;
  await asr.model.generate({ inputs: (await asr.processor()).input_features, language: 'de', task: 'transcribe' });
  assert.strictEqual(one, asr.longest);
  asr.longest = 0;
  await s.transcribe(new Float32Array(SECOND), { languages: LANGS, terms: ['Hysterese'] });
  assert.strictEqual(asr.longest, one, 'the prompt counts against the 448 positions');
});

test('speech: one pass leans towards the language of the phrase before, more for short phrases', async () => {
  const run = async (logits, seconds, previous) => {
    const s = await withAsr('base', whisper(logits));
    return (await s.transcribe(new Float32Array(SECOND * seconds), { languages: LANGS, previous, detail: true })).language;
  };
  assert.strictEqual(await run({ de: 9, en: 9.5 }, 5, 'german'), 'german');
  assert.strictEqual(await run({ de: 9, en: 9.5 }, 5), 'english');
  assert.strictEqual(await run({ de: 9, en: 11 }, 5, 'german'), 'english');
  assert.strictEqual(await run({ de: 9, en: 11 }, 2, 'german'), 'german');
});

test('speech: audio over 30 s keeps the chunked pipeline, with the language detected first', async () => {
  const asr = whisper({ ru: 9 });
  const s = await withAsr('base', asr);
  const got = await s.transcribe(new Float32Array(SECOND * 31), { languages: LANGS, terms: ['Hysterese'], detail: true });
  assert.deepStrictEqual(got, { text: 'chunked text', language: 'russian' });
  assert.deepStrictEqual(asr.chunked, [{ language: 'russian', task: 'transcribe', chunk_length_s: 30, stride_length_s: 5 }]);
  assert.deepStrictEqual(asr.fed, [[T.sot]], 'detection only, no prompt');
});

test('speech: exactly 30 s is still one pass', async () => {
  const asr = whisper();
  const s = await withAsr('base', asr);
  await s.transcribe(new Float32Array(SECOND * 30), { languages: LANGS });
  assert.deepStrictEqual([asr.encodes, asr.chunked.length], [1, 0]);
});

test('speech: notebook terms go in front as the previous text, after detection, and never come out', async () => {
  const asr = whisper();
  const s = await withAsr('base', asr);
  const got = await s.transcribe(new Float32Array(SECOND * 5), { languages: LANGS, terms: ['Hysterese', 'Gate-Spannung'] });
  const said = asr.tokenizer.encode(' Hysterese, Gate-Spannung.'); // a sentence: a bare list makes it drop capitals and periods
  assert.deepStrictEqual(asr.fed.slice(0, 2), [[T.sot], [T.prev, ...said, ...START]]);
  assert.strictEqual(got, 'Hallo Welt');
});

test('speech: terms are checked and kept short; without any there is no prompt', async () => {
  const asr = whisper();
  const s = await withAsr('base', asr);
  const audio = new Float32Array(SECOND);
  for (const terms of [undefined, [], 'Hysterese', [null, 7, '123', '<|de|>', '  ']]) {
    await s.transcribe(audio, { languages: LANGS, terms });
    assert.deepStrictEqual(asr.fed.splice(0)[1], START);
  }
  await s.transcribe(audio, { languages: LANGS, terms: ['Snubber', 'x'.repeat(500), ...Array.from({ length: 100 }, (_, i) => `term${'abcdefghij'[i % 10]}${'abcdefghij'[(i / 10) | 0]}`)] });
  const prompt = asr.fed[1].slice(1, -START.length);
  assert.ok(prompt.length > 7 && prompt.length <= 200, `${prompt.length} prompt tokens`);
  assert.ok(String.fromCodePoint(...prompt.map((t) => t - 100)).startsWith(' Snubber, term'));
});

test('speech: the prompt never takes more than 100 tokens, however the tokenizer splits it', async () => {
  const asr = whisper();
  asr.tokenizer.encode = () => Array.from({ length: 600 }, (_, i) => 100 + i);
  const s = await withAsr('base', asr);
  assert.strictEqual(await s.transcribe(new Float32Array(SECOND), { languages: LANGS, terms: ['Hysterese'] }), 'Hallo Welt');
  assert.deepStrictEqual(asr.fed[1], [T.prev, ...Array.from({ length: 99 }, (_, i) => 100 + i), 699, ...START], 'the closing period stays');
});

test('speech: no prompt where nobody seems to speak (Whisper would recite it or repeat itself)', async () => {
  const audio = new Float32Array(SECOND);
  for (const [noise, prompted] of [[0, true], [8, true], [10, false], [30, false]]) { // against German at 9
    const asr = whisper({ de: 9 }, { noise });
    const s = await withAsr('base', asr);
    assert.strictEqual(await s.transcribe(audio, { languages: LANGS, terms: ['Snubber'] }), 'Hallo Welt');
    assert.strictEqual(asr.fed[1][0], prompted ? T.prev : T.sot, `no-speech logit ${noise}`);
    assert.deepStrictEqual(asr.fed[1].slice(-4), START);
  }
});

test('speech: fixed language with notebook terms uses one pass, keeps the chosen language and applies the no-speech guard', async () => {
  // Even if English has higher logits, the hand-picked language stays Russian
  const asr = whisper({ en: 30, ru: 5 });
  const s = await withAsr('base', asr);
  const got = await s.transcribe(new Float32Array(SECOND * 5), { languages: ['russian'], terms: ['Hysterese', 'Gate-Spannung'], detail: true });
  const said = asr.tokenizer.encode(' Hysterese, Gate-Spannung.');
  const ruStart = [T.sot, T.ru, T.transcribe, T.notimestamps];
  assert.deepStrictEqual(got, { text: 'Hallo Welt', language: 'russian' });
  assert.deepStrictEqual([asr.generates, asr.encodes, asr.chunked.length], [1, 1, 0]);
  assert.deepStrictEqual(asr.fed.slice(0, 2), [[T.sot], [T.prev, ...said, ...ruStart]]);

  // Also works when passed via `language` without `languages`, and skips prompt on silence
  const noisy = whisper({ de: 9 }, { noise: 30 });
  const s2 = await withAsr('base', noisy);
  assert.deepStrictEqual(await s2.transcribe(new Float32Array(SECOND * 30), { language: 'german', terms: ['Snubber'], detail: true }), { text: 'Hallo Welt', language: 'german' });
  assert.strictEqual(noisy.fed[1][0], T.sot, 'no prompt on silence');
  assert.deepStrictEqual(noisy.fed[1].slice(-4), START);
});

test('speech: fixed language without usable terms, over 30 s, or on an English-only model stays on the regular pipeline', async () => {
  for (const [model, audio, opts] of [
    ['base', new Float32Array(SECOND * 5), { languages: ['german'], terms: [] }],
    ['base', new Float32Array(SECOND * 5), { languages: ['german'], terms: ['123', '<|de|>'] }],
    ['base', new Float32Array(SECOND * 31), { languages: ['german'], terms: ['Hysterese'] }],
    ['distil-small-en', new Float32Array(SECOND * 5), { languages: ['english'], terms: ['Hysterese'] }],
  ]) {
    const asr = whisper({ de: 9 });
    const s = await withAsr(model, asr);
    const got = await s.transcribe(audio, { model, ...opts, detail: true });
    assert.strictEqual(got.text, 'chunked text');
    assert.deepStrictEqual([asr.encodes, asr.chunked.length], [0, 1]);
  }
});

test('speech: a live pass that cannot be stopped token by token is not run (it would delay the final pass)', async () => {
  for (const [model, audio] of [['distil-small-en', new Float32Array(SECOND * 5)], ['base', new Float32Array(SECOND * 31)]]) {
    const asr = whisper({ de: 9 });
    const s = await withAsr(model, asr);
    await assert.rejects(s.transcribe(audio, { model, languages: ['german'], live: true, aborted: () => false }), /Stale live pass/);
    assert.deepStrictEqual([asr.encodes, asr.chunked.length], [0, 0]);
  }
});
