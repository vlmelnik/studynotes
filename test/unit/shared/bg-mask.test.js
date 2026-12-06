'use strict';
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const bm = require('../../../src/shared/bg-mask');
const fx = require('./bg-mask-fixture');

// Digests of the desktop implementation (src/main/bgremove.js) before its math
// moved to src/shared/bg-mask.js, for the fixture inputs in bg-mask-fixture.js.
const GOLDEN_TENSOR = {
  '37x23@16': '92f694f2d1990bd555c93a829bbf8b5d64763c6b56bb248ceaedb4a52422b5f1',
  '7x5@16': '009af46814ba21ae2c26d068756c9faad4aaf4f95aef1042fd8431450962ec9b',
  '40x10@16': 'a187db7c9508fea431cc6f5b39e60b5306483c2a25600100a9488e2658de5201',
  '900x640@1024': '0f47005e11efb03e724f4e8347e5126d2971184261a76d618f72c58ec8559f9a',
  '1500x1100@1024': '36eb55627f3636fa13e130edbc41852ad9cacba434cf38f2e8a77b83415e49b6',
};
const GOLDEN_MASK = {
  '16->37x23': 'c8912af1792ff6ef4a21446b00e5e8f93c098203bf83c11060b16a0cee93e7ae',
  '16->5x3': '7f62365c6423c7ef8f01313e3aa35a5521f16a30c3eb50c02af7f283c39bf323',
  '1024->900x640': '1724b10fa5a81c1c8139de83268a17df48779fd2fa4eeb33a11123926d608ef2',
  '1024->1300x700': 'a2b92054ea90763244813275c03b488c96b1ca146b64ca42a485b731d9a4ac9d',
};

test('input tensor matches the previous desktop implementation (box, bilinear, mixed)', () => {
  for (const [w, h, S] of fx.TENSOR_CASES) {
    assert.strictEqual(fx.sha(bm.toInputTensor(fx.scene(w, h), w, h, S)), GOLDEN_TENSOR[`${w}x${h}@${S}`], `${w}x${h}@${S}`);
  }
});

test('mask resize matches the previous desktop implementation', () => {
  for (const [S, w, h] of fx.MASK_CASES) {
    assert.strictEqual(fx.sha(bm.resizeMask(fx.prediction(S), S, w, h, 0.1, 0.9)), GOLDEN_MASK[`${S}->${w}x${h}`], `${S}->${w}x${h}`);
  }
});

test('input tensor: normalised by the brightest channel value, CHW order', () => {
  // 2x2 picture, no resize: R plane, G plane, B plane; max value 200 -> 1.0
  const rgba = Uint8Array.from([200, 0, 0, 255, 0, 100, 0, 255, 0, 0, 50, 255, 100, 100, 100, 255]);
  const t = bm.toInputTensor(rgba, 2, 2, 2);
  const want = [200, 0, 0, 100, 0, 100, 0, 100, 0, 0, 50, 100].map((v) => v / 200 - 0.5);
  assert.deepStrictEqual([...t].map((v) => +v.toFixed(6)), want.map((v) => +v.toFixed(6)));
});

test('input tensor: a flat picture stays flat at any scale', () => {
  for (const [w, h] of [[64, 48], [5, 9], [3, 40]]) {
    const rgba = new Uint8Array(w * h * 4);
    for (let p = 0; p < rgba.length; p += 4) { rgba[p] = 100; rgba[p + 1] = 50; rgba[p + 2] = 25; rgba[p + 3] = 255; }
    const t = bm.toInputTensor(rgba, w, h, 16);
    const plane = 256;
    for (let i = 0; i < plane; i++) {
      assert.ok(Math.abs(t[i] - 0.5) < 1e-6 && Math.abs(t[plane + i]) < 1e-6 && Math.abs(t[2 * plane + i] + 0.25) < 1e-6, `${w}x${h} @${i}`);
    }
  }
});

