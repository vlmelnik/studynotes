'use strict';
// The text recognition pool shared by the desktop (Tesseract in Node worker
// threads, src/main/ocr.js) and the web / Android build (Tesseract in browser
// workers, src/renderer/web-ocr.js). Only the worker factory and the way the
// model files are read and hashed differ; queueing, how many readers run,
// timeouts, the model check and the failure rules live here once.

const { OCR_DATA_ERROR, OCR_TIMEOUT_ERROR } = require('./ocr-errors');

// tessdata "best_int" models (LSTM), gzip-compressed
const OCR_MODELS = Object.freeze([
  { lang: 'eng', name: 'English', file: 'eng.traineddata.gz', size: 2952873,
    sha256: '45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91' },
  { lang: 'deu', name: 'Deutsch', file: 'deu.traineddata.gz', size: 1333102,
    sha256: '306c4280d0cbed46fbff727486bd43b92730181bae80f56941a091f363bdf28b' },
  { lang: 'rus', name: 'Русский', file: 'rus.traineddata.gz', size: 2679598,
    sha256: 'f51f5edc992249ff9b70a227b22f242dfa47b2b1bbc7ae0ea74908640c101f6a' },
].map(Object.freeze));

const STARTUP_TIMEOUT_MS = 30_000;
const JOB_TIMEOUT_MS = 180_000;
const IDLE_STOP_MS = 120_000;

// One reader with the three languages holds 100–140 MB (measured: 176 MB
// for the process with one, 268 with two, 441 with four).
const READER_BYTES = 150e6;
const MAX_READERS = 8;
/**
 * How many readers to run side by side: one core is left for the app, the
 * readers together take at most 40 % of the memory that is free right now,
 * eight at most (a page rarely has more blocks waiting than that can use),
 * and one always.
 */
function readerCount(cores, freeBytes) {
  const byCores = (cores || 1) - 1;
  const byMemory = Math.floor(((freeBytes || 0) * 0.4) / READER_BYTES);
  return Math.max(1, Math.min(MAX_READERS, byCores, byMemory));
}

/** Timers looked up when used, so test clocks installed later still apply. */
const realClock = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

/** Tesseract's block tree → lines in pixel coordinates (the same on every engine). */
function linesFromResult(r) {
  const lines = [];
  for (const b of (r && r.data && r.data.blocks) || []) {
    for (const p of b.paragraphs || []) {
      for (const l of p.lines || []) {
        const text = (l.text || '').replace(/\s+$/, '');
        if (!text.trim()) continue;
        lines.push({
          text, conf: l.confidence, bbox: l.bbox, baseline: l.baseline,
          words: (l.words || []).map((wd) => ({ text: wd.text, conf: wd.confidence, bbox: wd.bbox })),
        });
      }
    }
  }
  return lines;
}

/**
 * @typedef {{ recognize(image: Uint8Array, opts: object, output: object): Promise<any>, terminate(): Promise<any> }} OcrWorker
 * @typedef {{ ready: Promise<OcrWorker>, kill?: () => (Promise<any>|undefined) }} OcrWorkerStart
 * @callback CreateOcrWorker
 * Starts one reader for `langs` (their model files are verified before the
 * pool asks). Returns its start, or the ready promise alone. A rejected
 * `ready` is a data error. `hooks.fail(code, cause)` reports a failure seen
 * outside `ready` (a crashed thread: OCR_TIMEOUT_ERROR, a language that does
 * not load: OCR_DATA_ERROR). `kill()` ends whatever was started even while
 * `ready` is still pending, and returns undefined when nothing was started.
 * @param {string[]} langs
 * @param {{ fail(code: string, cause?: any): void }} hooks
 * @returns {OcrWorkerStart|Promise<OcrWorker>}
 */

