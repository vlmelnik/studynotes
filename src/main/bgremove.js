'use strict';
// Offline background removal ("Hintergrund entfernen").
//
// Model:   ISNet / DIS "isnet-general-use" (Apache-2.0, https://github.com/xuebinqin/DIS),
//          ONNX export from rembg (MIT), weights stored as per-channel int8 + DequantizeLinear
//          (assets/models/isnet-general-use-int8.onnx, ~45 MB). Runs in fp32 after load.
// Runtime: onnxruntime-node (MIT), CPU execution provider.
//
// The math around the model (input tensor, mask post-processing, compositing, PNG
// container) lives in src/shared/bg-mask.js and is shared with the web build
// (src/renderer/bg-worker.js, onnxruntime-web).
// Everything except decodeImage()/capSize() is pure Node (unit-testable without Electron).
// decodeImage() uses Electron's nativeImage when available (PNG + JPEG), else a built-in
// PNG decoder. Inference, mask resize, compositing and PNG encoding run in a worker thread.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const {
  BG_MODEL, MODEL_SIZE, DEFAULT_MAX_SIDE, SESSION_OPTIONS,
  capTarget, toInputTensor, predictionToAlpha, applyAlpha, pngScanlines, pngFile,
} = require('../shared/bg-mask');

const MODEL_FILE = BG_MODEL.file;

let ort = null;
let sessionPromise = null;
let queue = Promise.resolve();     // serialise inference: one run at a time

function modelPath() {
  if (process.env.STUDYNOTES_BG_MODEL) return process.env.STUDYNOTES_BG_MODEL;
  const p = path.join(__dirname, '..', '..', 'assets', 'models', MODEL_FILE);
  // Packaged app: the model is asarUnpack'ed; native code / workers read it from disk.
  const unpacked = p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  if (unpacked !== p && fs.existsSync(unpacked)) return unpacked;
  return p;
}

// In-thread session (used inside the worker, or directly via computeMask()).
function loadSession(file) {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      if (!ort) {
        try {
          ort = require('onnxruntime-node');
        } catch (e) {
          // On Windows onnxruntime.dll needs the MSVC runtime (MSVCP140.dll, VCRUNTIME140(_1).dll,
          // MSVCP140_ATOMIC_WAIT.dll) — normally present via the VC++ 2015-2022 Redistributable.
          if (process.platform === 'win32') e.message += ' (is the Microsoft Visual C++ 2015-2022 Redistributable x64 installed?)';
          throw e;
        }
      }
      const bytes = await fs.promises.readFile(file || modelPath());
      return ort.InferenceSession.create(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length), {
        ...SESSION_OPTIONS, // graph optimisation + int8 weights dequantised once at load
        executionProviders: ['cpu'],
        // Inside Electron, ORT's CPU arena / memory-pattern planner leads to a hard crash
        // (SIGTRAP, PartitionAlloc) on the 2nd run once V8 GCs. Plain malloc per run is
        // just as fast for this model and stable.
        enableCpuMemArena: false,
        enableMemPattern: false,
      });
    })();
    sessionPromise.catch(() => { sessionPromise = null; }); // allow retry after a failure
  }
  return sessionPromise;
}

// ------------------------------------------------------------- worker thread
// onnxruntime-node's session.run() is synchronous (≈2 s), so it must not run on the
// Electron main thread. All heavy work happens in one persistent worker thread.

let worker = null;
let nextId = 1;
const pending = new Map();

function getWorker() {
  if (worker) return worker;
  const w = new Worker(__filename, { workerData: { bgremoveWorker: true, modelPath: modelPath() } });
  worker = w;
  w.unref();
  w.on('message', (msg) => {
    const job = pending.get(msg.id);
    if (!job) return;
    pending.delete(msg.id);
    if (pending.size === 0) w.unref();
    if (msg.error) job.reject(Object.assign(new Error(msg.error), { stack: msg.stack }));
    else job.resolve(msg.result);
  });
  const fail = (err) => {
    if (worker !== w) return; // already replaced (dispose)
    worker = null;
    for (const job of pending.values()) job.reject(err);
    pending.clear();
  };
  w.on('error', fail);
  w.on('exit', (code) => fail(new Error('bgremove worker exited with code ' + code)));
  return w;
}

