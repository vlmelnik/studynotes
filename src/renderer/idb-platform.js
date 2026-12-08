// IndexedDB persistence wrapper around src/platform/memory.js.
//
// Keeps src/platform/memory.js pure (zero DOM/IDB dependencies) and inherits
// its full PlatformFs contract (path normalization, error codes, atomic writes,
// MD5/SHA hashing). On start-up, all stored files and folders are hydrated into
// memory; every mutating fs call stages only the keys it touches in a
// copy-on-write overlay, commits that diff in a single IndexedDB readwrite
// transaction, and publishes to live memory only after the transaction commits.

import memoryMod from '../platform/memory.js';
import { toUint8Array } from './web-assets.js';

const { createMemoryPlatform } = memoryMod;
const FILES_STORE = 'files';
const DIRS_STORE = 'dirs';

export const NO_LOCKS_MESSAGE = 'This browser cannot guarantee safe saving – StudyNotes opens read-only';

function readOnlyError(reason) {
  const msg = reason === 'no-locks'
    ? NO_LOCKS_MESSAGE
    : 'StudyNotes is open in another tab. This tab is read-only.';
  const err = new Error(msg);
  err.code = 'EROFS';
  return err;
}

function closedError() {
  const err = new Error('IndexedDB platform is closed.');
  err.code = 'ECLOSED';
  return err;
}

