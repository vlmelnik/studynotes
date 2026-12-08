// Silero VAD helpers around onnxruntime-web, kept free of browser-only APIs
// so they can be unit-tested in Node (mirroring src/renderer/bg-web.js).

import sileroMod from '../shared/vad-silero.js';
import { webSha256 } from './ocr-model-fetch.js';

const { SILERO_VAD_MODEL, FRAME_SAMPLES } = sileroMod;

export { webSha256 };

/** Message of the error when the VAD model file is missing or not the pinned one. */
export const VAD_MODEL_ERROR = 'The Silero VAD model is missing or damaged.';

/**
 * Verify the downloaded/bundled model bytes match the pinned size and SHA-256
 * before handing those exact bytes to onnxruntime-web.
 */
export async function verifyVadModelBytes(bytes, { model = SILERO_VAD_MODEL, sha256 = webSha256 } = {}) {
  if (!bytes || bytes.length !== model.size || (await sha256(bytes)) !== model.sha256) {
    throw new Error(VAD_MODEL_ERROR);
  }
  return bytes;
}

/**
 * Score a contiguous buffer containing an exact multiple of 512-sample blocks
 * and return a Float32Array of one speech probability per block.
 */
export async function scoreBlocks(runner, samples) {
  if (!(samples instanceof Float32Array) || samples.length % FRAME_SAMPLES !== 0) {
    throw new Error(`Expected Float32Array with length multiple of ${FRAME_SAMPLES}`);
  }
  const count = samples.length / FRAME_SAMPLES;
  const probs = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    probs[i] = await runner.score(samples.subarray(i * FRAME_SAMPLES, (i + 1) * FRAME_SAMPLES));
  }
  return probs;
}
