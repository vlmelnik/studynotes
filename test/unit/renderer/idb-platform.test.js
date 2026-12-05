'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const contract = require('../platform/contract');
const { Library } = require('../../../src/core/library');

async function loadIdbPlatform() {
  return import('../../../src/renderer/idb-platform.js');
}

// Minimal in-memory IndexedDB fake implementing the subset used by idb-platform.js.
// Supports transactional rollback on abort/error and fault injection via `failNextWrite(err)`.
function createFakeIndexedDB() {
  const databases = new Map(); // name -> { stores: Map<storeName, Map<key, val>> }
  let nextWriteFailure = null;
  let writeTxCount = 0;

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
    failNextWrite(errOrFn) {
      nextWriteFailure = typeof errOrFn === 'function' ? errOrFn : () => errOrFn;
    },
    getWriteTxCount() {
      return writeTxCount;
    },
    resetWriteTxCount() {
      writeTxCount = 0;
    },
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
        transaction(names, mode = 'readonly') {
          const storeList = Array.isArray(names) ? names : [names];
          const isWrite = mode === 'readwrite';
          if (isWrite) writeTxCount++;
          const failSpec = isWrite && nextWriteFailure ? nextWriteFailure() : null;
          if (failSpec) nextWriteFailure = null;
          const stagedOps = [];
          const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
          let pending = 0;
          let completed = false;
          let failedReq = false;
          const finishSoon = () => {
            queueMicrotask(() => {
              if (!completed && pending === 0) {
                completed = true;
                if (failSpec) {
                  tx.error = failSpec.txError !== undefined ? failSpec.txError : failSpec;
                  if (failSpec.event === 'error' && tx.onerror) tx.onerror({ target: tx });
                  else if (tx.onabort) tx.onabort({ target: tx });
                  else if (tx.onerror) tx.onerror({ target: tx });
                  return;
                }
                for (const op of stagedOps) {
                  const map = dbEntry.stores.get(op.store);
                  if (op.type === 'put') map.set(op.key, op.val);
                  else map.delete(op.key);
                }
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
                const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                if (failSpec && failSpec.reqError && !failedReq) {
                  failedReq = true;
                  pending++;
                  queueMicrotask(() => {
                    req.error = failSpec.reqError;
                    if (req.onerror) req.onerror({ target: req });
                    pending--;
                    finishSoon();
                  });
                } else {
                  stagedOps.push({ type: 'put', store: storeName, key, val: structuredClone(val) });
                  finishSoon();
                }
                return req;
              },
              delete(key) {
                const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                stagedOps.push({ type: 'delete', store: storeName, key });
                finishSoon();
                return req;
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

test('idb-platform: aborted delete does not advance memory; retry persists across reload', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const indexedDB = createFakeIndexedDB();

  const p1 = await openIndexedDbPlatform({ dbName: 'abort-delete', indexedDB });
  await p1.fs.writeAtomic('note.txt', 'keep-until-deleted');

  const abortErr = Object.assign(new Error('Transaction aborted by browser'), { name: 'AbortError' });
  indexedDB.failNextWrite({ txError: abortErr, event: 'abort' });

  await assert.rejects(
    () => p1.fs.removeFile('note.txt'),
    (err) => err === abortErr && err.name === 'AbortError'
  );
  // Memory must NOT be ahead of IndexedDB after abort.
  assert.equal(await p1.fs.readText('note.txt'), 'keep-until-deleted');

  // Retrying the delete must actually commit to IndexedDB so the file stays gone after reload.
  await p1.fs.removeFile('note.txt');
  assert.equal(await p1.fs.stat('note.txt'), null);
  p1.close();

  const p2 = await openIndexedDbPlatform({ dbName: 'abort-delete', indexedDB });
  assert.equal(await p2.fs.stat('note.txt'), null, 'deleted file must not come back after reload');
  p2.close();
});

test('idb-platform: QuotaExceededError on writeAsset leaves memory clean so retry writes to IndexedDB', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const indexedDB = createFakeIndexedDB();

  const p1 = await openIndexedDbPlatform({ dbName: 'quota-asset', indexedDB });
  const lib = new Library(p1);
  const nbRel = await lib.createNotebook('', { title: 'Photos', paper: 'blank', pageCount: 1 });
  const imgBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 42, 43, 44]);

  const quotaErr = Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
  indexedDB.failNextWrite({ reqError: quotaErr, txError: null, event: 'abort' });

  await assert.rejects(
    () => lib.writeAsset(nbRel, imgBytes, 'png'),
    (err) => err === quotaErr && err.name === 'QuotaExceededError'
  );

  // Retry after freeing space: Library.writeAsset must NOT think the asset already exists in memory.
  const assetName = await lib.writeAsset(nbRel, imgBytes, 'png');
  assert.deepEqual(await p1.fs.readFile(`${nbRel}/${assetName}`), imgBytes);
  p1.close();

  // Reload from IndexedDB: asset must actually be persisted on disk.
  const p2 = await openIndexedDbPlatform({ dbName: 'quota-asset', indexedDB });
  assert.deepEqual(await p2.fs.readFile(`${nbRel}/${assetName}`), imgBytes);
  p2.close();
});

test('idb-platform: aborted overwrite, mkdir, rename, copy and remove leave memory unchanged', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const indexedDB = createFakeIndexedDB();

  const p1 = await openIndexedDbPlatform({ dbName: 'abort-ops', indexedDB });
  await p1.fs.writeAtomic('a/file.txt', 'v1');

  const e1 = Object.assign(new Error('abort overwrite'), { name: 'AbortError' });
  indexedDB.failNextWrite(e1);
  await assert.rejects(() => p1.fs.writeAtomic('a/file.txt', 'v2'), (err) => err === e1);
  assert.equal(await p1.fs.readText('a/file.txt'), 'v1');

  const e2 = Object.assign(new Error('abort mkdir'), { name: 'AbortError' });
  indexedDB.failNextWrite(e2);
  await assert.rejects(() => p1.fs.mkdir('ghost'), (err) => err === e2);
  assert.equal(await p1.fs.stat('ghost'), null);

  const e3 = Object.assign(new Error('abort rename'), { name: 'AbortError' });
  indexedDB.failNextWrite(e3);
  await assert.rejects(() => p1.fs.rename('a', 'b'), (err) => err === e3);
  assert.equal(await p1.fs.readText('a/file.txt'), 'v1');
  assert.equal(await p1.fs.stat('b'), null);

  const e4 = Object.assign(new Error('abort copy'), { name: 'AbortError' });
  indexedDB.failNextWrite(e4);
  await assert.rejects(() => p1.fs.copy('a', 'c'), (err) => err === e4);
  assert.equal(await p1.fs.stat('c'), null);

  const e5 = Object.assign(new Error('abort remove'), { name: 'AbortError' });
  indexedDB.failNextWrite(e5);
  await assert.rejects(() => p1.fs.remove('a'), (err) => err === e5);
  assert.equal(await p1.fs.readText('a/file.txt'), 'v1');

  p1.close();
});

// Minimal fake navigator.locks supporting exclusive + ifAvailable semantics.
function createFakeLocks() {
  const held = new Set();
  return {
    held,
    async request(name, optsOrCb, maybeCb) {
      const opts = typeof optsOrCb === 'function' ? {} : (optsOrCb || {});
      const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
      if (held.has(name)) {
        if (opts.ifAvailable) return cb(null);
        throw new Error('Unexpected blocking lock request in test');
      }
      held.add(name);
      try {
        return await cb({ name, mode: opts.mode || 'exclusive' });
      } finally {
        held.delete(name);
      }
    },
  };
}

test('idb-platform: second adapter on the same database becomes read-only and never writes (Web Locks)', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const indexedDB = createFakeIndexedDB();
  const locks = createFakeLocks();

  const p1 = await openIndexedDbPlatform({ dbName: 'multi-tab-locks', indexedDB, locks });
  assert.equal(p1.readOnly, false);
  const lib1 = new Library(p1);
  const nb1 = await lib1.createNotebook('', { title: 'Same', paper: 'lined', pageCount: 1 });
  const d1 = await lib1.readNotebook(nb1);
  await lib1.writePage(nb1, d1.pages[0].id, {
    strokes: [],
    texts: [{ id: 't1', x: 10, y: 10, w: 100, fs: 14, c: '#000', text: 'Tab 1 data' }],
    items: [],
  });

  // Second tab opens the same database while Tab 1 is still active.
  const p2 = await openIndexedDbPlatform({ dbName: 'multi-tab-locks', indexedDB, locks });
  assert.equal(p2.readOnly, true);
  const lib2 = new Library(p2);

  // Second tab can still read the snapshot, but must reject every write and never touch IndexedDB.
  const listed = await lib2.listFolder('');
  assert.equal(listed.notebooks.length, 1);
  assert.equal(listed.notebooks[0].title, 'Same');

  indexedDB.resetWriteTxCount();
  await assert.rejects(() => lib2.createNotebook('', { title: 'Same' }), { code: 'EROFS' });
  await assert.rejects(() => p2.fs.writeAtomic('evil.txt', 'overwrite'), { code: 'EROFS' });
  await assert.rejects(() => p2.fs.mkdir('dir2'), { code: 'EROFS' });
  await assert.rejects(() => p2.fs.remove(nb1), { code: 'EROFS' });
  await assert.rejects(() => p2.fs.rename(nb1, 'Other'), { code: 'EROFS' });
  await assert.rejects(() => p2.fs.copy(nb1, 'Copy'), { code: 'EROFS' });
  assert.equal(indexedDB.getWriteTxCount(), 0, 'read-only adapter must never start an IDB write transaction');

  p2.close();
  p1.close();

  // After Tab 1 closes, a newly opened Tab 3 acquires the writer lock and sees Tab 1's data intact.
  const p3 = await openIndexedDbPlatform({ dbName: 'multi-tab-locks', indexedDB, locks });
  assert.equal(p3.readOnly, false);
  const lib3 = new Library(p3);
  const pages3 = await lib3.readPages(nb1, [d1.pages[0].id]);
  assert.equal(pages3[d1.pages[0].id].texts[0].text, 'Tab 1 data');
  await p3.fs.writeAtomic('tab3.txt', 'ok');
  p3.close();
});

