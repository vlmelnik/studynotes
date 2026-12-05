'use strict';
// The desktop wrapper (src/main/library.js) around the core library: absolute
// paths for the app (sn:// URLs, the Recycle Bin, backups) and Node types.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Library } = require('../../../src/main/library');

async function library(t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sn-library-desktop-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  return new Library(path.join(tmp, 'library'));
}

test('desktop library: abs() refuses paths outside the library', async (t) => {
  const lib = await library(t);
  assert.throws(() => lib.abs('../outside'));
  assert.throws(() => lib.abs('a/../../outside'));
  assert.strictEqual(lib.abs('a/b'), path.join(lib.root, 'a', 'b'));
  assert.strictEqual(lib.abs(''), lib.root);
});

test('desktop library: cleanupPages hands absolute paths to the remover (Recycle Bin)', async (t) => {
  const lib = await library(t);
  await lib.fs.writeAtomic('N/notebook.json', '{"id":"n","title":"N","pages":[{"id":"aaaaaa","kind":"paper","w":10,"h":10}]}');
  await lib.fs.writeAtomic('N/pages/oldorph.json', '{}');
  const old = new Date(Date.now() - 60000);
  await fs.utimes(lib.abs('N/pages/oldorph.json'), old, old);
  const given = [];
  const removed = await lib.cleanupPages('N', async (file) => { given.push(file); await fs.rm(file); });
  assert.deepStrictEqual(removed, ['oldorph']);
  assert.deepStrictEqual(given, [lib.abs('N/pages/oldorph.json')]);
});

test('desktop library: readAsset gives a Buffer; a bad import path rejects instead of throwing', async (t) => {
  const lib = await library(t);
  const rel = await lib.createNotebook('', { title: 'N' });
  const name = await lib.writeAsset(rel, new Uint8Array([1, 2, 3]), 'png');
  const bytes = await lib.readAsset(rel, name);
  assert.ok(Buffer.isBuffer(bytes));
  assert.deepStrictEqual([...bytes], [1, 2, 3]);
  const p = lib.importPdf('', null, 'x');
  assert.ok(p instanceof Promise);
  await assert.rejects(p);
});

test('desktop library: a folder name the portable paths refuse is left out of the listing', { skip: process.platform === 'win32' && 'Windows forbids ":" in names' }, async (t) => {
  const lib = await library(t);
  await lib.createNotebook('', { title: 'Kept' });
  await fs.mkdir(path.join(lib.root, 'A: Physics'), { recursive: true });
  const r = await lib.listFolder('');
  assert.deepStrictEqual(r.notebooks.map((n) => n.name), ['Kept']);
  assert.ok(!r.folders.some((f) => f.name === 'A: Physics'));
});
