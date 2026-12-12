'use strict';
// The main process side of speech to text: starts src/main/speech-engine.js
// in its own utilityProcess and sends it the requests. The process ends when
// it has been idle for the "unload" time (frees the model, often hundreds of
// MB) and starts again on the next request. On the processor alone ("CPU")
// it starts without the graphics drivers; a process that crashed on "Auto"
// is started that way too, once. A model that does not load in time, or a
// text that does not come, ends the process with a clear error.

const path = require('path');

// ms: loading a model (also its first use on the graphics card), the next part of a
// dictation (as long as load + finish: after a graphics failure it loads the model on
// the processor and hears everything again), the text at the
// end of a dictation (up to 5 minutes of audio on a slow processor), one piece of
// an audio file (30 s of audio)
const TIMEOUTS = { cancel: 2500, feed: 5 * 60 * 1000, load: 2 * 60 * 1000, finish: 3 * 60 * 1000, piece: 2 * 60 * 1000 };
const TIMEOUT_TEXT = {
  load: 'Loading the speech model took too long. Try again, or choose the processor in Settings → Add-ons → Speech to text.',
  cancel: 'Cancelling speech recognition took too long.',
  feed: 'Speech recognition took too long for this recording.',
  finish: 'Speech recognition took too long for this recording.',
  piece: 'Speech recognition took too long for this recording.',
};

class SpeechClient {
  constructor({ fork, idleMs = 15 * 60 * 1000, env = process.env, timeouts = {} } = {}) {
    this.timeouts = { ...TIMEOUTS, ...timeouts };
    this.idleMs = idleMs;
    this.env = env;
    this.timer = null;
    this.fork = fork || ((mod, args, opts) => require('electron').utilityProcess.fork(mod, args, opts));
    this.proc = null;
    this.procCpu = false;
    this.cpuAfterCrash = false;
    this.streaming = false;
    this.generation = 0;
    this.nativeStream = false;
    this.active = null;
    this.seq = 0;
    this.wait = new Map();
  }

  /** ms an idle process is kept (Infinity: until the app ends, 0: right after each use). */
  setIdle(ms) {
    if (ms === this.idleMs) return;
    this.idleMs = ms;
    this._idle();
  }

  _rejectAll(err) {
    this.streaming = this.nativeStream = false;
    clearTimeout(this.active?.timer);
    this.active = null;
    for (const w of this.wait.values()) w.reject(err);
    this.wait.clear();
  }

