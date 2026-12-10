'use strict';
// Speech to text on this computer with transcribe.cpp (GGUF models on the
// graphics card through Vulkan, or on the processor). Runs in its own
// utilityProcess (src/main/speech-proc.js starts it), so a long decode never
// blocks the app and a hung one can be killed. One recording at a time: a
// stream (begin, feed audio, finish) or one transcription of a whole file.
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

/**
 * One loaded model and the recording going through it (T3's native worker).
 * device: 'auto' | 'cpu' | 'gpu'.
 */
class NativeSpeech {
  constructor(speech) { this.speech = speech; }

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

  resetAsr() {
    if (this.stream) this.stream.reset();
    if (this.session) this.session.dispose();
    this.stream = this.session = undefined;
  }

  newAudio(filterSilence) {
    return createSpeechAudio({
      frameSamples: FRAME, filterSilence, nativeStreaming: this.nativeStreaming,
      longForm: this.model.supports('long_form'), maxAudioMs: this.model.capabilities.maxAudioMs,
    });
  }

  async openAsr() {
    if (this.nativeStreaming) {
      this.session = this.model.createSession(this.threads);
      this.stream = await this.session.stream(this.options);
    }
  }

  async begin({ options, filterSilence, vadPath, live }) {
    this.resetAsr();
    this.options = options;
    this.nativeStreaming = !!live && this.model.capabilities.supportsStreaming;
    this.texts = [];
    this.scored = this.revision = 0;
    this.heardAudio = false;
    this.useVad = !!vadPath && (filterSilence || (!this.nativeStreaming && !this.model.supports('long_form')));
    if (this.useVad) {
      try {
        if (!this.vadModel || this.vadPath !== vadPath) {
          this.disposeVad();
          this.vadModel = await this.speech.TranscribeModel.load(vadPath, { backend: 'cpu' });
          if (this.vadModel.vadInfo.sampleRate !== 16000 || this.vadModel.vadInfo.frameSamples !== FRAME) throw new Error('Unsupported Silero model frames.');
          this.vad = this.vadModel.createVadSession({ nThreads: 1 });
          this.vadPath = vadPath;
        }
        await this.vad.streamReset();
      } catch {
        this.disposeVad();
        this.useVad = false;
      }
    }
    this.audio = this.newAudio(this.useVad && filterSilence);
    await this.openAsr();
  }

  disposeVad() {
    try { this.vad?.dispose(); } catch { /* gone */ }
    try { this.vadModel?.dispose(); } catch { /* gone */ }
    this.vad = this.vadModel = this.vadPath = undefined;
  }

  async transcribePiece(pcm) {
    try {
      // model.transcribe would open its session with the library's default thread count
      const offline = this.model.createSession(this.threads);
      try {
        this.texts.push((await offline.run(pcm, this.options)).text);
      } finally {
        offline.dispose();
      }
    } catch (err) {
      const name = err?.constructor?.name;
      if ((name !== 'OutputTruncated' && name !== 'InputTooLong') || pcm.length <= 4000) throw err;
      const middle = Math.floor(pcm.length / 2);
      await this.transcribePiece(pcm.subarray(0, middle));
      await this.transcribePiece(pcm.subarray(middle));
    }
  }

