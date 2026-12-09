'use strict';
// Runs local speech recognition (speech.js, Whisper via transformers.js /
// onnxruntime-node) in its own utilityProcess so multi-second inference never
// blocks the Electron main process. See main.js.
const path = require('path');

const STALE = { text: '', stale: true };

function attachSpeechPort(port, speech) {
  const running = new Set(); // transcriptions under way

  // Live passes (the phrase still being spoken) only use a free recogniser, and
  // any other transcription tells them to stop, so they never hold it up.
  async function transcribe(samples, opts, progress) {
    const run = { live: !!opts?.live, aborted: false };
    if (run.live && running.size) return STALE;
    if (!run.live) for (const r of running) if (r.live) r.aborted = true;
    running.add(run);
    try {
      return await speech.transcribe(samples, run.live ? { ...opts, aborted: () => run.aborted } : opts, progress);
    } catch (err) {
      if (run.aborted) return STALE;
      throw err;
    } finally {
      running.delete(run);
    }
  }

  port.on('message', async (e) => {
    const msg = e && e.data;
    if (!msg || typeof msg !== 'object') return;
    const { id, op } = msg;
    const progress = (f, file) => port.postMessage({ id, progress: f, file });
    try {
      let res;
      if (op === 'status') res = await speech.status(msg.key);
      else if (op === 'download') res = await speech.download(msg.key, progress);
      else if (op === 'remove') res = await speech.remove(msg.key);
      else if (op === 'transcribe') res = await transcribe(msg.samples, msg.opts, progress);
      else throw new Error('Unknown speech request');
      port.postMessage({ id, res });
    } catch (err) {
      port.postMessage({ id, err: String(err && err.message || err) });
    }
  });
}

class SpeechClient {
  // idleMs: an unused child ends after this (frees the loaded model, often
  // hundreds of MB); the next request starts a new one in a few seconds
  constructor(dir, { fork, idleMs = 10 * 60 * 1000 } = {}) {
    this.idleMs = idleMs;
    this.timer = null;
    this.dir = dir;
    this.fork = fork || ((mod, args, opts) => require('electron').utilityProcess.fork(mod, args, opts));
    this.proc = null;
    this.seq = 0;
    this.wait = new Map();
  }

  _rejectFor(proc, err) {
    for (const [id, w] of this.wait) {
      if (w.proc !== proc) continue;
      this.wait.delete(id);
      w.reject(err);
    }
  }

  ensure() {
    if (this.proc) return this.proc;
    const proc = this.fork(path.join(__dirname, 'speech-proc.js'), [this.dir], { serviceName: 'StudyNotes speech' });
    proc.on('message', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      const w = this.wait.get(msg.id);
      if (!w || w.proc !== proc) return;
      if ('progress' in msg) { if (w.progress) w.progress(msg.progress, msg.file); return; }
      this.wait.delete(msg.id);
      this._idle();
      if (msg.err != null) w.reject(new Error(msg.err));
      else w.resolve(msg.res);
    });
    proc.on('exit', (code) => {
      if (this.proc === proc) this.proc = null;
      this._rejectFor(proc, new Error(`Speech recognition stopped unexpectedly (exit code ${code}). Try again.`));
    });
    this.proc = proc;
    return proc;
  }

  _idle() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.wait.size || !this.proc) return;
    this.timer = setTimeout(() => {
      const proc = this.proc;
      if (proc && !this.wait.size) { this.proc = null; try { proc.kill(); } catch { /* already gone */ } }
    }, this.idleMs);
    if (this.timer.unref) this.timer.unref();
  }

  call(msg, progress) {
    clearTimeout(this.timer);
    let proc;
    try { proc = this.ensure(); } catch (err) { return Promise.reject(err); }
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.wait.set(id, { proc, resolve, reject, progress });
      try {
        proc.postMessage({ id, ...msg });
      } catch (err) {
        this.wait.delete(id);
        this._idle();
        reject(err);
      }
    });
  }

  status(key) { return this.call({ op: 'status', key }); }
  download(key, progress) { return this.call({ op: 'download', key }, progress); }
  remove(key) { return this.call({ op: 'remove', key }); }

  transcribe(samples, opts, progress) {
    // Electron utilityProcess.postMessage uses V8 structured clone (binary, not
    // JSON); trim subarray views so only the slice's backing bytes are sent.
    const audio = samples instanceof Float32Array
      ? (samples.byteOffset === 0 && samples.byteLength === samples.buffer.byteLength ? samples : samples.slice())
      : samples;
    return this.call({ op: 'transcribe', samples: audio, opts }, progress);
  }

  stop() {
    clearTimeout(this.timer);
    const proc = this.proc;
    this.proc = null;
    if (!proc) return;
    this._rejectFor(proc, new Error('Speech recognition stopped.'));
    try { proc.kill(); } catch { /* already gone */ }
  }
}

if (process.parentPort) {
  const { Speech } = require('./speech');
  attachSpeechPort(process.parentPort, new Speech(process.argv[2]));
}

module.exports = { SpeechClient, attachSpeechPort };
