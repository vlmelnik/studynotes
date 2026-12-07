'use strict';
// Speech to text on this computer (Whisper through transformers.js and
// onnxruntime-node, which StudyNotes already ships for recognition). The
// model is downloaded once from Hugging Face into userData/models/speech and
// then works offline. Audio comes in as 16 kHz mono samples (the renderer
// decodes the file). STUDYNOTES_SPEECH_FAKE=1 answers without a model (tests).

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { DEFAULT_MODEL, MODELS, LANGUAGES, WHISPER_CODES, requiredOnnxFiles, resolveLanguage, transcribeOptions, pickLanguage } = require('../shared/speech-models');

const MAX_SECONDS = 2 * 60 * 60;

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
   */
  async transcribe(samples, { model = DEFAULT_MODEL, language = 'german', languages, previous, detail } = {}, progress = () => {}) {
    if (!(samples instanceof Float32Array) || !samples.length) throw new Error('No audio.');
    if (samples.length / 16000 > MAX_SECONDS) throw new Error('The recording is longer than 2 hours.');
    if (!MODELS[model]) throw new Error('Unknown model');
    const allowed = MODELS[model].multilingual && Array.isArray(languages) ? [...new Set(languages.filter((l) => LANGUAGES.includes(l)))] : [];
    let lang = resolveLanguage(model, allowed[0] || language);
    const asr = this.fake ? null : await this.load(model, progress);
    if (allowed.length > 1) lang = pickLanguage(this.fake ? {} : await languageScores(asr, samples), allowed, previous, samples.length / 16000);
    let text;
    if (this.fake) text = `fake transcript: ${(samples.length / 16000).toFixed(1)} s, ${lang}, ${model}`;
    else text = String((await asr(samples, transcribeOptions(model, lang)))?.text || '').trim();
    return detail ? { text, language: lang } : text;
  }
}

// transformers.js has no language detection: run the decoder one step after
// <|startoftranscript|> and read the logits of the language tokens
// (this costs one encoder pass more than the transcription itself)
async function languageScores(asr, samples) {
  const { decoder_start_token_id: start, lang_to_id: ids } = asr.model?.generation_config || {};
  if (start == null || !ids) return {};
  const { input_features } = await asr.processor(samples.subarray(0, 30 * 16000));
  let logits = null;
  await asr.model.generate({
    inputs: input_features, decoder_input_ids: [start], max_new_tokens: 1,
    logits_processor: [(_, out) => { logits = out[0].data.slice(); return out; }],
  });
  return Object.fromEntries(Object.entries(WHISPER_CODES).map(([l, code]) => [l, logits?.[ids[`<|${code}|>`]]]));
}

module.exports = { Speech, MODELS, LANGUAGES, DEFAULT_MODEL };
