'use strict';
const test = require('node:test');
const assert = require('node:assert');
const vm = require('vm');
const fsNode = require('fs');
const pathNode = require('path');
const { createCapacitorPlatform, bytesToBase64, base64ToBytes } = require('../../../src/platform/capacitor');
const { createFakeCapacitorFilesystem } = require('./fake-capacitor-fs');
const contract = require('./contract');

contract('capacitor', async () => ({
  platform: createCapacitorPlatform({ Filesystem: createFakeCapacitorFilesystem() }),
}));

test('capacitor: files land under Directory.Data/library/ by default', async () => {
  const fake = createFakeCapacitorFilesystem();
  const P = createCapacitorPlatform({ Filesystem: fake });
  await P.fs.writeAtomic('Math/Lecture 1/notebook.json', '{"title":"Calc"}');
  const root = fake._roots.get('DATA');
  assert.ok(root.dirs.has('library'));
  assert.ok(root.dirs.has('library/Math/Lecture 1'));
  assert.ok(root.files.has('library/Math/Lecture 1/notebook.json'));
  assert.strictEqual(await P.fs.readText('Math/Lecture 1/notebook.json'), '{"title":"Calc"}');
});

test('capacitor: failed rename cleans up sibling temp file and preserves old content', async () => {
  const fake = createFakeCapacitorFilesystem();
  const P = createCapacitorPlatform({ Filesystem: fake });
  await P.fs.writeAtomic('note.json', 'old-version');

  const origRename = fake.rename.bind(fake);
  fake.rename = async () => {
    const err = new Error('disk full');
    err.code = 'OS-PLUG-FILE-0013';
    throw err;
  };
  await assert.rejects(P.fs.writeAtomic('note.json', 'new-version'), /disk full/);
  fake.rename = origRename;

  assert.strictEqual(await P.fs.readText('note.json'), 'old-version');
  assert.deepStrictEqual((await P.fs.list('')).map((e) => e.name), ['note.json']);
});

test('capacitor: pure-JS base64 round-trips empty, odd lengths and large binary > 64 KiB', () => {
  for (const len of [0, 1, 2, 3, 4, 5, 17, 255, 65537, 200000]) {
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = (i * 37 + 13) & 0xff;
    const b64 = bytesToBase64(bytes);
    assert.strictEqual(b64, Buffer.from(bytes).toString('base64'), `encode len ${len}`);
    const back = base64ToBytes(b64);
    assert.strictEqual(Object.getPrototypeOf(back), Uint8Array.prototype);
    assert.deepStrictEqual([...back], [...bytes], `decode len ${len}`);
  }
});

test('capacitor: works in a bare WebView VM without Node globals, Buffer or WebCrypto', async () => {
  const srcDir = pathNode.join(__dirname, '..', '..', '..', 'src');
  const ctx = vm.createContext({ TextEncoder, TextDecoder });
  const load = (rel, requireFn) => {
    const mod = { exports: {} };
    const code = fsNode.readFileSync(pathNode.join(srcDir, rel), 'utf8');
    vm.runInContext(`(function (module, exports, require) {${code}\n})`, ctx)(mod, mod.exports, requireFn);
    return mod.exports;
  };
  const pathsMod = load('shared/paths.js', (m) => { throw new Error('paths.js may not require ' + m); });
  const hashMod = load('shared/hash.js', (m) => { throw new Error('hash.js may not require ' + m); });
  const capMod = load('platform/capacitor.js', (m) => {
    if (m === '../shared/paths') return pathsMod;
    if (m === '../shared/hash') return hashMod;
    throw new Error('capacitor.js may not require ' + m);
  });
  assert.strictEqual(vm.runInContext('typeof crypto + typeof Buffer + typeof process', ctx), 'undefinedundefinedundefined');
  const P = capMod.createCapacitorPlatform({ Filesystem: createFakeCapacitorFilesystem() });
  await P.fs.writeAtomic('Übung/x.json', '{"ok":true}');
  assert.strictEqual(await P.fs.readText('Übung/x.json'), '{"ok":true}');
  assert.strictEqual(await P.hash.sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.strictEqual(await P.hash.md5('abc'), '900150983cd24fb0d6963f7d28e17f72');
  assert.strictEqual(await P.hash.sha1('abc'), 'a9993e364706816aba3e25717850c26c9cd0d89d');
});