test('prediction to alpha: min/max normalised, refine clamps the extremes', () => {
  const S = 4;
  const pred = Float32Array.from({ length: 16 }, (_, i) => 0.2 + 0.6 * (i / 15));
  const plain = bm.predictionToAlpha(pred, S, S, S, { refine: false });
  assert.strictEqual(plain[0], 0);
  assert.strictEqual(plain[15], 255);
  assert.strictEqual(plain[7], Math.round((7 / 15) * 255));
  const refined = bm.predictionToAlpha(pred, S, S, S);
  assert.strictEqual(refined[0], 0);
  assert.strictEqual(refined[15], 255);
  // inside the clamp band the ramp is steeper than without refinement
  assert.ok(refined[3] < plain[3] && refined[12] > plain[12]);
  // a constant prediction does not divide by zero
  const flat = bm.predictionToAlpha(new Float32Array(16).fill(0.5), S, 2, 2);
  assert.deepStrictEqual([...flat], [0, 0, 0, 0]);
});

test('cut-out on a synthetic picture: background corners clear, subject kept with its colours', () => {
  const w = 60, h = 40, S = 32;
  const src = fx.scene(w, h);
  // "model output": 1 inside the disc of the scene, 0 outside
  const pred = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const dx = (x + 0.5) * w / S - w / 2, dy = (y + 0.5) * h / S - h / 2;
    pred[y * S + x] = dx * dx + dy * dy < (h * 0.3) ** 2 ? 0.99 : 0.01;
  }
  const alpha = bm.predictionToAlpha(pred, S, w, h);
  const out = bm.applyAlpha(src, alpha);
  const at = (x, y) => out.subarray((y * w + x) * 4, (y * w + x) * 4 + 4);
  for (const [x, y] of [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]]) assert.deepStrictEqual([...at(x, y)], [0, 0, 0, 0], `corner ${x},${y}`);
  const c = ((h / 2) * w + w / 2) * 4;
  assert.deepStrictEqual([...at(w / 2, h / 2)].slice(0, 3), [...src.subarray(c, c + 3)]);
  assert.strictEqual(at(w / 2, h / 2)[3], src[c + 3]);
});

test('applyAlpha keeps existing transparency', () => {
  const src = Uint8Array.from([10, 20, 30, 128, 40, 50, 60, 0, 70, 80, 90, 255]);
  const out = bm.applyAlpha(src, Uint8Array.from([255, 255, 128]));
  assert.deepStrictEqual([...out], [10, 20, 30, 128, 0, 0, 0, 0, 70, 80, 90, 128]);
});

test('capTarget keeps the aspect ratio and only shrinks', () => {
  assert.strictEqual(bm.capTarget(4096, 100), null);
  assert.deepStrictEqual(bm.capTarget(8192, 3000), { width: 4096, height: 1500 });
  assert.deepStrictEqual(bm.capTarget(10, 100000, 4096), { width: 1, height: 4096 });
});

test('PNG container: valid chunks, scanlines round trip through inflate', () => {
  const w = 5, h = 3;
  const rgba = fx.scene(w, h);
  const raw = bm.pngScanlines(rgba, w, h);
  const png = Buffer.from(bm.pngFile(w, h, zlib.deflateSync(raw)));
  assert.deepStrictEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.strictEqual(png.toString('latin1', 12, 16), 'IHDR');
  assert.deepStrictEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[24], png[25]], [w, h, 8, 6]);
  // undo the "Up" filter
  const back = zlib.inflateSync(png.subarray(33 + 8, png.length - 12 - 4));
  const stride = w * 4, img = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    assert.strictEqual(back[y * (stride + 1)], 2);
    for (let i = 0; i < stride; i++) img[y * stride + i] = (back[y * (stride + 1) + 1 + i] + (y ? img[(y - 1) * stride + i] : 0)) & 255;
  }
  assert.deepStrictEqual(img, rgba);
  // CRC of IEND is the well-known constant
  assert.strictEqual(png.readUInt32BE(png.length - 4), 0xae426082);
});

test('the model record matches the bundled file name', () => {
  assert.strictEqual(bm.BG_MODEL.file, 'isnet-general-use-int8.onnx');
  assert.match(bm.BG_MODEL.sha256, /^[0-9a-f]{64}$/);
});
