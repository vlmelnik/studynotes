// Background removal in the web build: the steps around the runtime, kept
// free of browser-only APIs so they can be tested in Node. The worker
// (src/renderer/bg-worker.js) supplies onnxruntime-web, the image decoder and
// deflate; the math is src/shared/bg-mask.js, the same as on the desktop.

import bgMaskMod from '../shared/bg-mask.js';
import { webSha256 } from './ocr-model-fetch.js';

const { BG_MODEL, MODEL_SIZE, DEFAULT_MAX_SIDE, capTarget, toInputTensor, predictionToAlpha, applyAlpha, pngScanlines, pngFile } = bgMaskMod;

export { webSha256 };

/** Message of the error when the model file is missing or not the bundled one. */
export const BG_MODEL_ERROR = 'The background removal model is missing or damaged. Reinstall StudyNotes.';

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
 * PNG / JPEG / WebP ... to non-premultiplied RGBA, the longest side capped
 * like the desktop. Always closes every created ImageBitmap.
 */
export async function decodeBitmap(bytes, maxSide = DEFAULT_MAX_SIDE, {
  createImageBitmap: createBmp = globalThis.createImageBitmap,
  OffscreenCanvas: Canvas = globalThis.OffscreenCanvas,
  Blob: BlobCtor = globalThis.Blob,
} = {}) {
  const blob = new BlobCtor([bytes]);
  const opts = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
  let bmp = await createBmp(blob, opts);
  try {
    const target = capTarget(bmp.width, bmp.height, maxSide);
    if (target) {
      bmp.close();
      bmp = null;
      bmp = await createBmp(blob, { ...opts, resizeWidth: target.width, resizeHeight: target.height, resizeQuality: 'high' });
    }
    const { width, height } = bmp;
    const ctx = new Canvas(width, height).getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('bgremove: could not create 2D canvas context');
    ctx.drawImage(bmp, 0, 0);
    return { rgba: ctx.getImageData(0, 0, width, height).data, width, height };
  } finally {
    bmp?.close();
  }
}

/**
 * Run one inference fetching only the primary output (output_image) so unused
 * side-outputs are not materialised, and dispose the input tensor afterwards.
 */
export async function runSession(session, Tensor, input, dims) {
  const outName = session.outputNames[0];
  const tensor = new Tensor('float32', input, dims);
  try {
    const result = await session.run({ [session.inputNames[0]]: tensor }, [outName]);
    return result[outName].data; // sigmoid output, 1x1x1024x1024
  } finally {
    tensor.dispose?.();
  }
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
