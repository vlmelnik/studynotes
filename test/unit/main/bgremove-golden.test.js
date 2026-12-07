'use strict';
// The desktop pipeline around the model is unchanged by the move of its math
// to src/shared/bg-mask.js: with a stand-in for onnxruntime-node that returns
// a fixed prediction, the tensor it receives, the mask, the cut-out pixels
// and the PNG bytes have the digests the previous implementation produced.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const fx = require('../shared/bg-mask-fixture');

let nextPred = null;
let lastInput = null;
let lastFetches = null;
const fakeOrt = {
  Tensor: class {
    constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; this.disposed = false; }
    dispose() { this.disposed = true; }
  },
  InferenceSession: {
    create: async () => ({
      inputNames: ['in'],
      outputNames: ['out', 'extra'],
      run: async (feeds, fetches) => { lastInput = feeds.in; lastFetches = fetches; return { out: { data: nextPred } }; },
    }),
  },
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'onnxruntime-node' ? fakeOrt : load.call(this, request, ...rest); };
process.env.STUDYNOTES_BG_MODEL = __filename; // any readable file: the stand-in ignores the bytes
const bg = require('../../../src/main/bgremove');
const { applyAlpha } = require('../../../src/shared/bg-mask');

const GOLDEN = {
  '900x640 refine=true': {
    input: 'fcddd47ec45f1d8b0c5205e9acc7e0a0c3ed31f557a57f1de17c618a651fd501',
    alpha: '49dcc4775cd6732408399fc2c66541449a6d1adc17c6a5980eb85dfb83168b4f',
    rgba: 'b3fdb0ec5f3f3262471247740f340353f93520eccca5164c72174b208d62aae4',
    png: 'e69e491a475b8968143cddaacdd3a30855635bc6c757cf7a3514c486cb76c15c',
  },
  '900x640 refine=false': {
    input: 'fcddd47ec45f1d8b0c5205e9acc7e0a0c3ed31f557a57f1de17c618a651fd501',
    alpha: '7afd7412845aabac00d77b0b593f95039e2d14080551c05fc78495ca710ea085',
    rgba: 'e89b62d87bdbeb4ae41b1944f21afec724ff45c018ad47016930cf3a1b55cd6d',
    png: 'a6b1108c30113a01e35d81c95f5bb91db989e46925c54be71ae1c04b63933fb6',
  },
  '203x97 refine=true': {
    input: '2cb20e38676d0b33d915e6af02fd34d4d67f6bcd57374346471b16499a524d14',
    alpha: 'c32cd2fb319b1aa117aeaa7a43590a990547975d84cc70fd80725ae57cee4960',
    rgba: '5ec5c2ce3ab52899c98844658631fd74bd1329ffdecfed49e17789510d648aca',
    png: '777e9ee320beab1dc346912a5f8f3f2eaebcc19c029a38268dc6b023031e41a0',
  },
  '203x97 refine=false': {
    input: '2cb20e38676d0b33d915e6af02fd34d4d67f6bcd57374346471b16499a524d14',
    alpha: '80d2fe5c71cd493ce1b042cd0f9e93b8817023e27e0cf9eae9bed2920b252627',
    rgba: '667af6168d02e7b6aaa3b99a9c6addf732ee97932eec9745a7a3dc41dea34e36',
    png: '407781ae1dcc5478674cd1b1e4a3d229785508b14c7de5c7e77a5acc34039769',
  },
};

test('desktop pipeline output is unchanged (fixed prediction, fixture pictures)', async () => {
  for (const [w, h] of [[900, 640], [203, 97]]) {
    for (const refine of [true, false]) {
      const key = `${w}x${h} refine=${refine}`;
      nextPred = fx.prediction(1024, w + h);
      const img = fx.scene(w, h, w);
      const alpha = await bg.computeMask(img, w, h, { refine });
      assert.deepStrictEqual(lastInput.dims, [1, 3, 1024, 1024]);
      assert.deepStrictEqual(lastFetches, ['out']);
      assert.strictEqual(lastInput.disposed, true);
      const rgba = applyAlpha(img, alpha);
      assert.deepStrictEqual({
        input: fx.sha(lastInput.data), alpha: fx.sha(alpha), rgba: fx.sha(rgba), png: fx.sha(bg.encodePNG(rgba, w, h)),
      }, GOLDEN[key], key);
    }
  }
});
