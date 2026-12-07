'use strict';
const test = require('node:test');
const assert = require('node:assert');
const vm = require('vm');
const fsNode = require('fs');
const pathNode = require('path');
const { createCapacitorPlatform, bytesToBase64, base64ToBytes, classifyError } = require('../../../src/platform/capacitor');
const { createMd5, md5Hex } = require('../../../src/shared/hash');
const { Library } = require('../../../src/core/library');
const { createFakeCapacitorFilesystem, createFakeSnFiles } = require('./fake-capacitor-fs');
const contract = require('./contract');

contract('capacitor (with SnFiles)', async () => {
  const fake = createFakeCapacitorFilesystem();
  return { platform: createCapacitorPlatform({ Filesystem: fake, SnFiles: createFakeSnFiles(fake) }) };
});

// the same contract through the chunked write path (temp file + append + atomic rename)
contract('capacitor (with SnFiles, tiny write chunks)', async () => {
  const fake = createFakeCapacitorFilesystem();
  return { platform: createCapacitorPlatform({ Filesystem: fake, SnFiles: createFakeSnFiles(fake), writeChunkBytes: 6 }) };
});

test('capacitor: refuses to start when native SnFiles plugin is missing', () => {
  const fake = createFakeCapacitorFilesystem();
  assert.throws(
    () => createCapacitorPlatform({ Filesystem: fake }),
    /SnFiles/,
  );
  assert.throws(
    () => createCapacitorPlatform({ Filesystem: fake, SnFiles: {} }),
    /SnFiles/,
  );
});

test('capacitor: files land under Directory.Data/library/ by default', async () => {
  const fake = createFakeCapacitorFilesystem();
  const P = createCapacitorPlatform({ Filesystem: fake, SnFiles: createFakeSnFiles(fake) });
  await P.fs.writeAtomic('Math/Lecture 1/notebook.json', '{"title":"Calc"}');
  const root = fake._roots.get('DATA');
  assert.ok(root.dirs.has('library'));
  assert.ok(root.dirs.has('library/Math/Lecture 1'));
  assert.ok(root.files.has('library/Math/Lecture 1/notebook.json'));
  assert.strictEqual(await P.fs.readText('Math/Lecture 1/notebook.json'), '{"title":"Calc"}');
});

