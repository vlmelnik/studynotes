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

class FakeWorker {
  constructor(handler) { this.handler = handler; this.terminated = false; FakeWorker.last = this; }
  postMessage(msg, transfer) {
    this.transfer = transfer;
    Promise.resolve().then(() => this.handler(msg, (data) => this.onmessage?.({ data }), this));
  }
  terminate() { this.terminated = true; }
}

test('web client: posts a copy, returns PNG bytes, ends the worker when idle', async () => {
  const { createWebBgRemove } = await loadClient();
  const started = [];
  const client = createWebBgRemove({
    idleMs: 20,
    createWorker: () => {
      const w = new FakeWorker(({ id, op, bytes, opts }, reply) => reply({ id, result: Uint8Array.of(op === 'remove' ? bytes.length : 0, opts.refine ? 1 : 0).buffer }));
      started.push(w);
      return w;
    },
  });
  const input = new Uint8Array([9, 9, 9]);
  const out = await client.removeBackground(input, { refine: true });
  assert.deepEqual([...out], [3, 1]);
  assert.deepEqual([...input], [9, 9, 9], 'caller bytes are not transferred away');
  assert.equal(started.length, 1);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(started[0].terminated, true, 'idle worker ends');
  await client.removeBackground(input);
  assert.equal(started.length, 2, 'a new worker starts on the next request');
  client.dispose();
});

test('web client: worker errors reject the request; a crash rejects every pending one', async () => {
  const { createWebBgRemove } = await loadClient();
  const client = createWebBgRemove({
    createWorker: () => new FakeWorker(({ id, opts }, reply, self) => {
      if (opts.maxSide === 1) reply({ id, error: 'model broken' });
      if (opts.maxSide === 2) self.onerror({ message: 'worker crashed', preventDefault() {} });
    }),
  });
  await assert.rejects(client.removeBackground(new Uint8Array(1), { maxSide: 1 }), /model broken/);
  const a = client.removeBackground(new Uint8Array(1), { maxSide: 3 }); // never answered
  const b = client.removeBackground(new Uint8Array(1), { maxSide: 2 });
  await assert.rejects(a, /worker crashed/);
  await assert.rejects(b, /worker crashed/);
  client.dispose();
});

test('web client: a request that takes too long ends the worker', async () => {
  const { createWebBgRemove } = await loadClient();
  const client = createWebBgRemove({ timeoutMs: 20, createWorker: () => new FakeWorker(() => {}) });
  await assert.rejects(client.removeBackground(new Uint8Array(1)), /timed out/);
  assert.equal(FakeWorker.last.terminated, true);
});

test('api-local: removeBackground runs only with the bgRemove capability', async () => {
  const { createLocalApi } = await import('../../../src/renderer/api-local.js');
  const blobUrlApi = { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} };
  const calls = [];
  const fake = { removeBackground: async (b) => { calls.push(b); return Uint8Array.of(7); }, dispose: () => calls.push('disposed') };

  const off = await createLocalApi({ platform: createMemoryPlatform(), blobUrlApi, bgRemove: fake });
  await assert.rejects(off.api.removeBackground(new Uint8Array(1)), /not supported/i);
  off.dispose();

  calls.length = 0;
  const on = await createLocalApi({ platform: createMemoryPlatform(), blobUrlApi, bgRemove: fake, capabilities: { bgRemove: true } });
  assert.equal((await on.api.info()).capabilities.bgRemove, true);
  assert.deepEqual([...await on.api.removeBackground(new Uint8Array([1, 2]))], [7]);
  on.dispose();
  assert.deepEqual(calls.map((c) => (c instanceof Uint8Array ? [...c] : c)), [[1, 2], 'disposed']);
});

test('web build capabilities: background removal on, the rest off', () => {
  const { webCapabilities, CAPABILITY_KEYS } = require('../../../src/shared/capabilities');
  const caps = webCapabilities();
  assert.deepEqual(Object.keys(caps).sort(), [...CAPABILITY_KEYS].sort());
  for (const k of CAPABILITY_KEYS) assert.equal(caps[k], k === 'bgRemove', k);
});
