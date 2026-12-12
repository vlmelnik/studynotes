'use strict';
// A stand-in for transcribe-cpp in tests (STUDYNOTES_SPEECH_FAKE=1): models
// load instantly, a transcription says how much audio it got, a streaming model
// shows "zzlive" words while audio comes in, and the speech filter takes loud
// frames for speech. STUDYNOTES_SPEECH_FAKE_GPU=1 adds a graphics card,
// STUDYNOTES_SPEECH_FAKE_GPU_FAIL=1 makes it fail at the first transcription.
// More test switches: STUDYNOTES_SPEECH_FAKE_LOAD_MS (slow model load),
// STUDYNOTES_SPEECH_FAKE_RUN_MS (slow decode per second of audio),
// STUDYNOTES_SPEECH_FAKE_REPEAT=<samples> (a repetition loop above that size);
// unit tests set the same through `hooks`.

const path = require('path');
const catalog = require('./speech-catalog.json');

const gpu = () => process.env.STUDYNOTES_SPEECH_FAKE_GPU === '1';
const CPU = { name: 'CPU', description: 'Fake CPU', kind: 'cpu', deviceType: 'cpu', deviceId: null };
const GPU = { name: 'Vulkan0', description: 'Fake GPU', kind: 'vulkan', deviceType: 'gpu', deviceId: '0' };

const seconds = (n) => (n / 16000).toFixed(1);
const num = (v) => (v === undefined || v === '' ? null : Number(v));
const hooks = {};
const hook = (name, env) => (name in hooks ? hooks[name] : num(process.env[env]));
const delay = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : null);

// the library's error classes (transcribe-cpp dist/errors.js)
class TranscribeError extends Error {
  constructor(message, status) { super(message); this.name = new.target.name; this.status = status; }
}
class Busy extends TranscribeError {}
class InputTooLong extends TranscribeError {}
class InputTooShort extends TranscribeError {}
class OutputTruncated extends TranscribeError {}
class OutputRepetition extends OutputTruncated {}

class FakeVad {
  constructor() { this.frames = 0; this.rest = new Float32Array(0); }
  score(pcm) {
    let s = 0;
    for (const v of pcm) s += v * v;
    return Math.sqrt(s / pcm.length) > 0.01 ? 0.9 : 0.02;
  }
  async streamFeed(pcm) {
    const all = new Float32Array(this.rest.length + pcm.length);
    all.set(this.rest); all.set(pcm, this.rest.length);
    const firstFrame = this.frames, probs = [];
    let at = 0;
    for (; at + 512 <= all.length; at += 512) probs.push(this.score(all.subarray(at, at + 512)));
    this.rest = all.slice(at);
    this.frames += probs.length;
    return { firstFrame, probs, segments: [] };
  }
  async streamFlush() {
    const firstFrame = this.frames;
    const probs = this.rest.length ? [this.score(this.rest)] : [];
    this.frames = 0; this.rest = new Float32Array(0);
    return { firstFrame, probs, segments: [] };
  }
  async streamReset() { this.frames = 0; this.rest = new Float32Array(0); }
  dispose() {}
}

class FakeModel {
  constructor(file, opts) {
    const entry = catalog.models.find((m) => m.filename === path.basename(file)) || { languages: ['en'], supportsStreaming: false };
    this.vadInfo = { sampleRate: 16000, frameSamples: 512 };
    this.isVad = /silero/i.test(file);
    this.streaming = !!entry.supportsStreaming;
    this.capabilities = { languages: entry.languages, supportsStreaming: this.streaming, maxAudioMs: 0, supportsTranslate: !!entry.supportsTranslation };
    this.backend = opts?.device ? opts.device.name : opts?.backend === 'cpu' || !gpu() ? 'CPU' : 'Vulkan0';
    this.failing = this.backend !== 'CPU' && process.env.STUDYNOTES_SPEECH_FAKE_GPU_FAIL === '1';
  }
  static async load(file, opts) {
    const ms = hook('loadMs', 'STUDYNOTES_SPEECH_FAKE_LOAD_MS');
    if (ms && !/silero/i.test(file)) await delay(ms);
    return new FakeModel(file, opts);
  }
  supports(feature) { return feature === 'long_form' ? !this.streaming : false; }
  createVadSession() { return new FakeVad(); }
  createSession() {
    const model = this;
    return {
      async run(pcm, opts) {
        if (model.busy) throw new Busy('Busy');
        if (model.failing) throw new Error('Fake GPU failure');
        if (hooks.failRun?.(pcm, model)) throw new Error('Fake decode failure');
        const ms = hook('runMs', 'STUDYNOTES_SPEECH_FAKE_RUN_MS');
        if (ms) await delay(ms * pcm.length / 16000);
        const above = hook('repeatAbove', 'STUDYNOTES_SPEECH_FAKE_REPEAT');
        if (above != null && pcm.length > above) {
          throw Object.assign(new OutputRepetition('run stopped: output began repeating'), { partialResult: { text: 'partial words', truncated: true } });
        }
        return { text: `fake transcript ${seconds(pcm.length)} s${opts?.language ? ` ${opts.language}` : ''} ${model.backend}.` };
      },
      async stream() {
        if (model.busy) throw new Busy('Busy');
        model.busy = true;
        let heard = 0, feeds = 0, done = false;
        return {
          async feed(pcm) {
            if (model.failing) throw new Error('Fake GPU failure');
            heard += pcm.length; feeds++;
            return { committedChanged: true, tentativeChanged: true };
          },
          async finalize() {
            if (hooks.failFinalize?.()) throw new Error('Fake decode failure');
            done = true; return {};
          },
          get text() {
            return done ? { full: `fake streamed ${seconds(heard)} s ${model.backend}.`, committed: '', tentative: '' }
              : { full: '', committed: `zzlive ${feeds}`, tentative: 'zzmore' };
          },
          reset() { model.busy = false; },
        };
      },
      dispose() {},
    };
  }
  dispose() {}
}

module.exports = {
  hooks,
  TranscribeError, Busy, InputTooLong, InputTooShort, OutputTruncated, OutputRepetition,
  TranscribeModel: FakeModel,
  getAvailableBackends: () => (gpu() ? [GPU, CPU] : [CPU]),
  artifactDir: () => __dirname,
};
