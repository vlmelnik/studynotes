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
  let lastWriteOpCount = 0;
  let heldWrites = null; // write transactions waiting for releaseWrites()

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
    // Write transactions are created but report nothing back until released,
    // like those of a page that is already going away.
    holdWrites() {
      heldWrites = new Set();
    },
    releaseWrites() {
      const waiting = heldWrites;
      heldWrites = null;
      for (const finish of waiting) finish();
    },
    getWriteTxCount() {
      return writeTxCount;
    },
    getLastWriteOpCount() {
      return lastWriteOpCount;
    },
    resetWriteTxCount() {
      writeTxCount = 0;
      lastWriteOpCount = 0;
    },
    open(name) {
      let created = false;
      let dbEntry = databases.get(name);
      if (!dbEntry) {
        dbEntry = { stores: new Map() };
        databases.set(name, dbEntry);
        created = true;
      }
      let dbClosed = false;
      const db = {
        objectStoreNames: { contains: (s) => dbEntry.stores.has(s) },
        createObjectStore(s) {
          if (!dbEntry.stores.has(s)) dbEntry.stores.set(s, new Map());
          return {};
        },
        transaction(names, mode = 'readonly') {
          if (dbClosed) throw Object.assign(new Error('The database connection is closing.'), { name: 'InvalidStateError' });
          const storeList = Array.isArray(names) ? names : [names];
          const isWrite = mode === 'readwrite';
          if (isWrite) writeTxCount++;
          const failSpec = isWrite && nextWriteFailure ? nextWriteFailure() : null;
          if (failSpec) nextWriteFailure = null;
          const stagedOps = [];
          const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
          let pending = 0;
          let completed = false;
          let aborted = false;
          let failedReq = false;
          let queuedOps = 0;
          tx.abort = () => {
            if (completed || aborted) return;
            aborted = true;
            if (failSpec && failSpec.onAbortCalled) failSpec.onAbortCalled();
            const fireAbort = () => {
              if (completed) return;
              completed = true;
              tx.error = Object.assign(new Error('Transaction aborted'), { name: 'AbortError' });
              if (failSpec && failSpec.onAbortFinished) failSpec.onAbortFinished();
              if (tx.onabort) tx.onabort({ target: tx });
            };
            if (failSpec && failSpec.asyncAbortMs) setTimeout(fireAbort, failSpec.asyncAbortMs);
            else queueMicrotask(fireAbort);
          };
          const finishSoon = () => {
            queueMicrotask(() => {
              if (isWrite && heldWrites) { heldWrites.add(finishSoon); return; }
              if (!completed && !aborted && pending === 0) {
                completed = true;
                if (failSpec && !failSpec.syncThrow) {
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
                if (isWrite) lastWriteOpCount = stagedOps.length;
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
                queuedOps++;
                if (failSpec && failSpec.syncThrow && queuedOps >= (failSpec.afterOps || 1)) {
                  throw failSpec.syncThrow;
                }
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
                queuedOps++;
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
        close() { dbClosed = true; },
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

test('idb-platform persists files, binary data, folders, renames, copies and deletes across reloads', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const indexedDB = createFakeIndexedDB();
  const locks = createFakeLocks();

  // First session: create folders, text files, binary files, rename, copy, delete
  const p1 = await openIndexedDbPlatform({ dbName: 'test-sn', indexedDB, locks });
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
  await p1.close();

  // Second session (simulated reload): hydrate from the same IndexedDB
  const p2 = await openIndexedDbPlatform({ dbName: 'test-sn', indexedDB, locks });
  assert.equal(await p2.fs.readText('Math/Algebra/notebook.json'), JSON.stringify({ title: 'Algebra' }));
  assert.deepEqual(await p2.fs.readFile('Math/Algebra/assets/pic.png'), bin);
  assert.equal(await p2.fs.readText('Archive/AlgebraMoved/notebook.json'), JSON.stringify({ title: 'Algebra' }));
  assert.deepEqual(await p2.fs.readFile('Archive/AlgebraMoved/assets/pic.png'), bin);
  assert.deepEqual(await p2.fs.stat('EmptyFolder'), { dir: true, size: 0, mtimeMs: (await p2.fs.stat('EmptyFolder')).mtimeMs });
  assert.equal(await p2.fs.stat('Math/AlgebraCopy'), null);
  assert.equal(await p2.fs.stat('temp.txt'), null);
  assert.equal(await p2.fs.stat('Doomed'), null);
  assert.equal(await p2.fs.stat('TrashMe'), null);
  await p2.close();
});

test('idb-platform: aborted delete does not advance memory; retry persists across reload', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const indexedDB = createFakeIndexedDB();
  const locks = createFakeLocks();

  const p1 = await openIndexedDbPlatform({ dbName: 'abort-delete', indexedDB, locks });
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
  await p1.close();

  const p2 = await openIndexedDbPlatform({ dbName: 'abort-delete', indexedDB, locks });
  assert.equal(await p2.fs.stat('note.txt'), null, 'deleted file must not come back after reload');
  await p2.close();
});

test('idb-platform: QuotaExceededError on writeAsset leaves memory clean so retry writes to IndexedDB', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const indexedDB = createFakeIndexedDB();
  const locks = createFakeLocks();

  const p1 = await openIndexedDbPlatform({ dbName: 'quota-asset', indexedDB, locks });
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
  await p1.close();

  // Reload from IndexedDB: asset must actually be persisted on disk.
  const p2 = await openIndexedDbPlatform({ dbName: 'quota-asset', indexedDB, locks });
  assert.deepEqual(await p2.fs.readFile(`${nbRel}/${assetName}`), imgBytes);
  await p2.close();
});

test('idb-platform: aborted overwrite, mkdir, rename, copy and remove leave memory unchanged', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const indexedDB = createFakeIndexedDB();
  const locks = createFakeLocks();

  const p1 = await openIndexedDbPlatform({ dbName: 'abort-ops', indexedDB, locks });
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

  await p1.close();
});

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

test('idb-platform: without navigator.locks, opens read-only (no BroadcastChannel writer election) and rejects all writes', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const indexedDB = createFakeIndexedDB();
  const locks = createFakeLocks();

  // Seed a file while a proper Web Locks writer holds the DB.
  const writer = await openIndexedDbPlatform({ dbName: 'no-locks-ro', indexedDB, locks });
  assert.equal(writer.readOnly, false);
  await writer.fs.writeAtomic('hello.txt', 'persisted');
  await writer.close();

  // Even if BroadcastChannel exists, missing navigator.locks must open read-only.
  let bcUsed = false;
  class FakeBroadcastChannel {
    constructor() { bcUsed = true; }
    postMessage() {}
    close() {}
  }

  indexedDB.resetWriteTxCount();
  const ro1 = await openIndexedDbPlatform({
    dbName: 'no-locks-ro',
    indexedDB,
    locks: null,
    BroadcastChannel: FakeBroadcastChannel,
  });
  const ro2 = await openIndexedDbPlatform({
    dbName: 'no-locks-ro',
    indexedDB,
    locks: {},
    BroadcastChannel: FakeBroadcastChannel,
  });
  assert.equal(bcUsed, false, 'BroadcastChannel writer election must be removed');
  assert.equal(ro1.readOnly, true);
  assert.equal(ro1.readOnlyReason, 'no-locks');
  assert.equal(ro2.readOnly, true);
  assert.equal(ro2.readOnlyReason, 'no-locks');

  // Existing data remains readable.
  assert.equal(await ro1.fs.readText('hello.txt'), 'persisted');
  assert.equal(await ro2.fs.readText('hello.txt'), 'persisted');

  // Every write rejects with EROFS and the clear read-only message, with zero IDB write transactions.
  const expectedMsg = /This browser cannot guarantee safe saving – StudyNotes opens read-only/;
  await assert.rejects(() => ro1.fs.writeAtomic('x.txt', 'no'), (err) => err.code === 'EROFS' && expectedMsg.test(err.message));
  await assert.rejects(() => ro1.fs.mkdir('dir'), (err) => err.code === 'EROFS' && expectedMsg.test(err.message));
  await assert.rejects(() => ro1.fs.removeFile('hello.txt'), (err) => err.code === 'EROFS' && expectedMsg.test(err.message));
  await assert.rejects(() => ro2.fs.writeAtomic('y.txt', 'no'), (err) => err.code === 'EROFS' && expectedMsg.test(err.message));
  assert.equal(indexedDB.getWriteTxCount(), 0, 'read-only adapter without Web Locks must never write to IDB');

  await ro2.close();
  await ro1.close();
});

test('idb-platform: fs.batch makes case-only rename, title update and move atomic in one IDB transaction (crash-in-the-middle safe)', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const indexedDB = createFakeIndexedDB();
  const locks = createFakeLocks();

  const p1 = await openIndexedDbPlatform({ dbName: 'atomic-rename', indexedDB, locks });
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
  await p1.close();

  // Reload from IndexedDB: verify final state has zero .renaming leftovers and exact title.
  const p2 = await openIndexedDbPlatform({ dbName: 'atomic-rename', indexedDB, locks });
  assert.deepEqual((await p2.fs.list('')).map((e) => e.name), ['Archive']);
  assert.deepEqual((await p2.fs.list('Archive')).map((e) => e.name), ['physics']);
  const lib2 = new Library(p2);
  assert.equal((await lib2.readNotebook('Archive/physics')).title, 'physics');
  await p2.close();
});

test('idb-platform: single-page write on a library with thousands of entries stages only touched keys (no full-library scan/copy)', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const indexedDB = createFakeIndexedDB();
  const locks = createFakeLocks();

  const p = await openIndexedDbPlatform({ dbName: 'big-library-incremental', indexedDB, locks });
  const lib = new Library(p);

  // Seed >2400 files and >600 dirs in one batch so the library has thousands of entries.
  const targetNb = 'Book000';
  const targetPageId = 'pg000001';
  await p.fs.batch(async (txFs) => {
    for (let b = 0; b < 200; b++) {
      const nb = `Book${String(b).padStart(3, '0')}`;
      await txFs.writeAtomic(`${nb}/notebook.json`, JSON.stringify({
        version: 1,
        id: `nb${b}`,
        title: nb,
        pages: Array.from({ length: 10 }, (_, j) => ({ id: `pg${String(b).padStart(3, '0')}${String(j).padStart(3, '0')}` })),
      }));
      await txFs.mkdirp(`${nb}/pages`);
      for (let j = 0; j < 10; j++) {
        const pid = `pg${String(b).padStart(3, '0')}${String(j).padStart(3, '0')}`;
        await txFs.writeAtomic(`${nb}/pages/${pid}.json`, '{"strokes":[],"texts":[],"items":[]}');
      }
    }
  });
  assert.ok(p._files.size >= 2200, `expected >2200 files, got ${p._files.size}`);
  assert.ok(p._dirs.size >= 400, `expected >400 dirs, got ${p._dirs.size}`);

  // Instrument live maps to count any iteration over the full library store.
  let baseIterations = 0;
  for (const map of [p._files, p._dirs]) {
    for (const key of ['entries', 'keys', 'values', Symbol.iterator]) {
      const orig = map[key].bind(map);
      map[key] = function* (...args) {
        for (const item of orig(...args)) {
          baseIterations++;
          yield item;
        }
      };
    }
    const origForEach = map.forEach.bind(map);
    map.forEach = function (cb, thisArg) {
      return origForEach((v, k, m) => {
        baseIterations++;
        return cb.call(thisArg, v, k, m);
      });
    };
  }

  // Single-page autosave on an existing page must touch ONLY 1 staged file key, 0 dir keys, 0 base iterations.
  indexedDB.resetWriteTxCount();
  await lib.writePage(targetNb, targetPageId, {
    strokes: [{ id: 's1', t: 'pen', c: '#000', s: 2, p: [1, 2, 0.5, 3, 4, 0.5] }],
    texts: [],
    items: [],
  });
  assert.equal(baseIterations, 0, `single-page write must not scan the whole library (scanned ${baseIterations} entries)`);
  assert.ok(p._lastStageStats, 'platform must report _lastStageStats for staged key count');
  assert.equal(p._lastStageStats.files, 1, `expected 1 staged file key, got ${p._lastStageStats.files}`);
  assert.equal(p._lastStageStats.dirs, 0, `expected 0 staged dir keys, got ${p._lastStageStats.dirs}`);
  assert.equal(indexedDB.getWriteTxCount(), 1);
  assert.equal(indexedDB.getLastWriteOpCount(), 1);

  // Removing an empty page also touches only 1 staged file key and 0 base iterations.
  indexedDB.resetWriteTxCount();
  await lib.writePage(targetNb, targetPageId, { strokes: [], texts: [], items: [] });
  assert.equal(baseIterations, 0, `empty-page delete must not scan the whole library (scanned ${baseIterations} entries)`);
  assert.equal(p._lastStageStats.files, 1);
  assert.equal(p._lastStageStats.dirs, 0);
  assert.equal(indexedDB.getWriteTxCount(), 1);
  assert.equal(indexedDB.getLastWriteOpCount(), 1);

  // Write a brand-new page and verify persistence across reload.
  const freshPageId = 'pg999999';
  await lib.writePage(targetNb, freshPageId, {
    strokes: [],
    texts: [{ id: 't1', x: 0, y: 0, w: 100, fs: 14, c: '#000', text: 'Incremental save' }],
    items: [],
  });
  assert.equal(baseIterations, 0);
  assert.equal(p._lastStageStats.files, 1);
  assert.equal(p._lastStageStats.dirs, 0);
  await p.close();

  const p2 = await openIndexedDbPlatform({ dbName: 'big-library-incremental', indexedDB, locks });
  const lib2 = new Library(p2);
  assert.equal((await lib2.readPage(targetNb, freshPageId)).texts[0].text, 'Incremental save');
  assert.equal(await p2.fs.stat(`${targetNb}/pages/${targetPageId}.json`), null);
  await p2.close();
});

test('idb-platform: synchronous throw mid-batch aborts transaction, waits for abort, keeps original error, and leaves IDB and memory unchanged', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const indexedDB = createFakeIndexedDB();
  const locks = createFakeLocks();

  const p1 = await openIndexedDbPlatform({ dbName: 'sync-throw-batch', indexedDB, locks });
  await p1.fs.writeAtomic('old/note.txt', 'precious-data');
  await p1.fs.writeAtomic('old/second.txt', 'also-precious');

  const cloneErr = Object.assign(new Error('Failed to clone value'), { name: 'DataCloneError' });
  let abortCalled = false;
  let abortFinished = false;
  // Rename queues delFiles first (old/note.txt, old/second.txt), then putFiles.
  // Throwing synchronously on op #3 (first put after deletes) must abort the tx so
  // the earlier deletes do NOT commit to IndexedDB.
  indexedDB.failNextWrite({
    syncThrow: cloneErr,
    afterOps: 3,
    asyncAbortMs: 15,
    onAbortCalled: () => { abortCalled = true; },
    onAbortFinished: () => { abortFinished = true; },
  });

  let caught = null;
  let abortFinishedBeforeReject = false;
  try {
    await p1.fs.rename('old', 'renamed');
  } catch (err) {
    caught = err;
    abortFinishedBeforeReject = abortFinished;
  }

  // Wait briefly so any un-aborted auto-commit microtask would have flushed.
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(caught, cloneErr, 'must rethrow the original synchronous error');
  assert.equal(abortCalled, true, 'must call tx.abort() when queuing throws synchronously');
  assert.equal(abortFinishedBeforeReject, true, 'must wait for tx abort to complete before rejecting');

  // Memory must remain unchanged.
  assert.equal(await p1.fs.readText('old/note.txt'), 'precious-data');
  assert.equal(await p1.fs.readText('old/second.txt'), 'also-precious');
  assert.equal(await p1.fs.stat('renamed'), null);
  await p1.close();

  // Reload from IndexedDB: earlier deletes must NOT have committed.
  const p2 = await openIndexedDbPlatform({ dbName: 'sync-throw-batch', indexedDB, locks });
  assert.equal(await p2.fs.readText('old/note.txt'), 'precious-data', 'old file must still exist in IndexedDB');
  assert.equal(await p2.fs.readText('old/second.txt'), 'also-precious', 'second old file must still exist in IndexedDB');
  assert.equal(await p2.fs.stat('renamed'), null, 'new path must not exist in IndexedDB');
  await p2.close();
});

