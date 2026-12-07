'use strict';
// Web background removal around the runtime: the model check, the cut-out
// steps (same bytes as the desktop for the same model output), the page-side
// worker client and the api-local wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { createMemoryPlatform } = require('../../../src/platform/memory');
const bm = require('../../../src/shared/bg-mask');
const fx = require('../shared/bg-mask-fixture');

const loadBgWeb = () => import('../../../src/renderer/bg-web.js');
const loadClient = () => import('../../../src/renderer/web-bgremove.js');

test('verifyModelBytes passes the checked bytes through and refuses others', async () => {
  const { verifyModelBytes, webSha256, BG_MODEL_ERROR } = await loadBgWeb();
  const bytes = new Uint8Array([1, 2, 3, 4, 5]);
  const model = { size: 5, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
  assert.equal(await webSha256(bytes), model.sha256);
  assert.equal(await verifyModelBytes(bytes, { model }), bytes);
  const changed = Uint8Array.from(bytes); changed[2] ^= 1;
  await assert.rejects(verifyModelBytes(changed, { model }), { message: BG_MODEL_ERROR });
  await assert.rejects(verifyModelBytes(bytes.subarray(1), { model }), { message: BG_MODEL_ERROR });
  await assert.rejects(verifyModelBytes(null, { model }), { message: BG_MODEL_ERROR });
});

test('cutOut gives the desktop pipeline bytes for the same model output', async () => {
  const { cutOut } = await loadBgWeb();
  const bg = require('../../../src/main/bgremove');
  const w = 203, h = 97;
  const rgba = fx.scene(w, h, 3);
  const pred = fx.prediction(bm.MODEL_SIZE, 5);
  let seen;
  const png = await cutOut({
    rgba, width: w, height: h,
    runModel: async (input, dims) => { seen = { input, dims }; return pred; },
    deflate: async (raw) => zlib.deflateSync(raw, { level: 6 }),
  });
  assert.deepEqual(seen.dims, [1, 3, 1024, 1024]);
  assert.equal(fx.sha(seen.input), fx.sha(bm.toInputTensor(rgba, w, h)));
  const desktop = bg.encodePNG(bm.applyAlpha(rgba, bm.predictionToAlpha(pred, bm.MODEL_SIZE, w, h)), w, h);
  assert.ok(Buffer.from(png).equals(desktop));
  await assert.rejects(cutOut({ rgba, width: w, height: h + 1, runModel: async () => pred, deflate: async (r) => r }), /bad image size/);
});

test('runSession fetches only the first output and disposes the input tensor in finally', async () => {
  const { runSession } = await loadBgWeb();
  const created = [];
  class FakeTensor {
    constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; this.disposed = false; created.push(this); }
    dispose() { this.disposed = true; }
  }
  const pred = new Float32Array([0.25, 0.75]);
  let seenFetches = null;
  const session = {
    inputNames: ['input_image'],
    outputNames: ['output_image', 'side_1', 'side_2'],
    run: async (feeds, fetches) => {
      assert.equal(feeds.input_image.disposed, false, 'not disposed before run completes');
      seenFetches = fetches;
      return { output_image: { data: pred } };
    },
  };
  const out = await runSession(session, FakeTensor, new Float32Array([1, 2, 3]), [1, 3, 1, 1]);
  assert.equal(out, pred);
  assert.deepEqual(seenFetches, ['output_image']);
  assert.equal(created[0].disposed, true);

  const failing = {
    inputNames: ['input_image'],
    outputNames: ['output_image', 'side_1'],
    run: async () => { throw new Error('oom'); },
  };
  await assert.rejects(runSession(failing, FakeTensor, new Float32Array([1, 2, 3]), [1, 3, 1, 1]), /oom/);
  assert.equal(created[1].disposed, true, 'input tensor disposed even when run rejects');
});

test('decodeBitmap closes ImageBitmaps in finally and rejects a null 2D context', async () => {
  const { decodeBitmap } = await loadBgWeb();
  const makeBmp = (w, h, closed) => ({ width: w, height: h, close() { closed.push([w, h]); } });

  // Resize path: both original and resized bitmaps are closed.
  const closedResize = [];
  let calls = 0;
  const rgbaOut = new Uint8ClampedArray(4 * 2 * 4);
  const res = await decodeBitmap(new Uint8Array([1, 2, 3]), 4, {
    createImageBitmap: async (_blob, opts) => {
      calls++;
      return calls === 1 ? makeBmp(8, 4, closedResize) : makeBmp(opts.resizeWidth, opts.resizeHeight, closedResize);
    },
    OffscreenCanvas: class {
      constructor(w, h) { this.w = w; this.h = h; }
      getContext() { return { drawImage() {}, getImageData: () => ({ data: rgbaOut }) }; }
    },
  });
  assert.equal(res.width, 4);
  assert.equal(res.height, 2);
  assert.equal(res.rgba, rgbaOut);
  assert.deepEqual(closedResize, [[8, 4], [4, 2]]);

  // Null 2D context throws a clear error and still closes the bitmap.
  const closedNull = [];
  await assert.rejects(decodeBitmap(new Uint8Array([1]), 100, {
    createImageBitmap: async () => makeBmp(10, 10, closedNull),
    OffscreenCanvas: class { getContext() { return null; } },
  }), /2D canvas context/);
  assert.deepEqual(closedNull, [[10, 10]]);

  // drawImage failure still closes the bitmap in finally.
  const closedDrawErr = [];
  await assert.rejects(decodeBitmap(new Uint8Array([1]), 100, {
    createImageBitmap: async () => makeBmp(10, 10, closedDrawErr),
    OffscreenCanvas: class { getContext() { return { drawImage() { throw new Error('draw failed'); } }; } },
  }), /draw failed/);
  assert.deepEqual(closedDrawErr, [[10, 10]]);
});

