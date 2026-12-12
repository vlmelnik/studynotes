'use strict';
// Speech to text on this computer with transcribe.cpp (GGUF models on the
// graphics card through Vulkan, or on the processor). Runs in its own
// utilityProcess (src/main/speech-proc.js starts it), so a long decode never
// blocks the app and a hung one can be killed. One dictation (begin, feed
// audio, finish) and, also meanwhile, transcriptions of audio-file pieces.
// Silence is filtered with Silero VAD and long audio is cut at its pauses
// (speech-audio.js). The worker logic is ported from T3 Code
// (apps/server/src/speech/native.ts and SpeechService.ts, MIT, Copyright (c)
// 2026 T3 Tools Inc.). STUDYNOTES_SPEECH_FAKE=1 uses speech-fake.js (tests).

const os = require('os');
const path = require('path');
const { createSpeechAudio } = require('./speech-audio');
const { nativeSpeechLanguage, removeFillerWords } = require('../shared/speech-models');

const FRAME = 512; // Silero: 32 ms at 16 kHz

/** transcribe-cpp, its native library taken from outside the app archive. */
async function loadSpeechModule() {
  if (process.env.STUDYNOTES_SPEECH_FAKE === '1') return require('./speech-fake');
  let speech;
  try {
    speech = await import('transcribe-cpp');
  } catch {
    // the package only exports for import(): load its file directly
    speech = require(path.join(__dirname, '..', '..', 'node_modules', 'transcribe-cpp', 'dist', 'index.js'));
  }
  if (process.versions.electron && !process.env.TRANSCRIBE_LIBRARY) {
    // koffi opens native libraries outside Electron's archive-aware file system
    const dir = speech.artifactDir();
    const unpacked = dir.replace(/\.asar([\\/])/g, '.asar.unpacked$1');
    if (unpacked !== dir) process.env.TRANSCRIBE_LIBRARY = path.join(unpacked, process.platform === 'win32' ? 'transcribe.dll' : process.platform === 'darwin' ? 'libtranscribe.dylib' : 'libtranscribe.so');
  }
  return speech;
}

const isGpu = (d) => d.deviceType === 'gpu' || d.deviceType === 'igpu';

// Give quiet recordings headroom before both Silero and the recogniser.
// Limit the boost so a nearly silent input stays quiet. Keep the original
// samples for replay and for the noise floor when no speech was detected.
function withGain(pcm) {
  let peak = 0;
  for (const sample of pcm) peak = Math.max(peak, Math.abs(sample));
  if (!peak || peak >= 0.1) return pcm;
  const gain = Math.min(12, 0.1 / peak);
  return pcm.map((sample) => sample * gain);
}

// Without Silero, avoid asking Whisper to invent words for near silence.
const SOUND_RMS = 0.001;
function hasSound(pcm) {
  for (let at = 0; at < pcm.length; at += FRAME) {
    const end = Math.min(pcm.length, at + FRAME);
    let sum = 0;
    for (let i = at; i < end; i++) sum += pcm[i] * pcm[i];
    if (Math.sqrt(sum / (end - at)) > SOUND_RMS) return true;
  }
  return false;
}

// err is the library's error class `name` or a subclass of it (OutputRepetition
// extends OutputTruncated: a check of the class name alone misses it)
function isKind(speech, err, name) {
  const C = speech && speech[name];
  if (typeof C === 'function' && err instanceof C) return true;
  for (let p = err && Object.getPrototypeOf(err); p; p = Object.getPrototypeOf(p)) if (p.constructor && p.constructor.name === name) return true;
  return false;
}

const SPLIT_MIN = 4000; // 0.25 s: a piece this short is not split again

/** One loaded model (and the speech filter's model) on one device. */
class NativeSpeech {
  constructor(speech) { this.speech = speech; }

