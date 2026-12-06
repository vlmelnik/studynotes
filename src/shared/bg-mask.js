'use strict';
// Background removal math shared by the desktop (src/main/bgremove.js,
// onnxruntime-node in a worker thread) and the web build
// (src/renderer/bg-worker.js, onnxruntime-web in a browser worker). Both run
// these exact functions around the model, so the same picture gives the same
// input tensor and the same mask post-processing on every platform.
//
// Model: ISNet / DIS "isnet-general-use" (Apache-2.0), ONNX export from rembg
// (MIT), weights stored as per-channel int8 + DequantizeLinear. Pure JS, no
// Node or browser APIs.

/** The bundled model file (assets/models/, copied to dist-web/models/ for the web build). */
const BG_MODEL = Object.freeze({
  file: 'isnet-general-use-int8.onnx',
  size: 46732529,
  sha256: '7c3eeb1f367da682a4498c1277740fb5e50459f93c3610657a282d7f9bdfd74c',
});

const MODEL_SIZE = 1024;           // ISNet input is fixed 1x3x1024x1024
const MEAN = [0.5, 0.5, 0.5];      // rembg "isnet-general-use" normalisation
const STD = [1.0, 1.0, 1.0];
const DEFAULT_MAX_SIDE = 4096;     // output/working resolution cap (longest side)

/**
 * Session options both runtimes use. The weights are int8 + DequantizeLinear;
 * disabling QDQ fusion lets the constant folder dequantise them once at load,
 * so inference runs in plain fp32 (the same arithmetic on desktop and web).
 */
const SESSION_OPTIONS = Object.freeze({
  graphOptimizationLevel: 'all',
  extra: { session: { disable_quant_qdq: '1' } },
});

