'use strict';
// Text recognition (offline): Tesseract (WebAssembly) with language data for
// English, German and Russian. The data comes with the app (scanned PDFs are
// made searchable right away). Everything runs on this PC; nothing is sent
// anywhere. The pool itself (queue, readers, timeouts, model check) is shared
// with the web build: src/shared/ocr-pool.js. Here: Node worker threads.

const fsp = require('fs').promises;
const { createHash } = require('crypto');
const { channel } = require('node:diagnostics_channel');
const os = require('os');
const path = require('path');
const { OCR_DATA_ERROR, OCR_TIMEOUT_ERROR } = require('../shared/ocr-errors');
const { OcrPool, OCR_MODELS, readerCount } = require('../shared/ocr-pool');
const workerThreads = channel('worker_threads');

const FILES = OCR_MODELS;

/**
 * Worker factory for the pool: tesseract.js in a Node worker thread, reading
 * the bundled models from `bundledDir`.
 */
function nodeWorkerFactory(bundledDir) {
  return (use, { fail }) => {
    const { createWorker } = require('tesseract.js');
    let thread;
    // Tesseract 7 creates the thread synchronously, but can leave its
    // startup promise pending after reporting a language/init error.
    const noAnswer = (cause) => fail(OCR_TIMEOUT_ERROR, cause);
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
        langPath: bundledDir, cacheMethod: 'none', gzip: true,
        logger: () => {}, errorHandler: (cause) => fail(OCR_DATA_ERROR, cause),
      });
    } finally {
      workerThreads.unsubscribe(capture);
    }
    return {
      // (images come over IPC as Uint8Array; Tesseract in Node wants a Buffer)
      ready: pending.then((w) => ({
        recognize: (image, opts, output) => w.recognize(Buffer.from(image), opts, output),
        terminate: () => w.terminate(),
      })),
      kill: () => thread?.terminate(),
    };
  };
}

class Ocr extends OcrPool {
  /**
   * @param {{ dir: string, bundledDir: string }} o  dir: the old download folder;
   *   bundledDir: the language data that comes with the app
   */
  constructor({ dir, bundledDir, maxWorkers, createWorker }) {
    super({
      // several readers at once (the blocks of a page are read side by side):
      // as many as this computer carries – see readerCount
      max: maxWorkers || readerCount(os.availableParallelism ? os.availableParallelism() : os.cpus().length, os.freemem()),
      createWorker: createWorker || nodeWorkerFactory(bundledDir), // (tests: a stand-in for the real reader)
      // (a file that cannot be read on this PC is missing: reinstall)
      readModel: (f) => fsp.readFile(path.join(bundledDir, f.file)).catch(() => null),
      sha256: (data) => createHash('sha256').update(data).digest('hex'),
    });
    this.dir = dir;
    this.bundledDir = bundledDir;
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
}

module.exports = { readerCount, Ocr, FILES, nodeWorkerFactory };
