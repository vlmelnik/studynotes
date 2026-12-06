// Background removal in the web build: the steps around the runtime, kept
// free of browser-only APIs so they can be tested in Node. The worker
// (src/renderer/bg-worker.js) supplies onnxruntime-web, the image decoder and
// deflate; the math is src/shared/bg-mask.js, the same as on the desktop.

import bgMaskMod from '../shared/bg-mask.js';
import hashMod from '../shared/hash.js';

const { BG_MODEL, MODEL_SIZE, toInputTensor, predictionToAlpha, applyAlpha, pngScanlines, pngFile } = bgMaskMod;
const { sha256Hex } = hashMod;

/** Message of the error when the model file is missing or not the bundled one. */
export const BG_MODEL_ERROR = 'The background removal model is missing or damaged. Reinstall StudyNotes.';

const toHex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

/** SHA-256 with WebCrypto where it exists (secure contexts), else the shared JS digest. */
export async function webSha256(bytes) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (subtle) return toHex(await subtle.digest('SHA-256', bytes));
  return sha256Hex(bytes);
}

/**
 * The model bytes when their size and SHA-256 are the bundled model's,
 * otherwise a rejection with BG_MODEL_ERROR. The caller hands exactly these
 * bytes to the session, so what was checked is what runs.
 */
export async function verifyModelBytes(bytes, { model = BG_MODEL, sha256 = webSha256 } = {}) {
  if (!bytes || bytes.length !== model.size || (await sha256(bytes)) !== model.sha256) throw new Error(BG_MODEL_ERROR);
  return bytes;
}

/**
 * Cut the subject out of an RGBA picture.
 * @param {object} o
 * @param {Uint8Array|Uint8ClampedArray} o.rgba  width*height*4, non-premultiplied
 * @param {(input: Float32Array, dims: number[]) => Promise<Float32Array>} o.runModel  the model's sigmoid output (S*S)
 * @param {(raw: Uint8Array) => Promise<Uint8Array>} o.deflate  zlib-wrapped deflate
 * @returns {Promise<Uint8Array>} RGBA PNG, same size
 */
export async function cutOut({ rgba, width, height, runModel, deflate, refine }) {
  if (!(width > 0 && height > 0) || rgba.length < width * height * 4) throw new Error('bgremove: bad image size');
  const pred = await runModel(toInputTensor(rgba, width, height, MODEL_SIZE), [1, 3, MODEL_SIZE, MODEL_SIZE]);
  const alpha = predictionToAlpha(pred, MODEL_SIZE, width, height, { refine });
  const out = applyAlpha(rgba, alpha);
  return pngFile(width, height, await deflate(pngScanlines(out, width, height)));
}
