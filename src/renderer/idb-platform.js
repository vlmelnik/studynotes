// IndexedDB persistence wrapper around src/platform/memory.js.
//
// Keeps src/platform/memory.js pure (zero DOM/IDB dependencies) and inherits
// its full PlatformFs contract (path normalization, error codes, atomic writes,
// MD5/SHA hashing). On start-up, all stored files and folders are hydrated into
// memory; every mutating fs call stages its changes against a shadow copy,
// commits the exact key diff in a single IndexedDB readwrite transaction, and
// publishes to live memory only after the transaction commits.

import memoryMod from '../platform/memory.js';

const { createMemoryPlatform } = memoryMod;
const FILES_STORE = 'files';
const DIRS_STORE = 'dirs';

// Fallback in-context registry of active writers per IndexedDB instance when
// navigator.locks is unavailable (e.g. non-secure HTTP origins or Node tests).
const activeWritersByIdb = new WeakMap();

function readOnlyError() {
  const err = new Error('StudyNotes is open in another tab. This tab is read-only.');
  err.code = 'EROFS';
  return err;
}

function closedError() {
  const err = new Error('IndexedDB platform is closed.');
  err.code = 'ECLOSED';
  return err;
}

async function acquireWriterLock(indexedDB, dbName, locks, BroadcastChannelCtor) {
  const lockName = `studynotes-writer:${dbName}`;
  if (locks && typeof locks.request === 'function') {
    // Allow any synchronous close() in the same turn to finish releasing its lock.
    await Promise.resolve();
    return new Promise((resolve, reject) => {
      let releaseHold = null;
      let settled = false;
      const reqPromise = locks.request(lockName, { mode: 'exclusive', ifAvailable: true }, (lock) => {
        if (!lock) {
          if (!settled) {
            settled = true;
            resolve({ acquired: false, release: () => Promise.resolve() });
          }
          return;
        }
        return new Promise((releaseLock) => {
          releaseHold = releaseLock;
          if (!settled) {
            settled = true;
            resolve({
              acquired: true,
              release: () => {
                if (releaseHold) {
                  const fn = releaseHold;
                  releaseHold = null;
                  fn();
                }
                return Promise.resolve(reqPromise).catch(() => {});
              },
            });
          }
        });
      });
      Promise.resolve(reqPromise).catch((err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
    });
  }

  let writers = activeWritersByIdb.get(indexedDB);
  if (!writers) {
    writers = new Set();
    activeWritersByIdb.set(indexedDB, writers);
  }
  if (writers.has(dbName)) {
    return { acquired: false, release: () => {} };
  }
  writers.add(dbName);

  let channel = null;
  if (typeof BroadcastChannelCtor === 'function') {
    const myId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      channel = new BroadcastChannelCtor(lockName);
      const otherAlive = await new Promise((resolve) => {
        let done = false;
        const finish = (alive) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(alive);
        };
        const timer = setTimeout(() => finish(false), 80);
        channel.onmessage = (ev) => {
          const msg = ev && ev.data;
          if (!msg || msg.id === myId) return;
          if (msg.type === 'pong') finish(true);
        };
        channel.postMessage({ type: 'ping', id: myId });
      });
      if (otherAlive) {
        try { channel.close(); } catch { /* ignore */ }
        writers.delete(dbName);
        return { acquired: false, release: () => {} };
      }
      channel.onmessage = (ev) => {
        const msg = ev && ev.data;
        if (msg && msg.type === 'ping' && msg.id !== myId) {
          try { channel.postMessage({ type: 'pong', id: myId }); } catch { /* ignore */ }
        }
      };
    } catch {
      if (channel) { try { channel.close(); } catch { /* ignore */ } channel = null; }
    }
  }

  let released = false;
  return {
    acquired: true,
    release: () => {
      if (released) return;
      released = true;
      writers.delete(dbName);
      if (channel) {
        try { channel.close(); } catch { /* ignore */ }
        channel = null;
      }
    },
  };
}