  async decode(final) {
    let preview = null;
    for (const pcm of this.audio.take(final)) {
      if (!pcm.length) continue;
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
          const r = await this.vad.streamFeed(pcm);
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
    const text = this.nativeStreaming ? (this.heardAudio ? this.stream.text.full : '') : this.texts.join(' ').trim();
    this.resetAsr();
    this.audio = undefined;
    return text;
  }

  async reset() {
    this.resetAsr();
    if (this.vad) await this.vad.streamReset();
    this.audio = undefined;
  }

  async transcribe(pcm, { options, filterSilence, vadPath }) {
    await this.begin({ options, filterSilence, vadPath, live: false });
    await this.feed(pcm, true);
    const text = this.texts.join(' ').trim();
    this.audio = undefined;
    return text;
  }

  dispose() {
    this.resetAsr();
    this.disposeVad();
    try { this.model?.dispose(); } catch { /* gone */ }
    this.model = undefined;
  }
}

/**
 * What the app asks for: a model (file, device), then a stream or one
 * transcription with the user's options. On 'auto' a failure on the graphics
 * card loads the model on the processor once and goes on with the same audio.
 */
class SpeechWorker {
  constructor(speech) {
    this.speech = speech;
    this.native = null;
    this.key = null;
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
      if (placed !== 'auto') throw err;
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

  canRetryOnCpu(req) {
    return (req.device || 'auto') === 'auto' && this.native && this.native.backend.toLowerCase() !== 'cpu';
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

  /** req: { modelPath, vadPath, device, language, filterSilence, removeFillers, streaming } */
  async begin(req) {
    await this.prepare(req);
    this.req = req;
    this.received = [];
    this.revisionBase = 0;
    this.lastRevision = 0;
    const start = () => this.native.begin({ options: this.options(req), filterSilence: !!req.filterSilence, vadPath: req.vadPath, live: req.streaming !== false });
    try {
      await start();
    } catch (err) {
      if (!this.canRetryOnCpu(req)) throw err;
      await this.onCpu(req);
      await start();
    }
    return { streaming: req.streaming !== false && !!this.caps.supportsStreaming, backend: this.caps.backend };
  }

  async replayOnCpu(err) {
    const req = this.req;
    if (!req || this.retried || !this.canRetryOnCpu(req)) throw err;
    this.retried = true;
    await this.onCpu(req);
    await this.native.begin({ options: this.options(req), filterSilence: !!req.filterSilence, vadPath: req.vadPath, live: req.streaming !== false });
    let update;
    for (const chunk of this.received) update = await this.native.feedUpdate(chunk);
    this.revisionBase += this.lastRevision;
    this.lastRevision = 0;
    return update;
  }

  async feed(pcm) {
    if (!this.req || !this.native?.audio) throw new Error('Start the recording first.');
    this.received.push(pcm);
    let update;
    try {
      update = await this.native.feedUpdate(pcm);
    } catch (err) {
      update = await this.replayOnCpu(err);
    }
    if (update) this.lastRevision = update.revision;
    return { revision: this.revisionBase + (update?.revision ?? this.lastRevision), preview: update?.preview ?? null };
  }

  async finish() {
    if (!this.req || !this.native?.audio) throw new Error('Start the recording first.');
    const req = this.req;
    let text;
    try {
      text = await this.native.finish();
    } catch (err) {
      await this.replayOnCpu(err);
      text = await this.native.finish();
    }
    this.end();
    return this.finalText(text, req);
  }

  async cancel() {
    this.end();
    await this.native?.reset();
  }

  end() {
    this.req = null;
    this.received = [];
    this.retried = false;
  }

  /** A whole recording (an audio file in the chat). */
  async transcribe(pcm, req) {
    if (!(pcm instanceof Float32Array) || !pcm.length) throw new Error('No audio.');
    await this.prepare(req);
    const run = () => this.native.transcribe(pcm, { options: this.options(req), filterSilence: !!req.filterSilence, vadPath: req.vadPath });
    let text;
    try {
      text = await run();
    } catch (err) {
      if (!this.canRetryOnCpu(req)) throw err;
      await this.onCpu(req);
      text = await run();
    }
    return this.finalText(text, req);
  }
}

/** Requests from the main process, one after the other. */
function attachSpeechPort(port, getWorker) {
  let queue = Promise.resolve();
  port.on('message', (e) => {
    const msg = e && e.data;
    if (!msg || typeof msg !== 'object') return;
    const { id, op } = msg;
    queue = queue.then(async () => {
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
        port.postMessage({ id, err: String(err && err.message || err) });
      }
    });
  });
}

if (process.parentPort) {
  let worker;
  attachSpeechPort(process.parentPort, async () => (worker ||= new SpeechWorker(await loadSpeechModule())));
}

module.exports = { NativeSpeech, SpeechWorker, attachSpeechPort, loadSpeechModule };
