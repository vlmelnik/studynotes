'use strict';
// Speech to text on this computer (Whisper through transformers.js and
// onnxruntime-node, which StudyNotes already ships for recognition). The
// model is downloaded once from Hugging Face into userData/models/speech and
// then works offline. Audio comes in as 16 kHz mono samples (the renderer
// decodes the file). STUDYNOTES_SPEECH_FAKE=1 answers without a model (tests).

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { DEFAULT_MODEL, MODELS, LANGUAGES, WHISPER_CODES, requiredOnnxFiles, resolveLanguage, transcribeOptions, pickLanguage, termPrompt } = require('../shared/speech-models');

const MAX_SECONDS = 2 * 60 * 60;
const WINDOW = 30 * 16000; // what Whisper hears at once
const MAX_PROMPT_TOKENS = 100; // of the 448 the decoder has for prompt and text
const NO_SPEECH = 0.6; // above this probability of silence or noise, no prompt

class Speech {
  constructor(dir) {
    this.dir = dir;
    this.pipes = new Map(); // model key -> Promise<pipeline>
    this.fake = process.env.STUDYNOTES_SPEECH_FAKE === '1';
    this.fakeRemoved = new Set();
  }

  modelDir(key) { return path.join(this.dir, ...MODELS[key].id.split('/')); }

  async status(key) {
    if (!MODELS[key]) throw new Error('Unknown model');
    if (this.fake) return this.fakeRemoved.has(key) ? { downloaded: false, size: 0 } : { downloaded: true, size: 1 };
    let size = 0;
    const walk = async (d) => { for (const e of await fsp.readdir(d, { withFileTypes: true }).catch(() => [])) { const p = path.join(d, e.name); if (e.isDirectory()) await walk(p); else size += (await fsp.stat(p)).size; } };
    await walk(this.modelDir(key));
    const onnxDir = path.join(this.modelDir(key), 'onnx');
    const downloaded = requiredOnnxFiles(key).every((f) => fs.existsSync(path.join(onnxDir, f)));
    return { downloaded, size };
  }

  // the pipeline for a model, downloading it first if needed; progress(0..1, file)
  load(key, progress = () => {}) {
    if (!MODELS[key]) return Promise.reject(new Error('Unknown model'));
    if (!this.pipes.has(key)) {
      const p = (async () => {
        const { pipeline, env } = require('@huggingface/transformers');
        env.cacheDir = this.dir;
        env.allowLocalModels = false;
        const files = new Map();
        return pipeline('automatic-speech-recognition', MODELS[key].id, {
          dtype: MODELS[key].dtype || 'q8',
          progress_callback: (ev) => {
            if (ev.status === 'progress' && ev.total) {
              files.set(ev.file, [ev.loaded, ev.total]);
              let a = 0, b = 0;
              for (const [l, t] of files.values()) { a += l; b += t; }
              progress(b ? a / b : 0, ev.file);
            }
          },
        });
      })();
      p.catch(() => this.pipes.delete(key));
      this.pipes.set(key, p);
    }
    return this.pipes.get(key);
  }

  async download(key, progress) {
    if (!MODELS[key]) throw new Error('Unknown model');
    if (this.fake) { this.fakeRemoved.delete(key); progress(1, 'fake'); return this.status(key); }
    await this.load(key, progress);
    return this.status(key);
  }

  async remove(key) {
    if (!MODELS[key]) throw new Error('Unknown model');
    if (this.fake) { this.fakeRemoved.add(key); return; }
    const p = this.pipes.get(key);
    this.pipes.delete(key);
    if (p) { try { await (await p).dispose(); } catch { /* not loaded */ } }
    await fsp.rm(this.modelDir(key), { recursive: true, force: true });
  }

  /**
   * samples: Float32Array (16 kHz mono) → text, or { text, language } with `detail`.
   * languages: what the recording may be in (more than one: detected, with a
   * lean towards `previous`); without it `language` is used.
   * terms: words from the notebook, a spelling hint for phrases up to 30 s.
   * live: a pass over a phrase still being spoken; aborted() stops it.
   */
  async transcribe(samples, { model = DEFAULT_MODEL, language = 'german', languages, previous, terms, detail, live, aborted } = {}, progress = () => {}) {
    if (!(samples instanceof Float32Array) || !samples.length) throw new Error('No audio.');
    if (samples.length / 16000 > MAX_SECONDS) throw new Error('The recording is longer than 2 hours.');
    if (!MODELS[model]) throw new Error('Unknown model');
    const allowed = MODELS[model].multilingual && Array.isArray(languages) ? [...new Set(languages.filter((l) => LANGUAGES.includes(l)))] : [];
    let lang = resolveLanguage(model, allowed[0] || language);
    const asr = this.fake ? null : await this.load(model, progress);
    if (aborted?.()) throw new Error('Stale live pass');
    const seconds = samples.length / 16000;
    let text;
    const onePassLangs = allowed.length > 1 ? allowed : (MODELS[model].multilingual && (live || termPrompt(terms)) ? [lang] : null);
    if (onePassLangs && !this.fake && samples.length <= WINDOW && canSteer(asr.model?.generation_config)) {
      ({ text, language: lang } = await onePass(asr, samples, onePassLangs, previous, terms, aborted));
    } else {
      // the regular pipeline cannot be stopped midway, so a live pass would hold up the final one
      if (live && !this.fake) throw new Error('Stale live pass');
      if (allowed.length > 1) lang = pickLanguage(this.fake ? {} : await languageScores(asr, samples), allowed, previous, seconds);
      if (this.fake) text = `fake transcript: ${seconds.toFixed(1)} s, ${lang}, ${model}`;
      else text = String((await asr(samples, transcribeOptions(model, lang)))?.text || '').trim();
    }
    return detail ? { text, language: lang } : text;
  }
}