  /** device: 'auto' | 'cpu' | 'gpu'. */
  async load(file, device, nThreads) {
    const { TranscribeModel, getAvailableBackends } = this.speech;
    let opts = { backend: device === 'cpu' ? 'cpu' : 'auto' };
    if (device === 'gpu') {
      const gpu = getAvailableBackends().find(isGpu);
      if (!gpu) throw new Error('No graphics card for speech recognition was found.');
      opts = { device: gpu };
    }
    this.model = await TranscribeModel.load(file, opts);
    this.file = file;
    this.device = device;
    this.threads = { nThreads };
    const m = this.model;
    return {
      backend: m.backend,
      languages: m.capabilities.languages,
      supportsStreaming: m.capabilities.supportsStreaming,
      supportsLongForm: m.supports('long_form'),
    };
  }

  get backend() { return this.model?.backend || ''; }

  /** A speech-filter session of its own; the filter's model is loaded once. */
  async vadSession(vadPath) {
    if (!this.vadModel || this.vadPath !== vadPath) {
      this.disposeVad();
      const m = await this.speech.TranscribeModel.load(vadPath, { backend: 'cpu' });
      if (m.vadInfo.sampleRate !== 16000 || m.vadInfo.frameSamples !== FRAME) {
        try { m.dispose(); } catch { /* gone */ }
        throw new Error('Unsupported Silero model frames.');
      }
      this.vadModel = m;
      this.vadPath = vadPath;
    }
    return this.vadModel.createVadSession({ nThreads: 1 });
  }

  disposeVad() {
    try { this.vadModel?.dispose(); } catch { /* gone */ }
    this.vadModel = this.vadPath = undefined;
  }

  dispose() {
    this.disposed = true;
    this.disposeVad();
    try { this.model?.dispose(); } catch { /* gone */ }
    this.model = undefined;
  }
}

/**
 * One recording through a loaded model (T3's native worker): a dictation, or
 * an audio file of the chat. Each has its own audio, speech-filter session and
 * decoder, so a file transcribed during a dictation leaves the dictation alone.
 */
class Recording {
  constructor(native, { options, filterSilence, vadPath, live }) {
    this.native = native;
    this.speech = native.speech;
    this.model = native.model;
    this.options = options;
    this.filterSilence = !!filterSilence;
    this.vadPath = vadPath;
    this.nativeStreaming = !!live && this.model.capabilities.supportsStreaming;
    this.texts = [];
    this.scored = this.revision = 0;
    this.heardAudio = false;
  }

  async open() {
    this.useVad = !!this.vadPath;
    if (this.useVad) {
      try {
        this.vad = await this.native.vadSession(this.vadPath);
        await this.vad.streamReset();
      } catch {
        this.disposeVad();
        this.useVad = false;
      }
    }
    this.audio = this.newAudio(this.useVad && this.filterSilence);
    await this.openAsr();
  }

  newAudio(filterSilence) {
    return createSpeechAudio({
      frameSamples: FRAME, filterSilence, nativeStreaming: this.nativeStreaming,
      longForm: this.model.supports('long_form'), maxAudioMs: this.model.capabilities.maxAudioMs,
    });
  }

  async openAsr() {
    if (this.nativeStreaming) {
      this.session = this.model.createSession(this.native.threads);
      this.stream = await this.session.stream(this.options);
    }
  }

  resetAsr() {
    try { if (this.stream) this.stream.reset(); } catch { /* gone */ }
    try { if (this.session) this.session.dispose(); } catch { /* gone */ }
    this.stream = this.session = undefined;
  }

  disposeVad() {
    try { this.vad?.dispose(); } catch { /* gone */ }
    this.vad = undefined;
  }