class OcrPool {
  /**
   * @param {object} o
   * @param {CreateOcrWorker} o.createWorker
   * @param {(file: object) => Promise<Uint8Array|null>} o.readModel  bytes of a model file (null when missing)
   * @param {(bytes: Uint8Array) => (string|Promise<string>)} o.sha256  lower-case hex digest
   * @param {number} [o.max]  readers at most (1–8)
   * @param {object[]} [o.files]  the model list (OCR_MODELS)
   * @param {{ setTimeout: Function, clearTimeout: Function }} [o.clock]
   */
  constructor({ createWorker, readModel, sha256, max = 1, files = OCR_MODELS, clock = realClock }) {
    this.max = Math.max(1, Math.min(MAX_READERS, max || 1));
    this.make = createWorker;
    this.readModel = readModel;
    this.sha256 = sha256;
    this.files = files;
    this.clock = clock;
    this.verified = null;
    this.workers = []; // [{ w, busy }]
    this.starting = 0;
    this.startup = new AbortController();
    this.draining = false;
    this.langsKey = '';
    this.jobs = []; // waiting: [{ image, use, key, resolve, reject }]
    this.order = Promise.resolve();
    this.idle = null;
  }

  /** The bytes of a model file when its size and SHA-256 match, otherwise null. */
  async verifiedModel(f) {
    const data = await Promise.resolve().then(() => this.readModel(f)).catch(() => null);
    if (!data || data.length !== f.size) return null;
    const digest = await Promise.resolve().then(() => this.sha256(data)).catch(() => null);
    return digest === f.sha256 ? data : null;
  }

  /** Verify the model files once and share the result with concurrent calls. */
  installed() {
    this.verified ??= Promise.all(this.files.map(async (f) => ((await this.verifiedModel(f)) ? f.lang : null)))
      .then((langs) => langs.filter(Boolean));
    return this.verified;
  }

  async status() {
    const langs = await this.installed();
    return { installed: langs.length === this.files.length, langs, workers: this.max, files: this.files.map(({ lang, name, size }) => ({ lang, name, size })) };
  }

  async startWorker({ use, key }) {
    this.starting++;
    const startup = this.startup;
    const { signal } = startup;
    let onStartupError, timer, start;
    const abort = () => onStartupError?.(signal.reason);
    try {
      const failure = new Promise((_, reject) => {
        onStartupError = reject;
        timer = this.clock.setTimeout(() => onStartupError?.(new Error(OCR_TIMEOUT_ERROR)), STARTUP_TIMEOUT_MS);
      });
      signal.addEventListener('abort', abort, { once: true });
      const fail = (code, cause) => onStartupError?.(new Error(code, { cause }));
      let made;
      try {
        made = this.make(use, { fail });
      } catch (cause) {
        made = Promise.reject(cause);
      }
      start = made && typeof made.then === 'function' ? { ready: made } : made;
      const ready = Promise.resolve(start.ready).catch((cause) => { throw new Error(OCR_DATA_ERROR, { cause }); });
      const w = await Promise.race([ready, failure]);
      if (signal.aborted || this.langsKey !== key) await Promise.resolve().then(() => start.kill?.() ?? w.terminate()).catch(() => {});
      else this.workers.push({ w, busy: false });
    } catch (err) {
      if (!signal.aborted) {
        this.draining = true;
        this.verified = null;
        this.startup = new AbortController();
        startup.abort(err);
        for (const job of this.jobs.splice(0)) job.reject(err);
      }
      if (start?.kill) await Promise.resolve().then(() => start.kill()).catch(() => {});
      // (no way to end it early: end the reader if it still comes up)
      else Promise.resolve(start?.ready).then((w) => w?.terminate(), () => {}).catch(() => {});
    } finally {
      this.clock.clearTimeout(timer);
      onStartupError = null;
      signal.removeEventListener('abort', abort);
      if (--this.starting === 0) this.draining = false;
      this.pump();
    }
  }

  /** Ends all readers (their memory is freed); waiting jobs are kept. */
  async stop() {
    this.clock.clearTimeout(this.idle);
    const ws = this.workers;
    this.workers = []; this.langsKey = '';
    await Promise.all(ws.map((x) => Promise.resolve().then(() => x.w.terminate()).catch(() => {})));
  }