function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data || 0);
}

function openDatabase(indexedDB, dbName) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(FILES_STORE)) db.createObjectStore(FILES_STORE);
      if (!db.objectStoreNames.contains(DIRS_STORE)) db.createObjectStore(DIRS_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error(`Failed to open IndexedDB "${dbName}"`));
  });
}

function readAllStore(db, storeName) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    let keys = null;
    let vals = null;
    let settled = false;
    let reqError = null;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const keysReq = store.getAllKeys();
    const valsReq = store.getAll();
    keysReq.onsuccess = () => { keys = keysReq.result; };
    keysReq.onerror = () => {
      if (!reqError && keysReq.error) reqError = keysReq.error;
      fail(keysReq.error || new Error(`Failed to read keys from ${storeName}`));
    };
    valsReq.onsuccess = () => { vals = valsReq.result; };
    valsReq.onerror = () => {
      if (!reqError && valsReq.error) reqError = valsReq.error;
      fail(valsReq.error || new Error(`Failed to read values from ${storeName}`));
    };
    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve([keys || [], vals || []]);
    };
    tx.onerror = () => fail(tx.error || reqError || new Error(`IndexedDB read transaction failed on ${storeName}`));
    tx.onabort = () => fail(tx.error || reqError || new Error(`IndexedDB read transaction aborted on ${storeName}`));
  });
}

function commitDiff(db, { putFiles = [], delFiles = [], putDirs = [], delDirs = [] }) {
  if (!putFiles.length && !delFiles.length && !putDirs.length && !delDirs.length) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([FILES_STORE, DIRS_STORE], 'readwrite');
    const fStore = tx.objectStore(FILES_STORE);
    const dStore = tx.objectStore(DIRS_STORE);
    let settled = false;
    let reqError = null;
    const watch = (req) => {
      if (req && typeof req === 'object') {
        req.onerror = () => { if (!reqError && req.error) reqError = req.error; };
      }
    };
    for (const key of delFiles) watch(fStore.delete(key));
    for (const [key, val] of putFiles) watch(fStore.put({ data: val.data, mtimeMs: val.mtimeMs }, key));
    for (const key of delDirs) watch(dStore.delete(key));
    for (const [key, val] of putDirs) watch(dStore.put({ mtimeMs: val.mtimeMs }, key));
    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    tx.onerror = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || reqError || new Error('IndexedDB write transaction failed'));
    };
    tx.onabort = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || reqError || new Error('IndexedDB write transaction aborted'));
    };
  });
}

function computeDiff(live, staged) {
  const delFiles = [];
  const putFiles = [];
  const delDirs = [];
  const putDirs = [];
  for (const k of live._files.keys()) {
    if (!staged._files.has(k)) delFiles.push(k);
  }
  for (const [k, v] of staged._files.entries()) {
    if (!live._files.has(k) || live._files.get(k) !== v) putFiles.push([k, v]);
  }
  for (const k of live._dirs.keys()) {
    if (!staged._dirs.has(k)) delDirs.push(k);
  }
  for (const [k, v] of staged._dirs.entries()) {
    if (!live._dirs.has(k) || live._dirs.get(k) !== v) putDirs.push([k, v]);
  }
  return { putFiles, delFiles, putDirs, delDirs };
}

function applyDiff(live, { putFiles, delFiles, putDirs, delDirs }) {
  for (const k of delFiles) live._files.delete(k);
  for (const [k, v] of putFiles) live._files.set(k, v);
  for (const k of delDirs) live._dirs.delete(k);
  for (const [k, v] of putDirs) live._dirs.set(k, v);
}

/**
 * Open an IndexedDB-backed Platform adapter layered over createMemoryPlatform.
 * Enforces a single active writer per database for the whole session via the
 * Web Locks API (with BroadcastChannel + in-context fallback). A second adapter
 * on the same database opens read-only (`readOnly: true`) and rejects writes.
 * Falls back to an unpersisted memory platform if IndexedDB is unavailable.
 */