  async transcribePiece(pcm) {
    try {
      // model.transcribe would open its session with the library's default thread count
      const offline = this.model.createSession(this.native.threads);
      try {
        this.texts.push((await offline.run(pcm, this.options)).text);
      } finally {
        offline.dispose();
      }
    } catch (err) {
      // a decode that hit its length cap or began repeating itself: the two halves
      // on their own; a piece too short to split keeps the words decoded before
      const truncated = isKind(this.speech, err, 'OutputTruncated');
      if (!truncated && !isKind(this.speech, err, 'InputTooLong')) {
        if (isKind(this.speech, err, 'InputTooShort')) return;
        throw err;
      }
      if (pcm.length > SPLIT_MIN) {
        const middle = Math.floor(pcm.length / 2);
        await this.transcribePiece(pcm.subarray(0, middle));
        await this.transcribePiece(pcm.subarray(middle));
        return;
      }
      const partial = String(err.partialResult?.text || '').trim();
      if (partial) this.texts.push(partial);
    }
  }

  async decode(final) {
    let preview = null;
    for (const raw of this.audio.take(final)) {
      // Filtered audio has already passed Silero. With filtering disabled
      // retain pauses, but Silero still says whether anybody spoke at all:
      // offline models invent words for noise. A stream hears everything
      // above the noise floor, the speech may come later.
      if (!raw.length) continue;
      const spoken = this.useVad && (this.filterSilence || this.audio.hasSpeech());
      if (!spoken && ((this.useVad && !this.nativeStreaming) || !hasSound(raw))) continue;
      const pcm = withGain(raw);
      this.heardAudio = true;
      if (this.nativeStreaming) {
        const update = await this.stream.feed(pcm);
        if (update.committedChanged || update.tentativeChanged) {
          const text = this.stream.text;
          preview = { committed: text.committed, tentative: text.tentative };
        }
      } else {
        await this.transcribePiece(pcm);
        preview = { committed: this.texts.join(' ').trim(), tentative: '' };
      }
    }
    return preview;
  }

  async feed(pcm, final = false) {
    const audio = this.audio;
    if (pcm) audio.append(pcm);
    try {
      if (this.useVad) {
        if (pcm) {
          const r = await this.vad.streamFeed(withGain(pcm));
          audio.score(r.firstFrame, r.probs);
          if (r.firstFrame + r.probs.length !== Math.floor(audio.samples() / FRAME)) throw new Error('Incomplete Silero frames.');
        }
        if (final) {
          const r = await this.vad.streamFlush();
          audio.score(r.firstFrame, r.probs);
          if (r.firstFrame + r.probs.length !== Math.ceil(audio.samples() / FRAME)) throw new Error('Incomplete Silero tail.');
        }
      } else {
        const count = final ? Math.ceil(audio.samples() / FRAME) : Math.floor(audio.samples() / FRAME);
        audio.score(this.scored, new Array(count - this.scored).fill(1));
        this.scored = count;
      }
    } catch {
      // the speech filter failed: start over without it, with all the audio so far
      const raw = audio.audio();
      this.useVad = false;
      this.disposeVad();
      this.resetAsr();
      this.texts = [];
      this.heardAudio = false;
      this.audio = this.newAudio(false);
      this.audio.append(raw);
      this.scored = final ? Math.ceil(raw.length / FRAME) : Math.floor(raw.length / FRAME);
      this.audio.score(0, new Array(this.scored).fill(1));
      await this.openAsr();
    }
    return this.decode(final);
  }

  async feedUpdate(pcm) {
    const preview = await this.feed(pcm);
    return { revision: ++this.revision, preview };
  }

  async finish() {
    await this.feed(undefined, true);
    if (this.nativeStreaming && this.heardAudio) await this.stream.finalize();
    return this.nativeStreaming ? (this.heardAudio ? this.stream.text.full : '') : this.texts.join(' ').trim();
  }

  /** The words decoded so far (when the rest cannot be decoded). */
  partialText() {
    if (!this.nativeStreaming) return this.texts.join(' ').trim();
    try {
      const t = this.stream && this.stream.text;
      return t ? String(t.full || [t.committed, t.tentative].filter(Boolean).join(' ')).trim() : '';
    } catch { return ''; }
  }

  /** A whole recording at once (an audio file). */
  async run(pcm) {
    await this.feed(pcm, true);
    return this.texts.join(' ').trim();
  }