// transformers.js has no language detection: the logits of the language tokens
// right after <|startoftranscript|> say what is spoken
const scoresOf = (logits, ids) => Object.fromEntries(Object.entries(WHISPER_CODES).map(([l, code]) => [l, logits?.[ids[`<|${code}|>`]]]));

const probability = (logits, id) => 1 / logits.reduce((sum, v) => sum + Math.exp(v - logits[id]), 0);

const canSteer = (c) => !!(c?.lang_to_id && c.task_to_id && c.decoder_start_token_id != null && c.no_timestamps_token_id != null);

// Detection and transcription of up to 30 s in one generate() call, so the
// encoder runs once. generate() hands each decoder step to forward() with the
// encoder's output; the first step does what two calls would do with it:
// <|startoftranscript|> alone for the language, then in one go the start the
// library writes for that language (the same feeds give the same numbers, the
// q8 decoder is not exact enough to feed it token by token). The terms go in
// front as Whisper's "previous text" (the library's prompt_ids option is not
// implemented) – except where Whisper hears no speech: there it would recite
// them or repeat itself. generate() itself only sees <|startoftranscript|> and
// the text, so the prompt cannot come out with it.
async function onePass(asr, samples, allowed, previous, terms, aborted) {
  const { Tensor } = require('@huggingface/transformers');
  const config = asr.model.generation_config;
  const start = config.decoder_start_token_id;
  const said = config.prev_sot_token_id != null ? termPrompt(terms) : '';
  // a sentence: after a bare list Whisper drops capitals and periods
  let ids = said ? asr.tokenizer.encode(` ${said}.`, { add_special_tokens: false }) : [];
  if (ids.length > MAX_PROMPT_TOKENS) ids = [...ids.slice(0, MAX_PROMPT_TOKENS - 1), ids.at(-1)];
  const prompt = ids.length ? [config.prev_sot_token_id, ...ids] : [];
  const row = (tokens) => new Tensor('int64', BigInt64Array.from(tokens, BigInt), [1, tokens.length]);
  let language;
  const model = Object.create(asr.model); // for this call only; the loaded model stays as it is
  model.forward = async (inputs) => {
    if (aborted?.()) throw new Error('Stale live pass'); // called once per token
    if (language) return asr.model.forward(inputs);
    const alone = await asr.model.forward(inputs);
    const logits = alone.logits.slice(null, -1, null).to('float32')[0].data;
    language = pickLanguage(scoresOf(logits, config.lang_to_id), allowed, previous, samples.length / 16000);
    // <|nospeech|> stands right before <|notimestamps|>
    const speech = probability(logits, config.no_timestamps_token_id - 1) <= NO_SPEECH;
    const begin = [...(speech ? prompt : []), start, config.lang_to_id[`<|${WHISPER_CODES[language]}|>`], config.task_to_id.transcribe, config.no_timestamps_token_id];
    inputs.decoder_attention_mask = row(begin.map(() => 1)); // generate() lengthens it by one per token
    return asr.model.forward({ ...inputs, decoder_input_ids: row(begin) });
  };
  const { input_features } = await asr.processor(samples);
  // max_length counts what generate() sees: leave room for the rest of the start
  const sequences = await model.generate({ inputs: input_features, decoder_input_ids: [start], max_length: config.max_length - 3 - prompt.length });
  // only what was generated, without timestamps (like the pipeline's decoder)
  const tokens = sequences.tolist()[0].slice(1).map(Number).filter((t) => t <= config.no_timestamps_token_id);
  return { text: tokens.length ? asr.tokenizer.decode(tokens, { skip_special_tokens: true }).trim() : '', language };
}

// the language alone, for audio longer than one window (this costs one encoder
// pass more than the transcription itself)
async function languageScores(asr, samples) {
  const { decoder_start_token_id: start, lang_to_id: ids } = asr.model?.generation_config || {};
  if (start == null || !ids) return {};
  const { input_features } = await asr.processor(samples.subarray(0, 30 * 16000));
  let logits = null;
  await asr.model.generate({
    inputs: input_features, decoder_input_ids: [start], max_new_tokens: 1,
    logits_processor: [(_, out) => { logits = out[0].data.slice(); return out; }],
  });
  return scoresOf(logits, ids);
}

module.exports = { Speech, MODELS, LANGUAGES, DEFAULT_MODEL };
