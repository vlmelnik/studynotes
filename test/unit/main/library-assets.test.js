'use strict';
const assert = require('node:assert');
const { PDFDocument } = require('pdf-lib');
const testLibrary = require('./library-fixture');

async function pngBytes() {
  // 2x2 red PNG
  return Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
}

testLibrary('assets deduplicate, sources copy, board notebooks', async ({ lib, fs, pdfSource }) => {
  const nb = await lib.createNotebook('', { title: 'Board', kind: 'board' });
  const n = await lib.readNotebook(nb);
  assert.strictEqual(n.kind, 'board');
  assert.strictEqual(n.pages[0].kind, 'board');
  const a1 = await lib.writeAsset(nb, await pngBytes(), 'png');
  const a2 = await lib.writeAsset(nb, await pngBytes(), 'PNG');
  assert.strictEqual(a1, 'assets/30bcc61bd46d05e8382b.png');
  assert.strictEqual(a1, a2);
  assert.ok((await lib.readAsset(nb, a1)).length > 10);
  await assert.rejects(lib.readAsset(nb, '../notebook.json'));
  await assert.rejects(lib.writeAsset(nb, Buffer.from('x'), 'exe'));
  const pdf = await (await PDFDocument.create()).save();
  const s = await lib.addSource(nb, await pdfSource('x.pdf', pdf));
  assert.strictEqual(s.name, 'x.pdf');
  assert.deepStrictEqual(await fs.readFile(nb + '/' + s.file), pdf);
  await lib.writeText(nb, { pages: { 1: 'hi' } }, s.id);
  assert.strictEqual((await lib.readText(nb, s.id)).pages[1], 'hi');
});