test('idb-platform: second adapter on the same database becomes read-only even without Web Locks', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const indexedDB = createFakeIndexedDB();

  const p1 = await openIndexedDbPlatform({ dbName: 'multi-tab-fallback', indexedDB, locks: null });
  const p2 = await openIndexedDbPlatform({ dbName: 'multi-tab-fallback', indexedDB, locks: null });
  assert.equal(p1.readOnly, false);
  assert.equal(p2.readOnly, true);

  await assert.rejects(() => p2.fs.writeAtomic('x.txt', 'no'), /another tab/i);
  p2.close();
  p1.close();

  const p3 = await openIndexedDbPlatform({ dbName: 'multi-tab-fallback', indexedDB, locks: null });
  assert.equal(p3.readOnly, false);
  await p3.fs.writeAtomic('x.txt', 'yes');
  assert.equal(await p3.fs.readText('x.txt'), 'yes');
  p3.close();
});

test('idb-platform: fs.batch makes case-only rename, title update and move atomic in one IDB transaction (crash-in-the-middle safe)', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const indexedDB = createFakeIndexedDB();

  const p1 = await openIndexedDbPlatform({ dbName: 'atomic-rename', indexedDB });
  assert.equal(typeof p1.fs.batch, 'function', 'idb-platform fs must expose batch(fn)');
  const lib = new Library(p1);

  const nbRel = await lib.createNotebook('', { title: 'Physics', paper: 'lined', pageCount: 1 });
  const folderB = await lib.createFolder('', 'Archive');

  // 1. Crash during case-only rename commit: neither .renaming nor partial rename survives.
  indexedDB.failNextWrite(Object.assign(new Error('crash during case-only rename'), { name: 'AbortError' }));
  await assert.rejects(() => lib.rename(nbRel, 'physics'), /crash during case-only rename/);
  assert.deepEqual((await p1.fs.list('')).map((e) => e.name), ['Archive', 'Physics']);
  assert.equal((await lib.readNotebook('Physics')).title, 'Physics');

  // 2. Crash mid-batch after intermediate .renaming step: zero IDB writes, no .renaming leftover.
  indexedDB.resetWriteTxCount();
  await assert.rejects(
    () => p1.fs.batch(async (txFs) => {
      await txFs.rename('Physics', 'physics.deadbeef.renaming');
      throw new Error('simulated crash mid-batch');
    }),
    /simulated crash mid-batch/
  );
  assert.equal(indexedDB.getWriteTxCount(), 0, 'aborted batch must not commit to IndexedDB');
  assert.deepEqual((await p1.fs.list('')).map((e) => e.name), ['Archive', 'Physics']);

  // 3. Successful case-only rename + notebook.json title update happens in ONE IDB transaction.
  indexedDB.resetWriteTxCount();
  const cased = await lib.rename('Physics', 'physics');
  assert.equal(cased, 'physics');
  assert.equal(indexedDB.getWriteTxCount(), 1, 'case-only rename + title update must commit in a single IDB transaction');
  assert.equal((await lib.readNotebook('physics')).title, 'physics');

  // 4. Crash during normal rename: neither new path nor stale title leaks.
  indexedDB.failNextWrite(Object.assign(new Error('crash during rename'), { name: 'AbortError' }));
  await assert.rejects(() => lib.rename('physics', 'Mechanics'), /crash during rename/);
  assert.deepEqual((await p1.fs.list('')).map((e) => e.name), ['Archive', 'physics']);
  assert.equal((await lib.readNotebook('physics')).title, 'physics');

  // 5. Move commits in one IDB transaction and rolls back cleanly on crash.
  indexedDB.failNextWrite(Object.assign(new Error('crash during move'), { name: 'AbortError' }));
  await assert.rejects(() => lib.move('physics', folderB), /crash during move/);
  assert.deepEqual((await p1.fs.list('')).map((e) => e.name), ['Archive', 'physics']);
  assert.deepEqual((await p1.fs.list('Archive')).map((e) => e.name), []);

  indexedDB.resetWriteTxCount();
  const moved = await lib.move('physics', folderB);
  assert.equal(moved, 'Archive/physics');
  assert.equal(indexedDB.getWriteTxCount(), 1, 'move must commit in a single IDB transaction');
  p1.close();

  // Reload from IndexedDB: verify final state has zero .renaming leftovers and exact title.
  const p2 = await openIndexedDbPlatform({ dbName: 'atomic-rename', indexedDB });
  assert.deepEqual((await p2.fs.list('')).map((e) => e.name), ['Archive']);
  assert.deepEqual((await p2.fs.list('Archive')).map((e) => e.name), ['physics']);
  const lib2 = new Library(p2);
  assert.equal((await lib2.readNotebook('Archive/physics')).title, 'physics');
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
