'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { buildSync } = require('esbuild');
const { OCR_DATA_ERROR } = require('../../../src/shared/ocr-errors');

test('automatic OCR warns once about damaged models across scanned PDFs', async () => {
  const { outputFiles: [bundle] } = buildSync({
    entryPoints: [path.join(__dirname, '../../../src/renderer/editor.js')],
    bundle: true, write: false, format: 'cjs',
    external: ['studynotes:extensions', 'pdfjs-dist/build/pdf.mjs'],
  });
  const module = { exports: {} };
  const messages = [];
  let status;
  class Element { append() {} }
  const window = { addEventListener() {}, api: { ocrStatus: async () => status() } };
  const document = {
    body: { append() {} },
    createElement: () => new Element(),
    createTextNode: (text) => messages.push(text),
  };
  vm.runInNewContext(bundle.text, {
    module, window, document, Node: Element, setTimeout() {},
    require: (id) => id === 'studynotes:extensions' ? [] : { GlobalWorkerOptions: {} },
  });
  const { Editor } = module.exports;
  const scan = () => ({
    pendingOcr: new Set(),
    drainAutoOcr: Editor.prototype.drainAutoOcr,
    app: { hasPro: () => false },
    doc: { textIndexes: { main: { pages: { 1: '' } } } },
    pages: [{ kind: 'pdf', pdfPage: 1 }],
    runOcr() { assert.fail('OCR should not run when data is unavailable'); },
  });

  status = () => { throw new Error('status unavailable'); };
  await Editor.prototype.autoOcr.call(scan());
  assert.deepEqual(messages, []);
  status = () => ({ installed: false });
  await Promise.all([Editor.prototype.autoOcr.call(scan()), Editor.prototype.autoOcr.call(scan())]);
  assert.deepEqual(messages, [OCR_DATA_ERROR]);

  status = () => ({ installed: true });
  const requests = [];
  await Editor.prototype.autoOcr.call({ ...scan(), runOcr: (...args) => requests.push(args) });
  assert.equal(requests.length, 1);
  assert.equal(requests[0][0], 'main');
  assert.equal(requests[0][1].auto, true);

  const webScan = { ...scan(), app: { info: { platform: 'web' } } };
  await Editor.prototype.autoOcr.call(webScan);
  assert.deepEqual(messages, [OCR_DATA_ERROR]);
});