  /**
   * Recognises text in a PNG/JPEG image. Returns lines (pixel coordinates):
   * [{ text, conf, bbox:{x0,y0,x1,y1}, baseline:{x0,y0,x1,y1}, words:[{ text, conf, bbox }] }]
   * Calls made at the same time run side by side on up to `max` readers; a
   * second and third reader are only started when jobs are waiting.
   */
  recognize(image, langs) {
    // (queued in the order of the calls, whatever the file checks take)
    const { signal } = this.startup;
    const queued = this.order.then(() => {
      signal.throwIfAborted();
      return this.installed();
    }).then((have) => {
      signal.throwIfAborted();
      const use = langs && langs.length ? [...langs] : this.files.map((f) => f.lang);
      if (use.some((lang) => !have.includes(lang))) throw new Error(OCR_DATA_ERROR);
      let resolve, reject;
      const result = new Promise((a, b) => { resolve = a; reject = b; });
      this.jobs.push({ image, use, key: use.join('+'), resolve, reject });
      this.pump();
      return { result };
    });
    this.order = queued.then(() => {}, () => {});
    return queued.then((q) => q.result);
  }

  /** Gives waiting jobs to free readers, starting readers as needed. */
  pump() {
    this.clock.clearTimeout(this.idle);
    if (this.draining) return;
    while (this.jobs.length) {
      // jobs in the languages the readers have loaded go first: switching
      // languages means starting the readers anew
      let at = this.langsKey ? this.jobs.findIndex((jb) => jb.key === this.langsKey) : 0;
      if (at < 0) {
        // only other languages are waiting: when the readers are done,
        // start over with the new ones
        if (this.workers.some((x) => x.busy) || this.starting > 0) return;
        const old = this.workers;
        this.workers = [];
        old.forEach((x) => Promise.resolve().then(() => x.w.terminate()).catch(() => {}));
        at = 0;
      }
      const key = this.jobs[at].key;
      this.langsKey = key;
      const free = this.workers.find((x) => !x.busy);
      if (free) { this.run(free, this.jobs.splice(at, 1)[0]); continue; }
      // every reader is busy: one more, while there are fewer than allowed
      // and no more being started than jobs waiting
      if (this.workers.length + this.starting < this.max && this.starting < this.jobs.filter((jb) => jb.key === key).length) {
        this.startWorker(this.jobs[at]);
        continue;
      }
      return;
    }
    // nothing to do: free the memory after a while
    if (!this.workers.some((x) => x.busy) && !this.starting) {
      this.idle = this.clock.setTimeout(() => this.stop(), IDLE_STOP_MS);
      if (this.idle && this.idle.unref) this.idle.unref(); // (never keeps the process alive)
    }
  }

  run(slot, job) {
    slot.busy = true;
    // never hang: a broken reader would otherwise leave the user waiting forever
    let timer;
    const timeout = new Promise((_, rej) => {
      timer = this.clock.setTimeout(() => {
        this.workers = this.workers.filter((x) => x !== slot);
        Promise.resolve().then(() => slot.w.terminate()).catch(() => {});
        rej(new Error(OCR_TIMEOUT_ERROR));
      }, JOB_TIMEOUT_MS);
    });
    const read = new Promise((resolve) => resolve(slot.w.recognize(job.image, {}, { blocks: true, text: false }))).then(linesFromResult);
    // (the reader is free again before the caller goes on)
    const done = (fn) => (v) => { this.clock.clearTimeout(timer); slot.busy = false; this.pump(); fn(v); };
    Promise.race([read, timeout]).then(done(job.resolve), done(job.reject));
  }
}

module.exports = {
  OcrPool, OCR_MODELS, readerCount, linesFromResult,
  MAX_READERS, STARTUP_TIMEOUT_MS, JOB_TIMEOUT_MS, IDLE_STOP_MS,
};