  dispose() {
    this.resetAsr();
    this.disposeVad();
    this.audio = undefined;
  }
}

/**
 * What the app asks for: a model (file, device), then a dictation (begin, feed,
 * finish) and, also meanwhile, transcriptions of audio files, with the user's
 * options. On 'auto' a failure on the graphics card loads the model on the
 * processor and goes on with the same audio.
 */
class SpeechWorker {
  constructor(speech) {
    this.speech = speech;
    this.native = null;
    this.key = null;
    this.live = null; // the dictation: { req, rec, received, retried, revisionBase, lastRevision }
    this.autoCpu = new Set(); // models that failed on the graphics card
    const cores = os.availableParallelism ? os.availableParallelism() : os.cpus().length;
    // the library's thread per core spins while waiting; half the cores is much
    // faster on a busy computer and only a little slower on an idle one
    this.nThreads = Math.min(cores, Math.max(2, Math.floor(cores / 2)));
  }

  devices() {
    return this.speech.getAvailableBackends().filter(isGpu).map((d) => ({ name: (d.description || d.name || '').trim(), kind: d.kind }));
  }

  async prepare({ modelPath, device = 'auto' }) {
    const placed = device === 'auto' && this.autoCpu.has(modelPath) ? 'cpu' : device;
    const key = `${modelPath}\n${placed}`;
    if (this.native && this.key === key) return this.caps;
    this.unload();
    const native = new NativeSpeech(this.speech);
    try {
      this.caps = await native.load(modelPath, placed, this.nThreads);
    } catch (err) {
      native.dispose();
      if (placed !== 'auto' || isKind(this.speech, err, 'Busy')) throw err;
      this.autoCpu.add(modelPath);
      return this.prepare({ modelPath, device });
    }
    this.native = native;
    this.key = key;
    return this.caps;
  }

  unload() {
    this.native?.dispose();
    this.native = null;
    this.key = null;
    this.caps = null;
  }

  canRetryOnCpu(req, err) {
    return !isKind(this.speech, err, 'Busy') && (req.device || 'auto') === 'auto' && this.native && this.native.backend.toLowerCase() !== 'cpu';
  }

  async onCpu(req) {
    this.autoCpu.add(req.modelPath);
    this.unload();
    return this.prepare(req);
  }

  options(req) {
    const hint = nativeSpeechLanguage(this.caps.languages || [], req.language || 'auto');
    return { timestamps: 'none', ...(hint ? { language: hint } : {}) };
  }

  finalText(text, req) {
    const t = String(text || '');
    return (req.removeFillers ? removeFillerWords(t, req.language === 'auto' ? undefined : req.language) : t).trim();
  }

  async openLive(live) {
    await this.prepare(live.req);
    const rec = new Recording(this.native, { options: this.options(live.req), filterSilence: !!live.req.filterSilence, vadPath: live.req.vadPath, live: live.req.streaming !== false });
    await rec.open();
    live.rec?.dispose();
    live.rec = rec;
  }

  // the dictation's model is still the one loaded (not replaced for an audio file, or after a failure)
  current(live) { return !!live.rec && live.rec.native === this.native && !live.rec.native.disposed; }

  /** The dictation again from its first sample, on the model loaded now. */
  async replay(live) {
    await this.openLive(live);
    let update;
    for (const chunk of live.received) update = await live.rec.feedUpdate(chunk);
    live.revisionBase += live.lastRevision;
    live.lastRevision = 0;
    return update;
  }

  async replayOnCpu(live, err) {
    if (live.retried || !this.canRetryOnCpu(live.req, err)) throw err;
    live.retried = true;
    await this.onCpu(live.req);
    return this.replay(live);
  }