/** Target size when the longest side exceeds maxSide, else null. */
function capTarget(w, h, maxSide = DEFAULT_MAX_SIDE) {
  const s = Math.max(w, h);
  if (s <= maxSide) return null;
  const k = maxSide / s;
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

/**
 * Resize RGBA (Uint8) to a CHW float tensor of size S x S, area-averaging when
 * downscaling, bilinear when upscaling. Normalises like rembg: x / max(x),
 * then (x - mean) / std.
 */
function toInputTensor(rgba, w, h, S = MODEL_SIZE) {
  const plane = S * S;
  const out = new Float32Array(3 * plane);
  const sx = w / S, sy = h / S;
  let maxV = 0;
  if (sx >= 1 && sy >= 1) {
    // box filter over the source footprint of each target pixel
    for (let ty = 0; ty < S; ty++) {
      const y0 = ty * sy, y1 = y0 + sy;
      const iy0 = Math.floor(y0), iy1 = Math.min(h, Math.ceil(y1));
      for (let tx = 0; tx < S; tx++) {
        const x0 = tx * sx, x1 = x0 + sx;
        const ix0 = Math.floor(x0), ix1 = Math.min(w, Math.ceil(x1));
        let r = 0, g = 0, b = 0, wsum = 0;
        for (let y = iy0; y < iy1; y++) {
          const wy = Math.min(y + 1, y1) - Math.max(y, y0);
          let row = (y * w + ix0) * 4;
          for (let x = ix0; x < ix1; x++, row += 4) {
            const wt = wy * (Math.min(x + 1, x1) - Math.max(x, x0));
            r += rgba[row] * wt; g += rgba[row + 1] * wt; b += rgba[row + 2] * wt; wsum += wt;
          }
        }
        const i = ty * S + tx;
        r /= wsum; g /= wsum; b /= wsum;
        out[i] = r; out[plane + i] = g; out[2 * plane + i] = b;
        if (r > maxV) maxV = r; if (g > maxV) maxV = g; if (b > maxV) maxV = b;
      }
    }
  } else {
    for (let ty = 0; ty < S; ty++) {
      const fy = Math.min(h - 1, Math.max(0, (ty + 0.5) * sy - 0.5));
      const y0 = Math.floor(fy), y1 = Math.min(h - 1, y0 + 1), dy = fy - y0;
      for (let tx = 0; tx < S; tx++) {
        const fx = Math.min(w - 1, Math.max(0, (tx + 0.5) * sx - 0.5));
        const x0 = Math.floor(fx), x1 = Math.min(w - 1, x0 + 1), dx = fx - x0;
        const a = (y0 * w + x0) * 4, b2 = (y0 * w + x1) * 4, c = (y1 * w + x0) * 4, d = (y1 * w + x1) * 4;
        const i = ty * S + tx;
        for (let ch = 0; ch < 3; ch++) {
          const v = (rgba[a + ch] * (1 - dx) + rgba[b2 + ch] * dx) * (1 - dy) +
                    (rgba[c + ch] * (1 - dx) + rgba[d + ch] * dx) * dy;
          out[ch * plane + i] = v;
          if (v > maxV) maxV = v;
        }
      }
    }
  }
  const inv = 1 / Math.max(maxV, 1e-6);
  for (let ch = 0; ch < 3; ch++) {
    const m = MEAN[ch], s = STD[ch], o = ch * plane;
    for (let i = 0; i < plane; i++) out[o + i] = (out[o + i] * inv - m) / s;
  }
  return out;
}

/** Bilinear resize of a single-channel float mask (S x S) to w x h, mapping [lo, hi] to alpha 0..255. */
function resizeMask(mask, S, w, h, lo, hi) {
  const alpha = new Uint8Array(w * h);
  const sx = S / w, sy = S / h;
  const span = Math.max(hi - lo, 1e-6);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(S - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(S - 1, y0 + 1), dy = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(S - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(S - 1, x0 + 1), dx = fx - x0;
      const v = (mask[y0 * S + x0] * (1 - dx) + mask[y0 * S + x1] * dx) * (1 - dy) +
                (mask[y1 * S + x0] * (1 - dx) + mask[y1 * S + x1] * dx) * dy;
      let a = (v - lo) / span;
      a = a <= 0 ? 0 : a >= 1 ? 1 : a;
      alpha[y * w + x] = Math.round(a * 255);
    }
  }
  return alpha;
}

/**
 * Model output (sigmoid, S x S) to a full-size alpha mask. rembg-style min/max
 * normalisation; with `refine` (default) a light clamp of the extremes removes
 * faint haze in the background and pins solid foreground to 255.
 */
function predictionToAlpha(pred, S, w, h, opts = {}) {
  let mi = Infinity, ma = -Infinity;
  for (let i = 0; i < pred.length; i++) { const v = pred[i]; if (v < mi) mi = v; if (v > ma) ma = v; }
  const refine = opts.refine !== false;
  const lo = refine ? 0.04 : 0, hi = refine ? 0.96 : 1;
  const span = Math.max(ma - mi, 1e-6);
  return resizeMask(pred, S, w, h, mi + lo * span, mi + hi * span);
}

/**
 * Cut out: RGBA (non-premultiplied) with the mask applied, existing
 * transparency kept, fully transparent pixels zeroed.
 */
function applyAlpha(src, alpha, out = new Uint8Array(alpha.length * 4)) {
  for (let i = 0, p = 0; i < alpha.length; i++, p += 4) {
    const a = (alpha[i] * src[p + 3] + 127) / 255 | 0;
    if (a === 0) { out[p] = out[p + 1] = out[p + 2] = out[p + 3] = 0; continue; }
    out[p] = src[p]; out[p + 1] = src[p + 1]; out[p + 2] = src[p + 2]; out[p + 3] = a;
  }
  return out;
}

// ------------------------------------------------------------------ PNG
// The caller supplies zlib deflate (Node: zlib.deflateSync level 6; browser:
// CompressionStream('deflate')); everything else is shared.

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return t;
})();
function crc32(b, c = -1) { for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 255] ^ (c >>> 8); return c; }

/** PNG scanlines of an RGBA image with filter "Up" (compresses photos better than "None", cheap). */
function pngScanlines(rgba, width, height) {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (stride + 1), s = y * stride;
    raw[o] = 2;
    if (y === 0) raw.set(rgba.subarray(s, s + stride), o + 1);
    else for (let i = 0; i < stride; i++) raw[o + 1 + i] = (rgba[s + i] - rgba[s - stride + i]) & 255;
  }
  return raw;
}

/** A complete 8-bit RGBA PNG around already deflated scanlines. */
function pngFile(width, height, idat) {
  const chunks = [];
  const chunk = (type, data) => {
    const head = new Uint8Array(8);
    const dv = new DataView(head.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) head[4 + i] = type.charCodeAt(i);
    const crc = new Uint8Array(4);
    new DataView(crc.buffer).setUint32(0, (crc32(data, crc32(head.subarray(4))) ^ -1) >>> 0);
    chunks.push(head, data, crc);
  };
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width); dv.setUint32(4, height);
  ihdr[8] = 8; ihdr[9] = 6;
  chunks.push(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a));
  chunk('IHDR', ihdr);
  chunk('IDAT', idat);
  chunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

module.exports = {
  BG_MODEL,
  MODEL_SIZE,
  MEAN,
  STD,
  DEFAULT_MAX_SIDE,
  SESSION_OPTIONS,
  capTarget,
  toInputTensor,
  resizeMask,
  predictionToAlpha,
  applyAlpha,
  pngScanlines,
  pngFile,
};