class FakeWorker {
  constructor(handler) { this.handler = handler; this.terminated = false; this.messages = []; FakeWorker.last = this; }
  postMessage(msg, transfer) {
    this.transfer = transfer;
    this.messages.push(msg);
    Promise.resolve().then(() => this.handler(msg, (data) => this.onmessage?.({ data }), this));
  }
  terminate() { this.terminated = true; }
}

test('web client: posts a copy (including DataView), returns PNG bytes, ends the worker when idle', async () => {
  const { createWebBgRemove } = await loadClient();
  const started = [];
  const client = createWebBgRemove({
    idleMs: 30,
    createWorker: () => {
      const w = new FakeWorker(({ id, op, bytes, opts }, reply) => reply({
        id,
        result: Uint8Array.of(op === 'remove' ? bytes.length : 0, opts?.refine ? 1 : 0, ...(bytes || [])).buffer,
      }));
      started.push(w);
      return w;
    },
  });
  const input = new Uint8Array([9, 9, 9]);
  const out = await client.removeBackground(input, { refine: true });
  assert.deepEqual([...out], [3, 1, 9, 9, 9]);
  assert.deepEqual([...input], [9, 9, 9], 'caller bytes are not transferred away');

  // DataView with non-zero offset and sub-range length copies only the slice.
  const backing = new Uint8Array([10, 20, 30, 40, 50]);
  const view = new DataView(backing.buffer, 1, 3);
  const dvOut = await client.removeBackground(view);
  assert.deepEqual([...dvOut], [3, 0, 20, 30, 40]);
  assert.deepEqual([...backing], [10, 20, 30, 40, 50], 'DataView backing buffer stays intact');

  assert.equal(started.length, 1);
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(started[0].terminated, true, 'idle worker ends');
  await client.removeBackground(input);
  assert.equal(started.length, 2, 'a new worker starts on the next request');
  client.dispose();
});

test('web client: serializes requests and starts each timeout only at the head of the queue', async () => {
  const { createWebBgRemove } = await loadClient();
  const posted = [];
  let inFlight = 0;
  let maxConcurrent = 0;
  const client = createWebBgRemove({
    timeoutMs: 120,
    createWorker: () => new FakeWorker(({ id, opts }, reply) => {
      posted.push(opts.maxSide);
      inFlight++;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      setTimeout(() => {
        inFlight--;
        reply({ id, result: Uint8Array.of(opts.maxSide).buffer });
      }, 70);
    }),
  });
  // Two 70 ms jobs = ~140 ms total (> 120 ms timeout), yet neither times out because
  // the second starts its timer only after the first finishes.
  const [r1, r2] = await Promise.all([
    client.removeBackground(new Uint8Array(1), { maxSide: 11 }),
    client.removeBackground(new Uint8Array(1), { maxSide: 22 }),
  ]);
  assert.deepEqual([...r1], [11]);
  assert.deepEqual([...r2], [22]);
  assert.deepEqual(posted, [11, 22]);
  assert.equal(maxConcurrent, 1);
  client.dispose();
});

test('web client: worker errors reject the request; a crash or messageerror rejects every pending one', async () => {
  const { createWebBgRemove } = await loadClient();
  const client = createWebBgRemove({
    createWorker: () => new FakeWorker(({ id, opts }, reply, self) => {
      if (opts.maxSide === 1) reply({ id, error: 'model broken' });
      if (opts.maxSide === 2) self.onerror({ message: 'worker crashed', preventDefault() {} });
      if (opts.maxSide === 4) self.onmessageerror({});
    }),
  });
  await assert.rejects(client.removeBackground(new Uint8Array(1), { maxSide: 1 }), /model broken/);
  const a = client.removeBackground(new Uint8Array(1), { maxSide: 2 }); // crashes at head
  const b = client.removeBackground(new Uint8Array(1), { maxSide: 3 }); // queued behind a
  await assert.rejects(a, /worker crashed/);
  await assert.rejects(b, /worker crashed/);

  const c = client.removeBackground(new Uint8Array(1), { maxSide: 4 }); // messageerror at head
  const d = client.removeBackground(new Uint8Array(1), { maxSide: 3 }); // queued behind c
  await assert.rejects(c, /message could not be read/);
  await assert.rejects(d, /message could not be read/);
  client.dispose();
});