test('capacitor: plain Filesystem.rename loses data on crash between delete and rename, while SnFiles stays atomic', async () => {
  // 1. Plain @capacitor/filesystem rename (delete-then-rename): simulated crash
  // right after destination deletion loses note.json completely.
  const plainFake = createFakeCapacitorFilesystem();
  await plainFake.writeFile({ path: 'library/note.json', data: bytesToBase64(new TextEncoder().encode('old-version')), directory: 'DATA', recursive: true });
  await plainFake.writeFile({ path: 'library/.sn-1234.tmp', data: bytesToBase64(new TextEncoder().encode('new-version')), directory: 'DATA', recursive: true });
  plainFake.onAfterRenameDelete = () => {
    const err = new Error('process killed between delete and rename');
    err.code = 'OS-PLUG-FILE-0013';
    throw err;
  };
  await assert.rejects(
    plainFake.rename({ from: 'library/.sn-1234.tmp', to: 'library/note.json', directory: 'DATA', toDirectory: 'DATA' }),
    /process killed/,
  );
  await assert.rejects(
    plainFake.stat({ path: 'library/note.json', directory: 'DATA' }),
    { code: 'OS-PLUG-FILE-0008' },
    'plain delete-then-rename loses destination on crash',
  );

  // 2. Native SnFiles path (small write via atomicWrite + large chunked write via atomicRename):
  // never deletes the destination first, fsyncs before replacing, and keeps old or new on failure.
  const nativeFake = createFakeCapacitorFilesystem();
  const snFiles = createFakeSnFiles(nativeFake);
  nativeFake.onAfterRenameDelete = () => {
    throw new Error('non-atomic Filesystem.rename must not be called when SnFiles is available');
  };
  const nativeP = createCapacitorPlatform({ Filesystem: nativeFake, SnFiles: snFiles, writeChunkBytes: 1024 });
  await nativeP.fs.writeAtomic('note.json', 'old-version');
  await nativeP.fs.writeAtomic('note.json', 'new-version');
  assert.strictEqual(await nativeP.fs.readText('note.json'), 'new-version');
  assert.ok(snFiles._synced.includes('library/note.json'), 'atomicWrite fsyncs before rename');

  // Large write (> writeChunkBytes) writes chunks + calls SnFiles.atomicRename with sync=true.
  const big = new Uint8Array(3000);
  for (let i = 0; i < big.length; i++) big[i] = (i * 19 + 7) & 0xff;
  await nativeP.fs.writeAtomic('big.bin', big);
  assert.deepStrictEqual([...(await nativeP.fs.readFile('big.bin'))], [...big]);
  assert.ok(snFiles._synced.some((p) => p.includes('.sn-') && p.endsWith('.tmp')), 'large write fsyncs temp file before Os.rename');

  // Failed SnFiles.atomicRename preserves old content and removes sibling temp file.
  const origAtomicRename = snFiles.atomicRename.bind(snFiles);
  snFiles.atomicRename = async () => {
    const err = new Error('ENOSPC');
    err.code = 'ENOSPC';
    throw err;
  };
  await assert.rejects(nativeP.fs.writeAtomic('big.bin', new Uint8Array(3000)), { code: 'ENOSPC' });
  snFiles.atomicRename = origAtomicRename;
  assert.deepStrictEqual([...(await nativeP.fs.readFile('big.bin'))], [...big], 'old file stays intact on atomicRename failure');
  assert.deepStrictEqual((await nativeP.fs.list('')).map((e) => e.name), ['big.bin', 'note.json']);
});