  /** req: { modelPath, vadPath, device, language, filterSilence, removeFillers, streaming } */
  async begin(req) {
    this.live?.rec?.dispose();
    this.live?.done.resolve();
    const live = this.live = { done: Promise.withResolvers(), req, rec: null, received: [], retried: false, revisionBase: 0, lastRevision: 0 };
    try {
      try {
        await this.openLive(live);
      } catch (err) {
        if (!this.canRetryOnCpu(req, err)) throw err;
        await this.onCpu(req);
        await this.openLive(live);
      }
    } catch (err) {
      if (this.live === live) this.live = null;
      live.done.resolve();
      throw err;
    }
    return { streaming: live.rec.nativeStreaming, backend: this.caps.backend };
  }

  async feed(pcm) {
    const live = this.live;
    if (!live) throw new Error('Start the recording first.');
    live.received.push(pcm);
    let update;
    try {
      update = this.current(live) ? await live.rec.feedUpdate(pcm) : await this.replay(live);
    } catch (err) {
      update = await this.replayOnCpu(live, err);
    }
    if (update) live.lastRevision = update.revision;
    return { revision: live.revisionBase + (update?.revision ?? live.lastRevision), preview: update?.preview ?? null };
  }

  async finish() {
    const live = this.live;
    if (!live) throw new Error('Start the recording first.');
    try {
      let text;
      try {
        if (!this.current(live)) await this.replay(live);
        text = await live.rec.finish();
      } catch (err) {
        try {
          await this.replayOnCpu(live, err);
          text = await live.rec.finish();
        } catch (again) {
          // never the whole recording lost: the words already decoded
          text = live.rec ? live.rec.partialText() : '';
          if (!text) throw again;
        }
      }
      return this.finalText(text, live.req);
    } finally {
      live.rec?.dispose();
      if (this.live === live) this.live = null;
      live.done.resolve();
    }
  }

  async cancel() {
    const live = this.live;
    this.live = null;
    live?.rec?.dispose();
    live?.done.resolve();
  }

  /** A whole recording (a piece of an audio file in the chat); a dictation goes on meanwhile. */
  async transcribe(pcm, req) {
    if (!(pcm instanceof Float32Array) || !pcm.length) throw new Error('No audio.');
    // A native stream holds the model across feeds, even for separate sessions.
    while (this.live?.rec?.nativeStreaming) await this.live.done.promise;
    const run = async () => {
      await this.prepare(req);
      const rec = new Recording(this.native, { options: this.options(req), filterSilence: !!req.filterSilence, vadPath: req.vadPath, live: false });
      try {
        await rec.open();
        return await rec.run(pcm);
      } finally {
        rec.dispose();
      }
    };
    let text;
    try {
      text = await run();
    } catch (err) {
      if (!this.canRetryOnCpu(req, err)) throw err;
      await this.onCpu(req);
      text = await run();
    }
    return this.finalText(text, req);
  }
}

// SpeechClient sends one request at a time, in priority order.
function attachSpeechPort(port, getWorker) {
  port.on('message', async (e) => {
    const msg = e && e.data;
    if (!msg || typeof msg !== 'object') return;
    const { id, op } = msg;
    try {
      const worker = await getWorker();
      let res;
      if (op === 'devices') res = worker.devices();
      else if (op === 'prepare') res = await worker.prepare(msg.req);
      else if (op === 'begin') res = await worker.begin(msg.req);
      else if (op === 'feed') res = await worker.feed(msg.pcm);
      else if (op === 'finish') res = await worker.finish();
      else if (op === 'cancel') res = await worker.cancel();
      else if (op === 'transcribe') res = await worker.transcribe(msg.pcm, msg.req);
      else if (op === 'unload') res = worker.unload();
      else throw new Error('Unknown speech request');
      port.postMessage({ id, res });
    } catch (err) {
      port.postMessage({ id, err: String((err && err.message) || err) });
    }
  });
}

if (process.parentPort) {
  let worker;
  attachSpeechPort(process.parentPort, async () => (worker ||= new SpeechWorker(await loadSpeechModule())));
}

module.exports = { NativeSpeech, Recording, SpeechWorker, attachSpeechPort, loadSpeechModule, hasSound };