function callWorker(op, args, transfer) {
  const w = getWorker();
  const id = nextId++;
  const entry = {};
  entry.promise = new Promise((resolve, reject) => {
    entry.resolve = resolve;
    entry.reject = reject;
  });
  pending.set(id, entry);
  w.ref();
  w.postMessage({ id, op, args }, transfer || []);
  return entry.promise;
}

if (!isMainThread && workerData && workerData.bgremoveWorker) {
  parentPort.on('message', async ({ id, op, args }) => {
    try {
      let result;
      if (op === 'warmup') { await loadSession(workerData.modelPath); result = true; }
      else if (op === 'rgbaToPng') {
        await loadSession(workerData.modelPath);
        const { data, width, height, opts } = args;
        const out = await removeBackgroundRGBAInThread({ data: Buffer.from(data.buffer, data.byteOffset, data.length), width, height }, opts);
        const png = encodePNG(out.data, out.width, out.height);
        const ab = png.buffer.slice(png.byteOffset, png.byteOffset + png.length);
        parentPort.postMessage({ id, result: ab }, [ab]);
        return;
      } else throw new Error('unknown op ' + op);
      parentPort.postMessage({ id, result });
    } catch (e) {
      parentPort.postMessage({ id, error: String(e && e.message || e), stack: e && e.stack });
    }
  });
}

/** Load the model once in the worker (cached). Safe to call repeatedly / concurrently. */
async function warmup() {
  await callWorker('warmup', {});
}

/** Terminate the worker (e.g. on app quit). The next call starts a new one. */
async function dispose() {
  if (!worker) return;
  // Let a running inference finish first (killing the thread inside native
  // onnxruntime code can crash the process on exit); give up after 8 s.
  if (pending.size) {
    await Promise.race([
      Promise.allSettled([...pending.values()].map((j) => j.promise).filter(Boolean)),
      new Promise((r) => setTimeout(r, 8000)),
    ]);
  }
  if (!worker) return;
  const w = worker;
  worker = null;
  for (const job of pending.values()) job.reject(new Error('bgremove: disposed'));
  pending.clear();
  await w.terminate();
}

// --------------------------------------------------------------------- core

/**
 * Run the model on an RGBA image and return the foreground alpha mask at full size.
 * @param {Uint8Array|Buffer} rgba  width*height*4 bytes, RGBA, non-premultiplied
 * @returns {Promise<Uint8Array>} width*height alpha values (0 = background, 255 = foreground)
 */
async function computeMask(rgba, width, height, opts = {}) {
  if (!(width > 0 && height > 0) || rgba.length < width * height * 4) throw new Error('bgremove: bad image size');
  const session = await loadSession();
  const input = toInputTensor(rgba, width, height, MODEL_SIZE);
  const outName = session.outputNames[0];
  const run = queue.then(async () => {
    const tensor = new ort.Tensor('float32', input, [1, 3, MODEL_SIZE, MODEL_SIZE]);
    try {
      return await session.run({ [session.inputNames[0]]: tensor }, [outName]);
    } finally {
      tensor.dispose?.();
    }
  });
  queue = run.catch(() => {});
  const result = await run;
  const pred = result[outName].data; // sigmoid output, 1x1x1024x1024
  return predictionToAlpha(pred, MODEL_SIZE, width, height, opts);
}

// Apply the mask in the current thread.
async function removeBackgroundRGBAInThread(img, opts = {}) {
  const { width, height } = img;
  const src = img.data;
  const alpha = await computeMask(src, width, height, opts);
  const data = applyAlpha(src, alpha, Buffer.allocUnsafe(width * height * 4)); // keeps existing transparency
  return { data, width, height };
}

/**
 * Remove the background of a raw RGBA image (runs in the worker thread).
 * @param {{data: Uint8Array|Buffer, width: number, height: number}} img RGBA, 8 bit, non-premultiplied
 * @param {{refine?: boolean}} [opts]
 * @returns {Promise<Buffer>} PNG (RGBA) with transparent background, same size as img
 */