test('capacitor: large files use chunked append writes, convertFileSrc+fetch binary reads, and bounded-chunk md5File', async () => {
  const fake = createFakeCapacitorFilesystem();
  const appendCalls = [];
  const origAppend = fake.appendFile.bind(fake);
  fake.appendFile = async (opts) => {
    appendCalls.push(opts.data.length);
    return origAppend(opts);
  };
  const readCalls = [];
  const origRead = fake.readFile.bind(fake);
  fake.readFile = async (opts) => {
    readCalls.push({ offset: opts.offset, length: opts.length });
    return origRead(opts);
  };

  let fetchCalls = 0;
  const convertFileSrc = (uri) => uri.replace('file://', 'https://localhost/_capacitor_file_');
  const fakeFetch = async (url) => {
    fetchCalls++;
    const match = /^https:\/\/localhost\/_capacitor_file_\/data\/([^/]+)\/(.+)$/.exec(url);
    const entry = match && fake._roots.get(match[1])?.files.get(match[2]);
    if (!entry) return { ok: false, status: 404 };
    const data = entry.data.slice();
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => data.buffer,
      body: {
        getReader() {
          let pos = 0;
          const step = 4096;
          return {
            async read() {
              if (pos >= data.length) return { done: true, value: undefined };
              const value = data.subarray(pos, Math.min(pos + step, data.length));
              pos += value.length;
              return { done: false, value };
            },
            releaseLock() {},
          };
        },
      },
    };
  };

  const payload = new Uint8Array(20000);
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 41 + 3) & 0xff;
  const expectedMd5 = md5Hex(payload);

  // With convertFileSrc + fetch and SnFiles (without md5File to also exercise streaming fetch md5):
  const snCore = createFakeSnFiles(fake);
  const snNoMd5 = { atomicWrite: snCore.atomicWrite, atomicRename: snCore.atomicRename, cleanupTempFiles: snCore.cleanupTempFiles };
  const P = createCapacitorPlatform({
    Filesystem: fake,
    SnFiles: snNoMd5,
    convertFileSrc,
    fetch: fakeFetch,
    writeChunkBytes: 6144,
    hashChunkBytes: 4096,
  });
  await P.fs.writeAtomic('large.pdf', payload);
  assert.ok(appendCalls.length >= 2, `expected chunked appendFile calls, got ${appendCalls.length}`);

  const got = await P.fs.readFile('large.pdf');
  assert.strictEqual(fetchCalls, 1, 'readFile should use convertFileSrc + fetch');
  assert.strictEqual(readCalls.length, 0, 'readFile should not cross base64 bridge when fetch succeeds');
  assert.deepStrictEqual([...got], [...payload]);
  assert.deepStrictEqual(P.getStats(), { fetchReads: 1, fetchReadFallbacks: 0, bridgeReads: 0, fetchMd5: 0 });

  assert.strictEqual(await P.fs.md5File('large.pdf'), expectedMd5);
  assert.strictEqual(fetchCalls, 2, 'md5File should stream via fetch body reader when SnFiles.md5File is absent');
  assert.strictEqual(P.getStats().fetchMd5, 1);

  // Fallback without fetch or SnFiles.md5File: md5File reads in bounded chunks using offset + length
  const P2 = createCapacitorPlatform({ Filesystem: fake, SnFiles: snNoMd5, hashChunkBytes: 4096 });
  readCalls.length = 0;
  assert.strictEqual(await P2.fs.md5File('large.pdf'), expectedMd5);
  assert.strictEqual(readCalls.length, Math.ceil(payload.length / 4096));
  assert.ok(readCalls.every((c) => c.length <= 4096), 'every md5File readFile chunk must stay bounded');

  // Native SnFiles.md5File: zero JS reads
  const P3 = createCapacitorPlatform({ Filesystem: fake, SnFiles: createFakeSnFiles(fake) });
  readCalls.length = 0;
  assert.strictEqual(await P3.fs.md5File('large.pdf'), expectedMd5);
  assert.strictEqual(readCalls.length, 0, 'SnFiles.md5File hashes natively without JS reads');

  // Fetch failure increments fetchReadFallbacks and bridgeReads (never silent).
  const P4 = createCapacitorPlatform({
    Filesystem: fake,
    SnFiles: createFakeSnFiles(fake),
    convertFileSrc,
    fetch: async () => { throw new Error('network failed'); },
  });
  const fallbackBytes = await P4.fs.readFile('large.pdf');
  assert.deepStrictEqual([...fallbackBytes], [...payload]);
  assert.deepStrictEqual(P4.getStats(), { fetchReads: 0, fetchReadFallbacks: 1, bridgeReads: 1, fetchMd5: 0 });
});

test('capacitor: list retries transient OS-PLUG-FILE-0013 during concurrent temp rename', async () => {
  const fake = createFakeCapacitorFilesystem();
  const P = createCapacitorPlatform({ Filesystem: fake, SnFiles: createFakeSnFiles(fake) });
  await P.fs.writeAtomic('nb/notebook.json', '{}');

  const origReaddir = fake.readdir.bind(fake);
  let failures = 0;
  fake.readdir = async (opts) => {
    if (failures < 2) {
      failures++;
      const err = new Error('entry vanished during readdir');
      err.code = 'OS-PLUG-FILE-0013';
      throw err;
    }
    return origReaddir(opts);
  };

  const entries = await P.fs.list('nb');
  assert.strictEqual(failures, 2);
  assert.deepStrictEqual(entries.map((e) => e.name), ['notebook.json']);
});