let contractSeq = 0;
contract('idb-platform', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const platform = await openIndexedDbPlatform({
    dbName: `contract-${++contractSeq}`,
    indexedDB: createFakeIndexedDB(),
    locks: createFakeLocks(),
  });
  return { platform, cleanup: () => platform.close() };
});

// Everything that can still run on a page that is going away has run.
const settle = () => new Promise((r) => setImmediate(r));

test('idb-platform: after leave(), writes do not wait for commit events and close() comes after the queued ones', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const indexedDB = createFakeIndexedDB();
  const locks = createFakeLocks();
  const p1 = await openIndexedDbPlatform({ dbName: 'leave', indexedDB, locks });
  indexedDB.resetWriteTxCount();
  indexedDB.holdWrites();
  const inFlight = p1.fs.writeAtomic('a.txt', '1');
  const queued = p1.fs.writeAtomic('b.txt', '2');
  await settle();
  assert.equal(indexedDB.getWriteTxCount(), 1, 'normally one write at a time');

  p1.leave();
  const chain = inFlight.then(() => p1.fs.writeAtomic('c.txt', '3'));
  const closing = chain.then(() => p1.close());
  await Promise.all([queued, closing]);
  assert.equal(indexedDB.getWriteTxCount(), 3);

  indexedDB.releaseWrites();
  const p2 = await openIndexedDbPlatform({ dbName: 'leave', indexedDB, locks });
  assert.equal(p2.readOnly, false, 'the writer lock was released');
  assert.deepEqual(await Promise.all(['a.txt', 'b.txt', 'c.txt'].map((f) => p2.fs.readText(f))), ['1', '2', '3']);
  await p2.close();

  // close() straight after leave(): what was already asked for is still written.
  const p3 = await openIndexedDbPlatform({ dbName: 'leave', indexedDB, locks });
  indexedDB.holdWrites();
  const writes = [p3.fs.writeAtomic('d.txt', '4'), p3.fs.writeAtomic('e.txt', '5')];
  p3.leave();
  await Promise.all([...writes, p3.close()]);
  await assert.rejects(p3.fs.writeAtomic('f.txt', '6'), { code: 'ECLOSED' });
  indexedDB.releaseWrites();
});

