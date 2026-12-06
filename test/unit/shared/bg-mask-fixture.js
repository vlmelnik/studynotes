'use strict';
// Deterministic synthetic inputs for the background-removal math
// (test/unit/shared/bg-mask.test.js). The golden digests in that test were
// produced from these inputs by the desktop implementation before its math
// moved to src/shared/bg-mask.js, so the shared module must reproduce them.

const crypto = require('crypto');

function lcg(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 0x100000000);
}

/** RGBA picture: orange disc with a dark rim on a vertical gradient, mild noise, some alpha. */
function scene(w, h, seed = 7) {
  const rnd = lcg(seed);
  const data = new Uint8Array(w * h * 4);
  const cx = w / 2, cy = h / 2, r = Math.min(w, h) * 0.3;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const t = y / h;
      let R = 225 - 40 * t, G = 230 - 30 * t, B = 240 - 10 * t;
      const dx = x - cx, dy = y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 < r * r) { R = 240 - 60 * t; G = 120; B = 30; }
      if (d2 < r * r && d2 > (r - 2) * (r - 2)) { R = G = B = 40; }
      const n = (rnd() - 0.5) * 16;
      data[p] = Math.max(0, Math.min(255, Math.round(R + n)));
      data[p + 1] = Math.max(0, Math.min(255, Math.round(G + n)));
      data[p + 2] = Math.max(0, Math.min(255, Math.round(B + n)));
      data[p + 3] = (x + y) % 11 === 0 ? 128 : 255;
    }
  }
  return data;
}

/** Fake sigmoid prediction S x S: a soft blob with values in roughly [0.01, 0.99]. */
function prediction(S, seed = 11) {
  const rnd = lcg(seed);
  const out = new Float32Array(S * S);
  const c = S / 2, r = S * 0.32;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const d = Math.sqrt((x - c) * (x - c) + (y - c) * (y - c));
      const v = 1 / (1 + Math.exp((d - r) / (S * 0.02)));
      out[y * S + x] = 0.01 + 0.98 * v + (rnd() - 0.5) * 0.01;
    }
  }
  return out;
}

const sha = (typed) => crypto.createHash('sha256').update(Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength)).digest('hex');

// [width, height, S]: box filter (down), bilinear (up) and mixed (one side up).
const TENSOR_CASES = [[37, 23, 16], [7, 5, 16], [40, 10, 16], [900, 640, 1024], [1500, 1100, 1024]];
// [S, width, height]
const MASK_CASES = [[16, 37, 23], [16, 5, 3], [1024, 900, 640], [1024, 1300, 700]];

module.exports = { scene, prediction, sha, TENSOR_CASES, MASK_CASES };
