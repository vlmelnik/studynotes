// Browser worker for Silero VAD v5 (bundled to dist/vad-worker.js and
// dist-web/vad-worker.js). Runs the bundled silero_vad.onnx model with
// onnxruntime-web on the single-threaded WebAssembly CPU backend, so desktop,
// web and Android share one code path without per-frame IPC or blocking the UI.
//
// The model (models/silero_vad.onnx) is fetched once, its size and SHA-256 are
// verified against the pinned digest, and the verified bytes are handed directly
// to InferenceSession.create (no second fetch).

import * as ort from 'onnxruntime-web/wasm';
import sileroMod from '../shared/vad-silero.js';
import { fetchModelBytes } from './ocr-model-fetch.js';
import { scoreBlocks, verifyVadModelBytes } from './vad-web.js';

const { SILERO_VAD_MODEL, createSileroRunner } = sileroMod;

// Single-threaded WASM binary next to this worker bundle (scripts/build.js).
ort.env.wasm.wasmPaths = { wasm: new URL('ort/ort-wasm-simd-threaded.wasm', import.meta.url).href };
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;

let runtimePromise = null;
function loadRuntime() {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      const url = new URL(`models/${SILERO_VAD_MODEL.file}`, import.meta.url).href;
      const raw = await fetchModelBytes((u, init) => fetch(u, init), url, { timeoutMs: 30_000 });
      const bytes = await verifyVadModelBytes(raw);
      const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
      const runner = createSileroRunner({ session, Tensor: ort.Tensor });
      return { session, runner };
    })();
    runtimePromise.catch(() => { runtimePromise = null; });
  }
  return runtimePromise;
}

// One request at a time: Silero's RNN state is strictly sequential per audio stream.
let queue = Promise.resolve();
self.onmessage = ({ data: { id, op, samples } }) => {
  queue = queue.then(async () => {
    try {
      if (op === 'init') {
        const { runner } = await loadRuntime();
        runner.reset();
        self.postMessage({ id, result: true });
        return;
      }
      if (op === 'reset') {
        const { runner } = await loadRuntime();
        runner.reset();
        self.postMessage({ id, result: true });
        return;
      }
      if (op === 'score') {
        const { runner } = await loadRuntime();
        const probs = await scoreBlocks(runner, samples);
        self.postMessage({ id, result: probs }, [probs.buffer]);
        return;
      }
      if (op === 'dispose') {
        const rt = runtimePromise ? await runtimePromise.catch(() => null) : null;
        runtimePromise = null;
        rt?.runner?.dispose?.();
        await rt?.session?.release?.().catch(() => {});
        self.postMessage({ id, result: true });
        return;
      }
      throw new Error('unknown op ' + op);
    } catch (error) {
      self.postMessage({ id, error: String((error && error.message) || error) });
    }
  });
};