test('installWebApi: an edit followed at once by a reload is saved, with a save in flight, and nothing is logged', async () => {
  const { openIndexedDbPlatform } = await loadIdbPlatform();
  const { installWebApi } = await import('../../../src/renderer/api-local.js');
  const { flushAppWork } = await import('../../../src/renderer/android-bridge.js');
  const indexedDB = createFakeIndexedDB();
  const locks = createFakeLocks();
  const listeners = new Map();
  const prevWindow = globalThis.window;
  const prevError = console.error;
  const logged = [];
  globalThis.window = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };
  let installed;
  try {
    let app = null;
    installed = await installWebApi({
      indexedDB,
      locks,
      blobUrlApi: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
      saveOnLeave: () => flushAppWork(app),
    });
    const { api } = installed;
    const rel = await api.createNotebook('', { title: 'Leave', paper: 'blank', pageCount: 2 });
    const nb = await api.readNotebook(rel);
    const [one, two] = nb.pages.map((page) => page.id);
    const drawing = (id) => ({ strokes: [{ id, tool: 'pen', color: '#000000', size: 2, p: [1, 1, 0.5, 9, 9, 0.5] }] });

    console.error = (...a) => logged.push(a.map(String).join(' '));
    indexedDB.resetWriteTxCount();
    indexedDB.holdWrites();
    const autosave = api.writePage(rel, one, drawing('first'));
    // What Editor.flush() does: wait for the running save, then write the rest.
    app = {
      editors: [{ editor: { async flush() {
        await autosave;
        await api.writePage(rel, two, drawing('second'));
        await api.writeNotebook(rel, { ...nb, title: 'Renamed just before leaving' });
      } } }],
    };
    await settle();
    listeners.get('pagehide')({ persisted: false });
    await settle();
    assert.equal(indexedDB.getWriteTxCount(), 3, 'every write started before the page is gone');
    assert.deepEqual(logged, []);
    await assert.rejects(installed.platform.fs.writeAtomic('late.txt', 'x'), { code: 'ECLOSED' }, 'the database is closed after the save');

    indexedDB.releaseWrites();
    const reloaded = await openIndexedDbPlatform({ indexedDB, locks });
    const library = new Library(reloaded, '');
    assert.equal((await library.readPage(rel, one)).strokes.length, 1);
    assert.equal((await library.readPage(rel, two)).strokes.length, 1);
    assert.equal((await library.readNotebook(rel)).title, 'Renamed just before leaving');
    await reloaded.close();
  } finally {
    console.error = prevError;
    if (installed) installed.dispose();
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});
