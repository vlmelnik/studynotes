// Reading the OCR model files in the web build, in the page and in the
// recognition worker (src/renderer/ocr-worker.js). Small on purpose: the
// worker bundle includes this file but not tesseract.js' page code.

import hashMod from '../shared/hash.js';
import ocrErrorsMod from '../shared/ocr-errors.js';

const { sha256Hex } = hashMod;
const { OCR_DATA_ERROR } = ocrErrorsMod;

const toHex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

/** SHA-256 with WebCrypto where it exists (secure contexts), else the shared JS digest. */
export async function webSha256(bytes) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (subtle) return toHex(await subtle.digest('SHA-256', bytes));
  return sha256Hex(bytes);
}

const realClock = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

/**
 * The bytes at `url`, or null when the file is not there (404/410). Rejects
 * when the request or its body does not finish within `timeoutMs` or fails
 * otherwise: the caller checks again later instead of calling it missing.
 */
export async function fetchModelBytes(fetchImpl, url, { timeoutMs = 20_000, clock = realClock } = {}) {
  const ctl = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = clock.setTimeout(() => {
      const err = new Error(`Reading ${url} took longer than ${timeoutMs} ms`);
      ctl.abort(err);
      reject(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([deadline, (async () => {
      const res = await fetchImpl(url, { signal: ctl.signal });
      if (res.status === 404 || res.status === 410) return null;
      if (!res.ok) throw new Error(`Reading ${url} failed (HTTP ${res.status})`);
      return new Uint8Array(await res.arrayBuffer());
    })()]);
  } finally {
    clock.clearTimeout(timer);
  }
}

/**
 * A fetch for the recognition worker: a model file reaches Tesseract only
 * when its bytes have the expected size and SHA-256 (the same check the page
 * made). A changed file rejects with OCR_DATA_ERROR, so the language does not
 * load; other requests pass through unchanged.
 */
export function verifyingFetch(fetchImpl, models, { sha256 = webSha256 } = {}) {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    const name = decodeURIComponent(new URL(url, 'http://x/').pathname.split('/').pop());
    const model = models.find((m) => m.file === name);
    const res = await fetchImpl(input, init);
    if (!model || !res.ok) return res;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length !== model.size || (await sha256(bytes)) !== model.sha256) throw new Error(OCR_DATA_ERROR);
    return new Response(bytes, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
  };
}