async function removeBackgroundRGBA(img, opts = {}) {
  const { width, height } = img;
  if (!(width > 0 && height > 0) || img.data.length < width * height * 4) throw new Error('bgremove: bad image size');
  const copy = new Uint8Array(width * height * 4);
  copy.set(img.data.subarray(0, width * height * 4));
  const ab = await callWorker('rgbaToPng', { data: copy, width, height, opts: { refine: opts.refine } }, [copy.buffer]);
  return Buffer.from(ab);
}

/**
 * Remove the background of an encoded image.
 * @param {Buffer|Uint8Array} inputBytes PNG or JPEG (in Electron via nativeImage; PNG only in plain Node)
 * @param {{maxSide?: number, refine?: boolean}} [opts] maxSide: cap longest side (default 4096)
 * @returns {Promise<Buffer>} PNG (RGBA, 8 bit) with transparent background
 */
async function removeBackground(inputBytes, opts = {}) {
  let img = decodeImage(Buffer.from(inputBytes.buffer, inputBytes.byteOffset, inputBytes.length));
  img = capSize(img, opts.maxSide || DEFAULT_MAX_SIDE);
  return removeBackgroundRGBA(img, opts);
}

// ------------------------------------------------------------------ decoding

function isPNG(b) { return b.length > 8 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a; }

let electronNativeImage; // undefined = not looked up yet, null = not available
function getNativeImage() {
  if (electronNativeImage === undefined) {
    electronNativeImage = null;
    if (process.versions.electron) {
      try { electronNativeImage = require('electron').nativeImage || null; } catch { /* plain node */ }
    }
  }
  return electronNativeImage;
}

/** Decode PNG/JPEG to RGBA. Uses Electron nativeImage if available, else built-in PNG decoder. */
function decodeImage(buf) {
  const ni = getNativeImage();
  if (ni) {
    const im = ni.createFromBuffer(buf);
    if (!im.isEmpty()) {
      const { width, height } = im.getSize();
      return { data: bgraPremulToRGBA(im.toBitmap()), width, height };
    }
    if (!isPNG(buf)) throw new Error('bgremove: unsupported image format');
  }
  if (isPNG(buf)) return decodePNG(buf);
  throw new Error('bgremove: unsupported image format (PNG only outside Electron)');
}

// nativeImage.toBitmap() is Skia N32: BGRA, premultiplied alpha.
function bgraPremulToRGBA(bgra) {
  const out = Buffer.allocUnsafe(bgra.length);
  for (let p = 0; p < bgra.length; p += 4) {
    const a = bgra[p + 3];
    let r = bgra[p + 2], g = bgra[p + 1], b = bgra[p];
    if (a !== 255 && a !== 0) {
      r = Math.min(255, Math.round(r * 255 / a));
      g = Math.min(255, Math.round(g * 255 / a));
      b = Math.min(255, Math.round(b * 255 / a));
    }
    out[p] = r; out[p + 1] = g; out[p + 2] = b; out[p + 3] = a;
  }
  return out;
}

function capSize(img, maxSide) {
  const { width: w, height: h } = img;
  const target = capTarget(w, h, maxSide);
  if (!target) return img;
  const { width: nw, height: nh } = target;
  const ni = getNativeImage();
  if (ni) {
    // fast native resize; go through BGRA bitmap
    const src = img.data, bgra = Buffer.allocUnsafe(src.length);
    for (let p = 0; p < src.length; p += 4) {
      const a = src[p + 3];
      bgra[p] = src[p + 2] * a / 255 | 0; bgra[p + 1] = src[p + 1] * a / 255 | 0;
      bgra[p + 2] = src[p] * a / 255 | 0; bgra[p + 3] = a;
    }
    const r = ni.createFromBitmap(bgra, { width: w, height: h }).resize({ width: nw, height: nh, quality: 'best' });
    const sz = r.getSize();
    return { data: bgraPremulToRGBA(r.toBitmap()), width: sz.width, height: sz.height };
  }
  // pure-JS box downscale
  const data = Buffer.alloc(nw * nh * 4);
  const sx = w / nw, sy = h / nh;
  for (let ty = 0; ty < nh; ty++) {
    const y0 = Math.floor(ty * sy), y1 = Math.min(h, Math.max(y0 + 1, Math.floor((ty + 1) * sy)));
    for (let tx = 0; tx < nw; tx++) {
      const x0 = Math.floor(tx * sx), x1 = Math.min(w, Math.max(x0 + 1, Math.floor((tx + 1) * sx)));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const p = (y * w + x) * 4; r += img.data[p]; g += img.data[p + 1]; b += img.data[p + 2]; a += img.data[p + 3]; n++;
      }
      const q = (ty * nw + tx) * 4;
      data[q] = r / n; data[q + 1] = g / n; data[q + 2] = b / n; data[q + 3] = a / n;
    }
  }
  return { data, width: nw, height: nh };
}