test('capacitor: classifyError uses error codes and ignores user paths in messages', () => {
  assert.strictEqual(classifyError({ code: 'OS-PLUG-FILE-0008', message: 'missing' }), 'ENOENT');
  assert.strictEqual(classifyError({ code: 'OS-PLUG-FILE-0010', message: 'exists' }), 'EEXIST');
  assert.strictEqual(classifyError({ code: 'OS-PLUG-FILE-0012', message: 'not empty' }), 'ENOTEMPTY');
  assert.strictEqual(classifyError({ code: 'OS-PLUG-FILE-0007', message: 'denied' }), 'EACCES');
  assert.strictEqual(classifyError({ code: 'OS-PLUG-FILE-0009', message: "'readFile' not supported for directories." }), 'EISDIR');
  assert.strictEqual(classifyError({ code: 'OS-PLUG-FILE-0009', message: "'readdir' not supported for files, only directories are supported." }), 'ENOTDIR');
  // User folder names inside generic OS-PLUG-FILE-0013 messages must NEVER be misclassified.
  assert.strictEqual(classifyError({ code: 'OS-PLUG-FILE-0013', message: "write failed at 'Not found/notebook.json'" }), '');
  assert.strictEqual(classifyError({ code: 'OS-PLUG-FILE-0013', message: "io error at 'Already exists/page.json'" }), '');
  assert.strictEqual(classifyError({ code: 'OS-PLUG-FILE-0013', message: "disk error at 'Permission denied/note'" }), '');
  assert.strictEqual(classifyError(new Error("generic failure in 'does not exist'")), '');
});

test('capacitor: mkdirp retries once on concurrent mkdirs ENOENT race', async () => {
  const fake = createFakeCapacitorFilesystem();
  const P = createCapacitorPlatform({ Filesystem: fake, SnFiles: createFakeSnFiles(fake) });
  const origMkdir = fake.mkdir.bind(fake);
  let attempts = 0;
  fake.mkdir = async (opts) => {
    attempts++;
    if (attempts === 1) {
      const err = new Error('concurrent parent race');
      err.code = 'OS-PLUG-FILE-0011';
      throw err;
    }
    return origMkdir(opts);
  };
  await P.fs.mkdirp('a/b/c');
  assert.strictEqual(attempts, 2);
  assert.strictEqual((await P.fs.stat('a/b/c')).dir, true);
});

test('capacitor: leftover .sn-*.tmp files are never mistaken for data and are cleaned on startup', async () => {
  const fake = createFakeCapacitorFilesystem();
  const snFiles = createFakeSnFiles(fake);
  const P = createCapacitorPlatform({ Filesystem: fake, SnFiles: snFiles });
  const lib = new Library(P);
  const rel = await lib.createNotebook('', { title: 'Physics' });
  await lib.writePage(rel, 'abcd1234', { strokes: [{ id: 's1', p: [0, 0, 1] }], texts: [], items: [] });

  // Plant leftover temp files at root, notebook dir, and pages dir.
  await fake.writeFile({ path: 'library/.sn-0123456789abcdef.tmp', data: bytesToBase64(new Uint8Array([1, 2])), directory: 'DATA', recursive: true });
  await fake.writeFile({ path: `library/${rel}/.sn-deadbeef00112233.tmp`, data: bytesToBase64(new Uint8Array([3, 4])), directory: 'DATA', recursive: true });
  await fake.writeFile({ path: `library/${rel}/pages/.sn-abcdef0123456789.tmp`, data: bytesToBase64(new Uint8Array([5, 6])), directory: 'DATA', recursive: true });

  // Library listing & page listing never treat them as notebooks, folders, or pages.
  const listed = await lib.listFolder('');
  assert.deepStrictEqual(listed.folders, []);
  assert.deepStrictEqual(listed.notebooks.map((n) => n.path), [rel]);
  assert.deepStrictEqual(await lib.listPageFiles(rel), ['abcd1234']);

  // Startup cleanup removes all leftover .sn-*.tmp files and keeps real files.
  const removed = await P.cleanupTempFiles();
  assert.strictEqual(removed, 3);
  assert.strictEqual(await P.fs.stat('.sn-0123456789abcdef.tmp'), null);
  assert.strictEqual(await P.fs.stat(`${rel}/.sn-deadbeef00112233.tmp`), null);
  assert.strictEqual(await P.fs.stat(`${rel}/pages/.sn-abcdef0123456789.tmp`), null);
  assert.ok(await P.fs.stat(`${rel}/notebook.json`));
  assert.ok(await P.fs.stat(`${rel}/pages/abcd1234.json`));

  // Also test JS fallback cleanup (when SnFiles omits cleanupTempFiles).
  const P2 = createCapacitorPlatform({
    Filesystem: fake,
    SnFiles: { atomicWrite: snFiles.atomicWrite, atomicRename: snFiles.atomicRename },
  });
  await fake.writeFile({ path: `library/${rel}/.sn-1122334455667788.tmp`, data: bytesToBase64(new Uint8Array([9])), directory: 'DATA', recursive: true });
  assert.strictEqual(await P2.cleanupTempFiles(), 1);
  assert.strictEqual(await P2.fs.stat(`${rel}/.sn-1122334455667788.tmp`), null);
});

