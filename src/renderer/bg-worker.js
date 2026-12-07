// Browser worker for background removal in the web build (bundled to
// dist-web/bg-worker.js). Runs the bundled ISNet model with onnxruntime-web on
// the WebAssembly backend, single-threaded, with the same session options and
// the same pre/post-processing as the desktop (src/shared/bg-mask.js).
//
// The model (dist-web/models/) is fetched once, its size and SHA-256 checked,
// and the checked bytes are handed to the session (no second fetch).
// The page side is src/renderer/web-bgremove.js.

import * as ort from 'onnxruntime-web/wasm';
import bgMaskMod from '../shared/bg-mask.js';
import { fetchModelBytes } from './ocr-model-fetch.js';
import { cutOut, decodeBitmap, runSession, verifyModelBytes } from './bg-web.js';

const { BG_MODEL, SESSION_OPTIONS, DEFAULT_MAX_SIDE } = bgMaskMod;

// The runtime's WebAssembly binary sits next to this bundle (scripts/build.js).
// One thread: ORT's thread pool needs cross-origin isolation and would start
// this bundle again as its helper workers.
ort.env.wasm.wasmPaths = { wasm: new URL('ort/ort-wasm-simd-threaded.wasm', import.meta.url).href };
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;

let sessionPromise = null;
function loadSession() {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      // (the same reader as the web OCR models; a missing file fails the check)
      const url = new URL(`models/${BG_MODEL.file}`, import.meta.url).href;
      const bytes = await verifyModelBytes(await fetchModelBytes((u, init) => fetch(u, init), url, { timeoutMs: 120_000 }));
      return ort.InferenceSession.create(bytes, { ...SESSION_OPTIONS, executionProviders: ['wasm'] });
    })();
    sessionPromise.catch(() => { sessionPromise = null; }); // check again on the next request
  }
  return sessionPromise;
}

async function deflate(raw) {
  const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function removeBackground(bytes, opts = {}) {
  // Decode first so unreadable input fails without downloading the model.
  const { rgba, width, height } = await decodeBitmap(bytes, opts.maxSide || DEFAULT_MAX_SIDE);
  const session = await loadSession();
  return cutOut({
    rgba, width, height, deflate, refine: opts.refine,
    runModel: (input, dims) => runSession(session, ort.Tensor, input, dims),
  });
}

// One request at a time: the session is not re-entrant and memory stays bounded.
let queue = Promise.resolve();
self.onmessage = ({ data: { id, op, bytes, opts } }) => {
  queue = queue.then(async () => {
    try {
      if (op === 'warmup') { await loadSession(); self.postMessage({ id, result: true }); return; }
      if (op !== 'remove') throw new Error('unknown op ' + op);
      const png = await removeBackground(bytes, opts);
      const ab = png.buffer.byteLength === png.length ? png.buffer : png.slice().buffer;
      self.postMessage({ id, result: ab }, [ab]);
    } catch (error) {
      self.postMessage({ id, error: String((error && error.message) || error) });
    }
  });
};