// Minimal PNG decoder: 8/16-bit, colour types 0/2/3/4/6, non-interlaced and Adam7.
function decodePNG(buf) {
  let pos = 8, width = 0, height = 0, depth = 0, ctype = 0, interlace = 0;
  let palette = null, trns = null;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8);
    const d = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { width = d.readUInt32BE(0); height = d.readUInt32BE(4); depth = d[8]; ctype = d[9]; interlace = d[12]; }
    else if (type === 'PLTE') palette = d;
    else if (type === 'tRNS') trns = d;
    else if (type === 'IDAT') idat.push(d);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const chans = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!chans || !width || !height) throw new Error('bgremove: invalid PNG');
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = Math.max(1, (chans * depth) >> 3);
  const out = Buffer.alloc(width * height * 4);
  const maxv = (1 << depth) - 1;
  let rp = 0;
  const passes = interlace
    ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]
    : [[0, 0, 1, 1]];
  for (const [ox, oy, dx, dy] of passes) {
    const pw = Math.ceil((width - ox) / dx), ph = Math.ceil((height - oy) / dy);
    if (pw <= 0 || ph <= 0) continue;
    const stride = Math.ceil((pw * chans * depth) / 8);
    let prev = Buffer.alloc(stride);
    for (let y = 0; y < ph; y++) {
      const f = raw[rp++];
      const line = Buffer.from(raw.subarray(rp, rp + stride)); rp += stride;
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
        let v = line[i];
        if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
        else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        line[i] = v & 255;
      }
      prev = line;
      const sample = (idx) => {
        if (depth === 8) return line[idx];
        if (depth === 16) return line[idx * 2];
        const bit = idx * depth; return (line[bit >> 3] >> (8 - depth - (bit & 7))) & maxv;
      };
      const scale8 = (v) => depth >= 8 ? v : Math.round(v * 255 / maxv);
      for (let x = 0; x < pw; x++) {
        const o = (((oy + y * dy) * width) + ox + x * dx) * 4, s = x * chans;
        let r, g, b, a = 255;
        if (ctype === 3) {
          const i = sample(s); r = palette[i * 3]; g = palette[i * 3 + 1]; b = palette[i * 3 + 2];
          if (trns && i < trns.length) a = trns[i];
        } else if (ctype === 0 || ctype === 4) {
          r = g = b = scale8(sample(s));
          if (ctype === 4) a = scale8(sample(s + 1));
          else if (trns && depth <= 8 && sample(s) === trns.readUInt16BE(0)) a = 0;
        } else {
          r = sample(s); g = sample(s + 1); b = sample(s + 2);
          if (ctype === 6) a = sample(s + 3);
        }
        out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = a;
      }
    }
  }
  return { data: out, width, height };
}

// ------------------------------------------------------------------ encoding

/** Encode RGBA (8 bit, non-premultiplied) as PNG. */
function encodePNG(rgba, width, height) {
  const png = pngFile(width, height, zlib.deflateSync(pngScanlines(rgba, width, height), { level: 6 }));
  return Buffer.from(png.buffer, png.byteOffset, png.length);
}

module.exports = {
  removeBackground,
  removeBackgroundRGBA,
  warmup,
  dispose,
  computeMask, // in-thread (blocks ~2 s): only for tests / worker use
  decodeImage,
  decodePNG,
  encodePNG,
  MODEL_FILE,
  _modelPath: modelPath,
};