export async function openIndexedDbPlatform({
  dbName = 'studynotes-library',
  indexedDB = globalThis.indexedDB,
  locks = globalThis.navigator && globalThis.navigator.locks,
  BroadcastChannel: BroadcastChannelCtor = globalThis.BroadcastChannel,
  now,
  uuid,
} = {}) {
  const mem = createMemoryPlatform({ now, uuid });
  if (!indexedDB) return { ...mem, readOnly: false, close: () => {} };

  const writerLock = await acquireWriterLock(indexedDB, dbName, locks, BroadcastChannelCtor);
  const readOnly = !writerLock.acquired;

  let db;
  try {
    db = await openDatabase(indexedDB, dbName);
    const [[dirKeys, dirVals], [fileKeys, fileVals]] = await Promise.all([
      readAllStore(db, DIRS_STORE),
      readAllStore(db, FILES_STORE),
    ]);
    for (let i = 0; i < dirKeys.length; i++) {
      const val = dirVals[i];
      if (typeof dirKeys[i] === 'string' && val) mem._dirs.set(dirKeys[i], { mtimeMs: Number(val.mtimeMs) || 0 });
    }
    for (let i = 0; i < fileKeys.length; i++) {
      const val = fileVals[i];
      if (typeof fileKeys[i] === 'string' && val) {
        mem._files.set(fileKeys[i], { data: toUint8Array(val.data), mtimeMs: Number(val.mtimeMs) || 0 });
      }
    }
  } catch (err) {
    if (db) { try { db.close(); } catch { /* ignore */ } }
    writerLock.release();
    throw err;
  }

  let closed = false;

  // Serialize mutating ops so memory state and IndexedDB transactions stay in strict lockstep.
  let queue = Promise.resolve();
  const enqueue = (fn) => {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  };

  // Stage mutations against a shadow copy of mem, commit the net diff to
  // IndexedDB in one transaction, and publish to live memory only on commit.
  const stageAndCommit = (fn) => enqueue(async () => {
    if (readOnly) throw readOnlyError();
    if (closed) throw closedError();
    const staged = createMemoryPlatform({ now: mem.now, uuid: mem.uuid });
    for (const [k, v] of mem._files.entries()) staged._files.set(k, v);
    for (const [k, v] of mem._dirs.entries()) staged._dirs.set(k, v);
    const result = await fn(staged.fs);
    const diff = computeDiff(mem, staged);
    await commitDiff(db, diff);
    applyDiff(mem, diff);
    return result;
  });

  const fs = {
    readFile: (p) => mem.fs.readFile(p),
    readText: (p) => mem.fs.readText(p),
    list: (dir, opts) => mem.fs.list(dir, opts),
    stat: (p) => mem.fs.stat(p),
    md5File: (p) => mem.fs.md5File(p),

    writeAtomic: (p, data) => stageAndCommit((txFs) => txFs.writeAtomic(p, data)),
    mkdirp: (p) => stageAndCommit((txFs) => txFs.mkdirp(p)),
    mkdir: (p) => stageAndCommit((txFs) => txFs.mkdir(p)),
    removeFile: (p) => stageAndCommit((txFs) => txFs.removeFile(p)),
    removeEmptyDir: (p) => stageAndCommit((txFs) => txFs.removeEmptyDir(p)),
    remove: (p) => stageAndCommit((txFs) => txFs.remove(p)),
    rename: (from, to) => stageAndCommit((txFs) => txFs.rename(from, to)),
    copy: (from, to) => stageAndCommit((txFs) => txFs.copy(from, to)),
    batch: (fn) => stageAndCommit(fn),
  };

  return {
    ...mem,
    fs,
    readOnly,
    close: () => {
      if (closed) return Promise.resolve();
      closed = true;
      try { db.close(); } catch { /* ignore */ }
      return Promise.resolve(writerLock.release());
    },
  };
}
