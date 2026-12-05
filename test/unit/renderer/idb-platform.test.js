'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const contract = require('../platform/contract');

async function loadIdbPlatform() {
  return import('../../../src/renderer/idb-platform.js');
}

// Minimal in-memory IndexedDB fake implementing the subset used by idb-platform.js.
function createFakeIndexedDB() {
  const databases = new Map(); // name -> { stores: Map<storeName, Map<key, val>> }

  function makeReq(run) {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = run();
        if (req.onsuccess) req.onsuccess({ target: req });
      } catch (err) {
        req.error = err;
        if (req.onerror) req.onerror({ target: req });
      }
    });
    return req;
  }

  return {
    open(name) {
      let created = false;
      let dbEntry = databases.get(name);
      if (!dbEntry) {
        dbEntry = { stores: new Map() };
        databases.set(name, dbEntry);
        created = true;
      }
      const db = {
        objectStoreNames: { contains: (s) => dbEntry.stores.has(s) },
        createObjectStore(s) {
          if (!dbEntry.stores.has(s)) dbEntry.stores.set(s, new Map());
          return {};
        },
        transaction(names) {
          const storeList = Array.isArray(names) ? names : [names];
          const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
          let pending = 0;
          let completed = false;
          const finishSoon = () => {
            queueMicrotask(() => {
              if (!completed && pending === 0) {
                completed = true;
                if (tx.oncomplete) tx.oncomplete({ target: tx });
              }
            });
          };
          tx.objectStore = (storeName) => {
            assert.ok(storeList.includes(storeName), `store ${storeName} not in transaction`);
            const map = dbEntry.stores.get(storeName);
            assert.ok(map, `store ${storeName} missing`);
            return {
              getAllKeys() {
                pending++;
                const r = makeReq(() => [...map.keys()]);
                queueMicrotask(() => { pending--; finishSoon(); });
                return r;
              },
              getAll() {
                pending++;
                const r = makeReq(() => [...map.values()].map((v) => structuredClone(v)));
                queueMicrotask(() => { pending--; finishSoon(); });
                return r;
              },
              put(val, key) {
                map.set(key, structuredClone(val));
                finishSoon();
                return {};
              },
              delete(key) {
                map.delete(key);
                finishSoon();
                return {};
              },
            };
          };
          finishSoon();
          return tx;
        },
        close() {},
      };

      const req = { result: db, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        if (created && req.onupgradeneeded) req.onupgradeneeded({ target: req });
        if (req.onsuccess) req.onsuccess({ target: req });
      });
      return req;
    },
  };
}

test('idb-platform persists files, binary data, folders, renames, copies and deletes across reloads', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const indexedDB = createFakeIndexedDB();

  // First session: create folders, text files, binary files, rename, copy, delete
  const p1 = await openIndexedDbPlatform({ dbName: 'test-sn', indexedDB });
  await p1.fs.mkdirp('Math/Algebra/pages');
  await p1.fs.writeAtomic('Math/Algebra/notebook.json', JSON.stringify({ title: 'Algebra' }));
  const bin = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
  await p1.fs.writeAtomic('Math/Algebra/assets/pic.png', bin);
  await p1.fs.mkdir('EmptyFolder');
  await p1.fs.copy('Math/Algebra', 'Math/AlgebraCopy');
  await p1.fs.rename('Math/AlgebraCopy', 'Archive/AlgebraMoved');
  await p1.fs.writeAtomic('temp.txt', 'bye');
  await p1.fs.removeFile('temp.txt');
  await p1.fs.mkdir('Doomed');
  await p1.fs.removeEmptyDir('Doomed');
  await p1.fs.mkdirp('TrashMe/sub');
  await p1.fs.writeAtomic('TrashMe/sub/file.txt', 'gone');
  await p1.fs.remove('TrashMe');
  p1.close();

  // Second session (simulated reload): hydrate from the same IndexedDB
  const p2 = await openIndexedDbPlatform({ dbName: 'test-sn', indexedDB });
  assert.equal(await p2.fs.readText('Math/Algebra/notebook.json'), JSON.stringify({ title: 'Algebra' }));
  assert.deepEqual(await p2.fs.readFile('Math/Algebra/assets/pic.png'), bin);
  assert.equal(await p2.fs.readText('Archive/AlgebraMoved/notebook.json'), JSON.stringify({ title: 'Algebra' }));
  assert.deepEqual(await p2.fs.readFile('Archive/AlgebraMoved/assets/pic.png'), bin);
  assert.deepEqual(await p2.fs.stat('EmptyFolder'), { dir: true, size: 0, mtimeMs: (await p2.fs.stat('EmptyFolder')).mtimeMs });
  assert.equal(await p2.fs.stat('Math/AlgebraCopy'), null);
  assert.equal(await p2.fs.stat('temp.txt'), null);
  assert.equal(await p2.fs.stat('Doomed'), null);
  assert.equal(await p2.fs.stat('TrashMe'), null);
  p2.close();
});

let contractSeq = 0;
contract('idb-platform', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const platform = await openIndexedDbPlatform({
    dbName: `contract-${++contractSeq}`,
    indexedDB: createFakeIndexedDB(),
  });
  return { platform, cleanup: () => platform.close() };
});