test('web client: stop clears handlers and stale handlers from a replaced worker are ignored', async () => {
  const { createWebBgRemove } = await loadClient();
  const workers = [];
  const replies = [];
  const client = createWebBgRemove({
    createWorker: () => {
      const w = new FakeWorker(({ id }, reply) => { replies.push({ id, reply }); });
      workers.push(w);
      return w;
    },
  });
  const first = client.removeBackground(new Uint8Array(1));
  const w1 = workers[0];
  const savedOnMessage = w1.onmessage;
  const savedOnError = w1.onerror;
  const savedOnMessageError = w1.onmessageerror;
  assert.equal(typeof savedOnMessage, 'function');
  assert.equal(typeof savedOnError, 'function');
  assert.equal(typeof savedOnMessageError, 'function');

  client.dispose();
  await assert.rejects(first, /Background removal ended/);
  assert.equal(w1.onmessage, null);
  assert.equal(w1.onerror, null);
  assert.equal(w1.onmessageerror, null);

  // Start a replacement worker and fire the old worker's saved handlers: none may touch w2.
  const second = client.removeBackground(new Uint8Array(2));
  await new Promise((r) => setTimeout(r, 10));
  const w2 = workers[1];
  assert.notEqual(w2, w1);
  savedOnMessage({ data: { id: replies[1].id, error: 'stale error' } });
  savedOnError({ message: 'stale crash', preventDefault() {} });
  savedOnMessageError({});
  assert.equal(w2.terminated, false, 'stale handlers must not stop the replacement worker');

  replies[1].reply({ id: replies[1].id, result: Uint8Array.of(42).buffer });
  assert.deepEqual([...await second], [42]);
  client.dispose();
});

test('web client: warmup returns a rejected promise if worker creation throws synchronously', async () => {
  const { createWebBgRemove } = await loadClient();
  const client = createWebBgRemove({
    createWorker: () => { throw new Error('Worker blocked'); },
  });
  let promise;
  assert.doesNotThrow(() => { promise = client.warmup(); });
  assert.ok(promise instanceof Promise);
  await assert.rejects(promise, /Worker blocked/);
});

test('web client: a request that takes too long ends the worker', async () => {
  const { createWebBgRemove } = await loadClient();
  const client = createWebBgRemove({ timeoutMs: 20, createWorker: () => new FakeWorker(() => {}) });
  await assert.rejects(client.removeBackground(new Uint8Array(1)), /timed out/);
  assert.equal(FakeWorker.last.terminated, true);
});

test('api-local: removeBackground runs only with the bgRemove capability and notices reads THIRD-PARTY-NOTICES.txt', async () => {
  const { createLocalApi } = await import('../../../src/renderer/api-local.js');
  const blobUrlApi = { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} };
  const calls = [];
  const fake = { removeBackground: async (b) => { calls.push(b); return Uint8Array.of(7); }, dispose: () => calls.push('disposed') };

  const off = await createLocalApi({
    platform: createMemoryPlatform(),
    blobUrlApi,
    bgRemove: fake,
    readAsset: async (file) => {
      assert.equal(file, 'THIRD-PARTY-NOTICES.txt');
      return new TextEncoder().encode('StudyNotes notices');
    },
  });
  await assert.rejects(off.api.removeBackground(new Uint8Array(1)), /not supported/i);
  assert.equal(await off.api.notices(), 'StudyNotes notices');
  off.dispose();

  calls.length = 0;
  const on = await createLocalApi({
    platform: createMemoryPlatform(),
    blobUrlApi,
    bgRemove: fake,
    capabilities: { bgRemove: true },
    readAsset: async () => { throw new Error('404'); },
  });
  assert.equal((await on.api.info()).capabilities.bgRemove, true);
  assert.deepEqual([...await on.api.removeBackground(new Uint8Array([1, 2]))], [7]);
  assert.equal(await on.api.notices(), '');
  on.dispose();
  assert.deepEqual(calls.map((c) => (c instanceof Uint8Array ? [...c] : c)), [[1, 2], 'disposed']);
});

test('web build capabilities: background removal on, the rest off', () => {
  const { webCapabilities, CAPABILITY_KEYS } = require('../../../src/shared/capabilities');
  const caps = webCapabilities();
  assert.deepEqual(Object.keys(caps).sort(), [...CAPABILITY_KEYS].sort());
  for (const k of CAPABILITY_KEYS) assert.equal(caps[k], k === 'bgRemove', k);
});
