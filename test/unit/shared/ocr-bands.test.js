'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { buildSync } = require('esbuild');

test('OCR sends the same bands and returns the same lines with one or several readers', async () => {
  const { outputFiles: [bundle] } = buildSync({
    entryPoints: [path.join(__dirname, '../../../src/renderer/scan-edit.js')],
    bundle: true, write: false, format: 'cjs', external: ['studynotes:extensions'],
  });
  const width = 64;
  const height = 1200;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const y of [100, 400, 800, 1100]) {
    for (let row = y; row < y + 30; row++) data.fill(0, row * width * 4, (row + 1) * width * 4);
  }

  async function read(workers) {
    const calls = [];
    const module = { exports: {} };
    const canvas = {
      width, height,
      getContext: () => ({ getImageData: () => ({ width, height, data }) }),
    };
    const window = { addEventListener() {}, api: {
      ocrStatus: async () => ({ workers }),
      ocrRecognize: async (bytes) => {
        const [top, bottom] = new Uint16Array(bytes.buffer);
        calls.push([top, bottom]);
        const y0 = top === 0 ? 100 : 800 - top;
        const bbox = { x0: 0, x1: 30, y0, y1: y0 + 30 };
        // The parallel reader for the second band finishes first.
        if (workers > 1 && top === 0) await new Promise((resolve) => setTimeout(resolve, 10));
        return [{ text: `rows ${top}–${bottom}`, bbox, baseline: bbox, words: [] }];
      },
    } };
    const document = { createElement: () => {
      let top;
      return {
        getContext: () => ({ drawImage: (_, __, y) => { top = -y; } }),
        toBlob(cb) {
          const bytes = Uint16Array.of(top, top + this.height);
          cb({ arrayBuffer: async () => bytes.buffer });
        },
      };
    } };
    vm.runInNewContext(bundle.text, { module, window, document, performance, Uint8Array, require: () => [] });
    const whole = { arrayBuffer: async () => Uint16Array.of(0, height).buffer };
    const lines = await module.exports.recognizeSized(canvas, whole);
    return { calls, text: Array.from(lines, (line) => line.text) };
  }

  const serial = await read(1);
  assert.deepEqual(serial, await read(8));
  assert.equal(serial.calls.length, 2, 'the tall page is still read in bands');
});
