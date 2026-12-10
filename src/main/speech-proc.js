'use strict';
// The main process side of speech to text: starts src/main/speech-engine.js
// in its own utilityProcess and sends it the requests. The process ends when
// it has been idle for the "unload" time (frees the model, often hundreds of
// MB) and starts again on the next request. On the processor alone ("CPU")
// it starts without the graphics drivers; a process that crashed on "Auto"
// is started that way too, once. A model that does not load in time, or a
// text that does not come, ends the process with a clear error.

const path = require('path');

// ms: loading a model (also its first use on the graphics card), the text at the
// end of a dictation (up to 5 minutes of audio on a slow processor), one piece of
// an audio file (30 s of audio)
const TIMEOUTS = { load: 2 * 60 * 1000, finish: 3 * 60 * 1000, piece: 2 * 60 * 1000 };
const TIMEOUT_TEXT = {
  load: 'Loading the speech model took too long. Try again, or choose the processor in Settings → Add-ons → Speech to text.',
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
    this.seq = 0;
    this.wait = new Map();
  }

  /** ms an idle process is kept (Infinity: until the app ends, 0: right after each use). */
  setIdle(ms) {
    if (ms === this.idleMs) return;
    this.idleMs = ms;
    this._idle();
  }

  _rejectFor(proc, err) {
    for (const [id, w] of this.wait) {
      if (w.proc !== proc) continue;
      this.wait.delete(id);
      w.reject(err);
    }
  }

  ensure(device = 'auto') {
    const cpu = device === 'cpu' || (device === 'auto' && this.cpuAfterCrash);
    if (this.proc && this.procCpu !== cpu) this.stop();
    if (this.proc) return this.proc;
    // backend registration can start graphics drivers even for the processor
    const env = { ...this.env, ...(cpu ? { TRANSCRIBE_BACKENDS: 'cpu' } : {}) };
    delete env.ELECTRON_RUN_AS_NODE;
    const proc = this.fork(path.join(__dirname, 'speech-engine.js'), [], { serviceName: 'StudyNotes speech', env });
    proc.on('message', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      const w = this.wait.get(msg.id);
      if (!w || w.proc !== proc) return;
      this.wait.delete(msg.id);
      this._idle();
      if (msg.err != null) w.reject(new Error(msg.err));
      else w.resolve(msg.res);
    });
    proc.on('exit', (code) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.streaming = false;
      if (!cpu && device === 'auto' && this.wait.size) this.cpuAfterCrash = true;
      this._rejectFor(proc, new Error(`Speech recognition stopped unexpectedly (exit code ${code}). Try again.`));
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

  // limit: a key of TIMEOUTS – a request without an answer by then ends the process
  call(msg, device, limit) {
    clearTimeout(this.timer);
    let proc;
    try { proc = this.ensure(device); } catch (err) { return Promise.reject(err); }
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      let timer = null;
      const done = (fn) => (v) => { clearTimeout(timer); fn(v); };
      this.wait.set(id, { proc, resolve: done(resolve), reject: done(reject) });
      if (limit) {
        timer = setTimeout(() => {
          if (!this.wait.has(id)) return;
          this.wait.delete(id);
          reject(new Error(TIMEOUT_TEXT[limit]));
          if (this.proc === proc) this.stop();
        }, this.timeouts[limit]);
        if (timer.unref) timer.unref();
      }
      try {
        proc.postMessage({ id, ...msg });
      } catch (err) {
        this.wait.delete(id);
        this._idle();
        reject(err);
      }
    });
  }

  /** Graphics cards the engine can use: [{ name, kind }]. */
  devices() { return this.call({ op: 'devices' }); }

  prepare(req) { return this.call({ op: 'prepare', req }, req.device, 'load'); }

  /** A recording starts: → { streaming, backend }. */
  async begin(req) {
    this.streaming = true;
    this.device = req.device;
    try {
      return await this.call({ op: 'begin', req }, req.device, 'load');
    } catch (err) {
      this.streaming = false;
      this._idle();
      throw err;
    }
  }

  /** More of the recording: → { revision, preview: { committed, tentative } | null }. */
  feed(pcm) {
    if (!this.streaming || !this.proc) return Promise.reject(new Error('The recording was stopped.'));
    return this.call({ op: 'feed', pcm: trim(pcm) }, this.device);
  }

  /** The recording ends: → its text. */
  async finish() {
    if (!this.streaming || !this.proc) throw new Error('The recording was stopped.');
    try {
      return await this.call({ op: 'finish' }, this.device, 'finish');
    } finally {
      this.streaming = false;
      this._idle();
    }
  }

  /** The recording is thrown away. A process that does not answer in time is ended. */
  async cancel() {
    if (!this.streaming) return;
    this.streaming = false;
    if (!this.proc) return;
    const proc = this.proc;
    let timer;
    try {
      await Promise.race([this.call({ op: 'cancel' }, this.device), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 2500); })]);
    } catch {
      if (this.proc === proc) this.stop();
    } finally {
      clearTimeout(timer);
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
    this.streaming = false;
    if (!proc) return;
    this._rejectFor(proc, new Error('Speech recognition stopped.'));
    // native work in flight must not be disposed: the process just ends
    try { proc.kill(); } catch { /* already gone */ }
  }
}

// structured clone sends a view's whole buffer: send only the slice
const trim = (s) => (s instanceof Float32Array && (s.byteOffset !== 0 || s.byteLength !== s.buffer.byteLength) ? s.slice() : s);

module.exports = { SpeechClient };