  ensure(device = 'auto') {
    const cpu = device === 'cpu' || (device === 'auto' && this.cpuAfterCrash);
    if (this.proc && this.procCpu !== cpu) {
      // Only dispatch switches devices, after the previous job has finished.
      const old = this.proc;
      this.proc = null;
      try { old.kill(); } catch { /* already gone */ }
    }
    if (this.proc) return this.proc;
    // backend registration can start graphics drivers even for the processor
    const env = { ...this.env, ...(cpu ? { TRANSCRIBE_BACKENDS: 'cpu' } : {}) };
    delete env.ELECTRON_RUN_AS_NODE;
    const proc = this.fork(path.join(__dirname, 'speech-engine.js'), [], { serviceName: 'StudyNotes speech', env });
    proc.on('message', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (proc !== this.proc || this.active?.id !== msg.id) return;
      this._complete(msg.err != null ? new Error(msg.err) : null, msg.res);
    });
    proc.on('exit', (code) => {
      if (this.proc !== proc) return;
      this.proc = null;
      if (!cpu && device === 'auto' && this.wait.size) this.cpuAfterCrash = true;
      this._rejectAll(new Error(`Speech recognition stopped unexpectedly (exit code ${code}). Try again.`));
    });
    this.proc = proc;
    this.procCpu = cpu;
    return proc;
  }

  _idle() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.wait.size || !this.proc || this.streaming || this.idleMs === Infinity) return;
    this.timer = setTimeout(() => {
      const proc = this.proc;
      if (proc && !this.wait.size && !this.streaming) { this.proc = null; try { proc.kill(); } catch { /* already gone */ } }
    }, this.idleMs);
    if (this.timer.unref) this.timer.unref();
  }

  // Keep the priority queue here so only a dispatched job has a deadline,
  // even if the child hangs before it can acknowledge the message.
  call(msg, device, limit) {
    clearTimeout(this.timer);
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.wait.set(id, { id, msg, device, limit, resolve, reject });
      this._dispatch();
    });
  }

  _dispatch() {
    if (this.active) return;
    // A native stream owns its model until finish/cancel. Offline dictation
    // can still share it with files between feeds.
    const jobs = [...this.wait.values()];
    const job = jobs.find((w) => w.msg.op !== 'transcribe') || (!this.nativeStream && jobs[0]);
    if (!job) return this._idle();
    this.active = job;
    const { id, msg, device, limit } = job;
    try {
      const proc = this.ensure(device);
      // An active job must keep the event loop alive until it settles.
      job.timer = setTimeout(() => {
        this.wait.delete(id);
        job.reject(new Error(TIMEOUT_TEXT[limit]));
        this.stop();
      }, this.timeouts[limit]);
      proc.postMessage({ id, ...msg });
    } catch (err) {
      this._complete(err);
    }
  }

  _complete(err, res) {
    const job = this.active;
    clearTimeout(job.timer);
    this.wait.delete(job.id);
    this.active = null;
    if (job.msg.op === 'begin') this.nativeStream = !!res?.streaming;
    if (job.msg.op === 'finish' || job.msg.op === 'cancel') this.nativeStream = false;
    if (err) job.reject(err);
    else job.resolve(res);
    this._dispatch();
  }

  /** Graphics cards the engine can use: [{ name, kind }]. */
  devices() { return this.call({ op: 'devices' }, this.streaming ? this.device : undefined, 'load'); }

  prepare(req) { return this.call({ op: 'prepare', req }, req.device, 'load'); }

  /** A recording starts: → { streaming, backend }. */
  async begin(req) {
    const generation = ++this.generation;
    this.streaming = true;
    this.device = req.device;
    try {
      return await this.call({ op: 'begin', req }, req.device, 'load');
    } catch (err) {
      if (generation === this.generation) this.streaming = false;
      this._idle();
      throw err;
    }
  }

  /** More of the recording: → { revision, preview: { committed, tentative } | null }. */
  feed(pcm) {
    if (!this.streaming || !this.proc) return Promise.reject(new Error('The recording was stopped.'));
    return this.call({ op: 'feed', pcm: trim(pcm) }, this.device, 'feed');
  }

  /** The recording ends: → its text. */
  async finish() {
    if (!this.streaming || !this.proc) throw new Error('The recording was stopped.');
    const generation = this.generation;
    try {
      return await this.call({ op: 'finish' }, this.device, 'finish');
    } finally {
      if (generation === this.generation) this.streaming = false;
      this._idle();
    }
  }

  /** The recording is thrown away. A process that does not answer in time is ended. */
  async cancel() {
    if (!this.streaming) return;
    this.streaming = false;
    if (!this.proc) return;
    const proc = this.proc;
    try {
      await this.call({ op: 'cancel' }, this.device, 'cancel');
    } catch {
      if (this.proc === proc) this.stop();
    } finally {
      this._idle();
    }
  }

  transcribe(pcm, req) { return this.call({ op: 'transcribe', pcm: trim(pcm), req }, req.device, 'piece'); }

  /** Frees the model now (Settings → Unload now). */
  unload() {
    if (this.streaming || this.wait.size) return false;
    this.stop();
    return true;
  }

  /** A new device setting: start the next process as it says, without the crash fallback. */
  resetDevice() { this.cpuAfterCrash = false; }

  stop() {
    clearTimeout(this.timer);
    const proc = this.proc;
    this.proc = null;
    this._rejectAll(new Error('Speech recognition stopped.'));
    if (!proc) return;
    // native work in flight must not be disposed: the process just ends
    try { proc.kill(); } catch { /* already gone */ }
  }
}

// structured clone sends a view's whole buffer: send only the slice
const trim = (s) => (s instanceof Float32Array && (s.byteOffset !== 0 || s.byteLength !== s.buffer.byteLength) ? s.slice() : s);

module.exports = { SpeechClient };