test('hash: createMd5 matches md5Hex across arbitrary chunk boundaries', () => {
  const data = new Uint8Array(10000);
  for (let i = 0; i < data.length; i++) data[i] = (i * 31 + 7) & 0xff;
  const expected = md5Hex(data);
  for (const step of [1, 7, 55, 56, 63, 64, 65, 128, 1000]) {
    const h = createMd5();
    for (let i = 0; i < data.length; i += step) h.update(data.subarray(i, Math.min(i + step, data.length)));
    assert.strictEqual(h.digest(), expected, `chunk step ${step}`);
  }
  assert.strictEqual(createMd5().digest(), md5Hex(''));
});

test('capacitor: base64 round-trips empty, odd lengths and large binary > 64 KiB', () => {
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

test('capacitor: works in a bare WebView VM without Node globals, Buffer, btoa, atob or WebCrypto', async () => {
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
  assert.strictEqual(vm.runInContext('typeof crypto + typeof Buffer + typeof process + typeof btoa + typeof atob', ctx), 'undefinedundefinedundefinedundefinedundefined');
  const bareFake = createFakeCapacitorFilesystem();
  const P = capMod.createCapacitorPlatform({ Filesystem: bareFake, SnFiles: createFakeSnFiles(bareFake) });
  await P.fs.writeAtomic('Übung/x.json', '{"ok":true}');
  assert.strictEqual(await P.fs.readText('Übung/x.json'), '{"ok":true}');
  assert.strictEqual(await P.hash.sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.strictEqual(await P.hash.md5('abc'), '900150983cd24fb0d6963f7d28e17f72');
  assert.strictEqual(await P.hash.sha1('abc'), 'a9993e364706816aba3e25717850c26c9cd0d89d');
});

test('capacitor: SnFiles enforces DATA library/state and CACHE export root boundaries', async () => {
  const fake = createFakeCapacitorFilesystem();
  const sn = createFakeSnFiles(fake);
  await sn.atomicWrite({ path: 'library/a.json', data: bytesToBase64(new Uint8Array([1])), directory: 'DATA' });
  await sn.atomicWrite({ path: 'state/settings.json', data: bytesToBase64(new Uint8Array([2])), directory: 'DATA' });
  await sn.atomicWrite({ path: 'export/out.pdf', data: bytesToBase64(new Uint8Array([3])), directory: 'CACHE' });
  await assert.rejects(sn.atomicWrite({ path: 'other/evil.txt', data: 'AA==', directory: 'DATA' }), { code: 'EINVAL' });
  await assert.rejects(sn.atomicWrite({ path: 'library2/evil.txt', data: 'AA==', directory: 'DATA' }), { code: 'EINVAL' });
  await assert.rejects(sn.atomicWrite({ path: 'library', data: 'AA==', directory: 'DATA' }), { code: 'EINVAL' });
  await assert.rejects(sn.atomicWrite({ path: 'other/out.pdf', data: 'AA==', directory: 'CACHE' }), { code: 'EINVAL' });
  await assert.rejects(sn.atomicWrite({ path: 'library/a.json', data: 'AA==', directory: 'EXTERNAL' }), { code: 'EINVAL' });
  await assert.rejects(sn.cleanupTempFiles({ rootDir: '', directory: 'DATA' }), { code: 'EINVAL' });
  assert.deepStrictEqual(await sn.cleanupTempFiles({ rootDir: 'library', directory: 'DATA' }), { removed: 0 });
});
