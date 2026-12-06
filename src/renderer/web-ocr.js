// Text recognition for the web / Android build: the same pool as the desktop
// (src/shared/ocr-pool.js) with tesseract.js' browser workers. The model
// files are the ones the desktop bundles (assets/ocr, copied to dist-web/ocr
// by `npm run build:web`). The page checks their size and SHA-256 before a
// reader starts, and the reader checks the bytes it fetches once more before
// Tesseract loads them (src/renderer/ocr-worker.js).

import ocrPoolMod from '../shared/ocr-pool.js';
import ocrErrorsMod from '../shared/ocr-errors.js';
import { webSha256, fetchModelBytes } from './ocr-model-fetch.js';

const { OcrPool, readerCount } = ocrPoolMod;
const { OCR_DATA_ERROR } = ocrErrorsMod;

export { webSha256 };

/** How long the page waits for one model file before checking again later. */
const MODEL_READ_TIMEOUT_MS = 20_000;

/**
 * Readers for this device. Browsers do not tell the free memory: half of the
 * device memory they report (rounded, at most 8 GB; 4 GB when unknown)
 * stands in for it.
 */
export function webReaderCount(nav = globalThis.navigator) {
  const cores = (nav && nav.hardwareConcurrency) || 2;
  const memoryGb = (nav && nav.deviceMemory) || 4;
  return readerCount(cores, memoryGb * 1e9 * 0.5);
}

/**
 * Worker factory: one tesseract.js browser worker per reader. The worker
 * script (ocr-worker.js, which loads tesseract.js' worker.min.js) and the
 * WebAssembly cores are served from `<base>tesseract/`, the models from
 * `<base>ocr/`.
 */
export function browserWorkerFactory({ base, loadTesseract = () => import('tesseract.js') } = {}) {
  const workerPath = new URL('tesseract/ocr-worker.js', base).href;
  const corePath = new URL('tesseract/', base).href;
  const langPath = new URL('ocr/', base).href;
  return (use, { fail }) => {
    let thread = null;
    let killed = false;
    const ready = (async () => {
      const mod = await loadTesseract();
      const { createWorker } = mod.createWorker ? mod : mod.default;
      if (killed) throw new Error('OCR reader ended before it started');
      // tesseract.js creates its Worker synchronously inside createWorker(),
      // but can leave the returned promise pending after a language error:
      // keep a handle on the thread so a failed start can still end it.
      const Native = globalThis.Worker;
      globalThis.Worker = class extends Native {
        constructor(...args) { super(...args); thread = this; }
      };
      let pending;
      try {
        // (a plain worker URL, not a blob: the page's CSP does not apply to it)
        pending = createWorker(use, 1 /* LSTM */, {
          workerPath, corePath, langPath, workerBlobURL: false, cacheMethod: 'none', gzip: true,
          logger: () => {}, errorHandler: (cause) => fail(OCR_DATA_ERROR, cause),
        });
      } finally {
        globalThis.Worker = Native;
      }
      return pending;
    })();
    return {
      ready,
      kill: () => {
        killed = true;
        thread?.terminate();
        return thread ? Promise.resolve() : undefined;
      },
    };
  };
}

/** The pool for this page, reading models and workers next to the bundle. */
export function createWebOcr({
  base = new URL('./', import.meta.url),
  fetchImpl = (url, init) => globalThis.fetch(url, init),
  max = webReaderCount(),
  createWorker = browserWorkerFactory({ base }),
  clock,
} = {}) {
  return new OcrPool({
    max,
    clock,
    createWorker,
    readModel: (f) => fetchModelBytes(fetchImpl, new URL(`ocr/${f.file}`, base).href, { timeoutMs: MODEL_READ_TIMEOUT_MS, clock }),
    sha256: webSha256,
  });
}
