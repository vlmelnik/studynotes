'use strict';
// Text recognition (offline): Tesseract (WebAssembly) with language data for
// English, German and Russian. The data comes with the app (scanned PDFs are
// made searchable right away). Everything runs on this PC; nothing is sent
// anywhere.

const fs = require('fs');
const fsp = fs.promises;
const { createHash } = require('crypto');
const { channel } = require('node:diagnostics_channel');
const os = require('os');
const path = require('path');
const { OCR_DATA_ERROR, OCR_TIMEOUT_ERROR } = require('../shared/ocr-errors');
const workerThreads = channel('worker_threads');

// tessdata "best_int" models (LSTM), gzip-compressed
const FILES = [
  { lang: 'eng', name: 'English', file: 'eng.traineddata.gz', size: 2952873,
    sha256: '45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91' },
  { lang: 'deu', name: 'Deutsch', file: 'deu.traineddata.gz', size: 1333102,
    sha256: '306c4280d0cbed46fbff727486bd43b92730181bae80f56941a091f363bdf28b' },
  { lang: 'rus', name: 'Русский', file: 'rus.traineddata.gz', size: 2679598,
    sha256: 'f51f5edc992249ff9b70a227b22f242dfa47b2b1bbc7ae0ea74908640c101f6a' },
];
const STARTUP_TIMEOUT_MS = 30_000;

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

class Ocr {
  /**
   * @param {{ dir: string, bundledDir: string }} o  dir: the old download folder;
   *   bundledDir: the language data that comes with the app
   */
  constructor({ dir, bundledDir, maxWorkers, createWorker }) {
    this.dir = dir;
    this.bundledDir = bundledDir;
    // several readers at once (the blocks of a page are read side by side):
    // as many as this computer carries – see readerCount
    this.max = maxWorkers ? Math.max(1, Math.min(MAX_READERS, maxWorkers)) : readerCount(os.availableParallelism ? os.availableParallelism() : os.cpus().length, os.freemem());
    this.make = createWorker || null; // (tests: a stand-in for the real reader)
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

  /** Verify the bundled data once and share the result with concurrent calls. */
  installed() {
    this.verified ??= Promise.all(FILES.map(async (f) => {
      const data = await fsp.readFile(path.join(this.bundledDir, f.file)).catch(() => null);
      return data && data.length === f.size && createHash('sha256').update(data).digest('hex') === f.sha256 ? f.lang : null;
    })).then((langs) => langs.filter(Boolean));
    return this.verified;
  }

  async status() {
    const langs = await this.installed();
    return { installed: langs.length === FILES.length, langs, workers: this.max, files: FILES.map(({ lang, name, size }) => ({ lang, name, size })) };
  }

  /**
   * Language data downloaded by early 1.7 builds (now built in): removed once,
   * so it no longer takes room in the app data.
   */
  async forgetDownloaded() {
    if (path.resolve(this.dir) === path.resolve(this.bundledDir)) return; // (never the app's own data)
    for (const f of FILES) await fsp.rm(path.join(this.dir, f.file + '.part'), { force: true }).catch(() => {});
    for (const f of FILES) await fsp.rm(path.join(this.dir, f.file), { force: true }).catch(() => {});
    await fsp.rm(path.join(this.dir, 'cache'), { recursive: true, force: true }).catch(() => {});
  }

  async startWorker({ use, key }) {
    this.starting++;
    const startup = this.startup;
    const { signal } = startup;
    let thread, onStartupError, timer;
    const abort = () => onStartupError?.(signal.reason);
    try {
      let w;
      if (this.make) w = await this.make(use);
      else {
        const { createWorker } = require('tesseract.js');
        const noAnswer = (cause) => onStartupError?.(new Error(OCR_TIMEOUT_ERROR, { cause }));
        const dataError = (cause) => onStartupError?.(new Error(OCR_DATA_ERROR, { cause }));
        const failure = new Promise((_, reject) => {
          onStartupError = reject;
          timer = setTimeout(() => noAnswer(), STARTUP_TIMEOUT_MS);
        });
        signal.addEventListener('abort', abort, { once: true });

        // Tesseract 7 creates the thread synchronously, but can leave its
        // startup promise pending after reporting a language/init error.
        const capture = ({ worker }) => {
          thread = worker;
          thread.once('error', noAnswer);
          thread.once('exit', noAnswer);
        };
        let pending;
        workerThreads.subscribe(capture);
        try {
          // A shared unpacked cache can let a reader see a partial model.
          pending = createWorker(use, 1 /* LSTM */, {
            langPath: this.bundledDir, cacheMethod: 'none', gzip: true,
            logger: () => {}, errorHandler: dataError,
          });
        } finally {
          workerThreads.unsubscribe(capture);
        }
        w = await Promise.race([pending.catch((cause) => { throw new Error(OCR_DATA_ERROR, { cause }); }), failure]);
      }
      if (signal.aborted || this.langsKey !== key) await (thread || w).terminate().catch(() => {});
      else this.workers.push({ w, busy: false });
    } catch (err) {
      if (!signal.aborted) {
        this.draining = true;
        this.verified = null;
        this.startup = new AbortController();
        startup.abort(err);
        for (const job of this.jobs.splice(0)) job.reject(err);
      }
      await thread?.terminate().catch(() => {});
    } finally {
      clearTimeout(timer);
      onStartupError = null;
      signal.removeEventListener('abort', abort);
      if (--this.starting === 0) this.draining = false;
      this.pump();
    }
  }

  /** Ends all readers (their memory is freed); waiting jobs are kept. */
  async stop() {
    clearTimeout(this.idle);
    const ws = this.workers;
    this.workers = []; this.langsKey = '';
    await Promise.all(ws.map((x) => x.w.terminate().catch(() => {})));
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
      const use = langs && langs.length ? [...langs] : FILES.map((f) => f.lang);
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
    clearTimeout(this.idle);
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
        old.forEach((x) => x.w.terminate().catch(() => {}));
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
      this.idle = setTimeout(() => this.stop(), 120000);
      if (this.idle.unref) this.idle.unref(); // (never keeps the process alive)
    }
  }

  run(slot, job) {
    slot.busy = true;
    // never hang: a broken reader would otherwise leave the user waiting forever
    let timer;
    const timeout = new Promise((_, rej) => {
      timer = setTimeout(() => {
        this.workers = this.workers.filter((x) => x !== slot);
        slot.w.terminate().catch(() => {});
        rej(new Error(OCR_TIMEOUT_ERROR));
      }, 180000);
    });
    const read = slot.w.recognize(Buffer.from(job.image), {}, { blocks: true, text: false }).then((r) => {
      const lines = [];
      for (const b of r.data.blocks || []) {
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
    });
    // (the reader is free again before the caller goes on)
    const done = (fn) => (v) => { clearTimeout(timer); slot.busy = false; this.pump(); fn(v); };
    Promise.race([read, timeout]).then(done(job.resolve), done(job.reject));
  }
}

module.exports = { readerCount, Ocr, FILES };