async function acquireWriterLock(dbName, locks) {
  if (!locks || typeof locks.request !== 'function') {
    return { acquired: false, reason: 'no-locks', release: () => Promise.resolve() };
  }
  const lockName = `studynotes-writer:${dbName}`;
  // Allow any synchronous close() in the same turn to finish releasing its lock.
  await Promise.resolve();
  return new Promise((resolve, reject) => {
    let releaseHold = null;
    let settled = false;
    const reqPromise = locks.request(lockName, { mode: 'exclusive', ifAvailable: true }, (lock) => {
      if (!lock) {
        if (!settled) {
          settled = true;
          resolve({ acquired: false, reason: 'locked', release: () => Promise.resolve() });
        }
        return;
      }
      return new Promise((releaseLock) => {
        releaseHold = releaseLock;
        if (!settled) {
          settled = true;
          resolve({
            acquired: true,
            reason: null,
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
    let settled = false;
    let reqError = null;
    let syncError = null;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const watch = (req) => {
      if (req && typeof req === 'object') {
        req.onerror = () => { if (!reqError && req.error) reqError = req.error; };
      }
    };
    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      if (syncError) reject(syncError);
      else resolve();
    };
    tx.onerror = () => {
      fail(syncError || tx.error || reqError || new Error('IndexedDB write transaction failed'));
    };
    tx.onabort = () => {
      fail(syncError || tx.error || reqError || new Error('IndexedDB write transaction aborted'));
    };
    try {
      const fStore = tx.objectStore(FILES_STORE);
      const dStore = tx.objectStore(DIRS_STORE);
      for (const key of delFiles) watch(fStore.delete(key));
      for (const [key, val] of putFiles) watch(fStore.put({ data: val.data, mtimeMs: val.mtimeMs }, key));
      for (const key of delDirs) watch(dStore.delete(key));
      for (const [key, val] of putDirs) watch(dStore.put({ mtimeMs: val.mtimeMs }, key));
      // Commit now: a page that is going away never gets to the automatic commit.
      tx.commit?.();
    } catch (err) {
      syncError = err;
      try {
        if (typeof tx.abort === 'function') {
          tx.abort();
          return; // wait for tx.onabort (or tx.onerror) so partial writes never commit
        }
      } catch {
        // Transaction may already be inactive; reject with the original error below.
      }
      fail(syncError);
    }
  });
}

const DELETED = Symbol('deleted');

// Copy-on-write Map overlay: reads fall through to `base` in O(1), while writes
// and deletes record only the keys touched during a single staged operation.
class OverlayMap {
  constructor(base) {
    this.base = base;
    this.staged = new Map();
  }

  has(k) {
    if (this.staged.has(k)) return this.staged.get(k) !== DELETED;
    return this.base.has(k);
  }

  get(k) {
    if (this.staged.has(k)) {
      const v = this.staged.get(k);
      return v === DELETED ? undefined : v;
    }
    return this.base.get(k);
  }

  set(k, v) {
    this.staged.set(k, v);
    return this;
  }

  delete(k) {
    if (!this.has(k)) return false;
    if (this.base.has(k)) this.staged.set(k, DELETED);
    else this.staged.delete(k);
    return true;
  }

  *[Symbol.iterator]() {
    for (const [k, v] of this.base) {
      if (this.staged.has(k)) {
        const sv = this.staged.get(k);
        if (sv !== DELETED) yield [k, sv];
      } else {
        yield [k, v];
      }
    }
    for (const [k, sv] of this.staged) {
      if (sv !== DELETED && !this.base.has(k)) yield [k, sv];
    }
  }

  entries() { return this[Symbol.iterator](); }
  *keys() { for (const [k] of this) yield k; }
  *values() { for (const [, v] of this) yield v; }

  toDiff() {
    const put = [];
    const del = [];
    for (const [k, sv] of this.staged) {
      if (sv === DELETED) {
        if (this.base.has(k)) del.push(k);
      } else if (!this.base.has(k) || this.base.get(k) !== sv) {
        put.push([k, sv]);
      }
    }
    return { put, del };
  }
}

function applyDiff(live, { putFiles, delFiles, putDirs, delDirs }) {
  for (const k of delFiles) live._files.delete(k);
  for (const [k, v] of putFiles) live._files.set(k, v);
  for (const k of delDirs) live._dirs.delete(k);
  for (const [k, v] of putDirs) live._dirs.set(k, v);
}

/**
 * Open an IndexedDB-backed Platform adapter layered over createMemoryPlatform.
 * Requires the Web Locks API for writing so only one tab can write to a
 * database at a time. Without navigator.locks (or when another tab already
 * holds the lock), the adapter opens read-only (`readOnly: true`) and rejects
 * writes with EROFS. Falls back to an unpersisted memory platform if IndexedDB
 * is unavailable.
 */
export async function openIndexedDbPlatform({
  dbName = 'studynotes-library',
  indexedDB = globalThis.indexedDB,
  locks = globalThis.navigator && globalThis.navigator.locks,
  now,
  uuid,
} = {}) {
  const mem = createMemoryPlatform({ now, uuid });
  if (!indexedDB) return { ...mem, readOnly: false, readOnlyReason: null, close: () => Promise.resolve() };

  const writerLock = await acquireWriterLock(dbName, locks);
  const readOnly = !writerLock.acquired;
  const readOnlyReason = writerLock.reason || null;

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
  let lastStageStats = null;

  // The page is going away: it will not hear that a commit finished, so the
  // next write must not wait for that. IndexedDB still runs the transactions
  // in the order they were created.
  let leaving = false;
  let stopWaiting = null;
  const confirmed = (commit) => new Promise((resolve, reject) => {
    commit.then(resolve, (err) => {
      if (leaving) console.error('Could not save while leaving the page', err);
      reject(err);
    });
    if (leaving) resolve();
    else stopWaiting = resolve;
  });

  // Serialize mutating ops so memory state and IndexedDB transactions stay in strict lockstep.
  let queue = Promise.resolve();
  const enqueue = (fn) => {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  };

  // Stage mutations in a copy-on-write overlay (touching only affected keys),
  // commit the net diff to IndexedDB in one transaction, and publish to live
  // memory only after the transaction completes.
  const stageAndCommit = (fn) => enqueue(async () => {
    if (readOnly) throw readOnlyError(readOnlyReason);
    if (closed) throw closedError();
    const stagedFiles = new OverlayMap(mem._files);
    const stagedDirs = new OverlayMap(mem._dirs);
    const staged = createMemoryPlatform({
      now: mem.now,
      uuid: mem.uuid,
      files: stagedFiles,
      dirs: stagedDirs,
    });
    const result = await fn(staged.fs);
    const fileDiff = stagedFiles.toDiff();
    const dirDiff = stagedDirs.toDiff();
    const diff = {
      putFiles: fileDiff.put,
      delFiles: fileDiff.del,
      putDirs: dirDiff.put,
      delDirs: dirDiff.del,
    };
    lastStageStats = { files: stagedFiles.staged.size, dirs: stagedDirs.staged.size };
    await confirmed(commitDiff(db, diff));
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
    readOnlyReason,
    get _lastStageStats() { return lastStageStats; },
    leave: () => {
      leaving = true;
      stopWaiting?.();
    },
    close: () => {
      const shut = () => {
        if (closed) return Promise.resolve();
        closed = true;
        try { db.close(); } catch { /* ignore */ }
        return Promise.resolve(writerLock.release());
      };
      // While leaving, writes already asked for are started before closing.
      return leaving ? enqueue(shut) : shut();
    },
  };
}
