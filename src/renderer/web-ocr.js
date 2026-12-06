// Text recognition for the web / Android build: the same pool as the desktop
// (src/shared/ocr-pool.js) with tesseract.js' browser workers. The model
// files are the ones the desktop bundles (assets/ocr, copied to dist-web/ocr
// by `npm run build:web`) and pass the same size and SHA-256 check before a
// reader is started; the reader then loads them from that URL, as the desktop
// reader loads them from the checked folder.

import ocrPoolMod from '../shared/ocr-pool.js';
import hashMod from '../shared/hash.js';
import ocrErrorsMod from '../shared/ocr-errors.js';

const { OcrPool, readerCount } = ocrPoolMod;
const { sha256Hex } = hashMod;
const { OCR_DATA_ERROR } = ocrErrorsMod;

const toHex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

/** SHA-256 with WebCrypto where the page has it (secure contexts), else the shared JS digest. */
export async function webSha256(bytes) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (subtle) return toHex(await subtle.digest('SHA-256', bytes));
  return sha256Hex(bytes);
}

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
 * script and the WebAssembly cores are served from `<base>tesseract/`, the
 * models from `<base>ocr/`.
 */
export function browserWorkerFactory({ base, loadTesseract = () => import('tesseract.js') } = {}) {
  const workerPath = new URL('tesseract/worker.min.js', base).href;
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
  fetchImpl = (url) => globalThis.fetch(url),
  max = webReaderCount(),
  createWorker = browserWorkerFactory({ base }),
  clock,
} = {}) {
  return new OcrPool({
    max,
    clock,
    createWorker,
    readModel: async (f) => {
      const res = await fetchImpl(new URL(`ocr/${f.file}`, base).href);
      return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
    },
    sha256: webSha256,
  });
}
