// IndexedDB persistence wrapper around src/platform/memory.js.
//
// Keeps src/platform/memory.js pure (zero DOM/IDB dependencies) and inherits
// its full PlatformFs contract (path normalization, error codes, atomic writes,
// MD5/SHA hashing). On start-up, all stored files and folders are hydrated into
// memory; every mutating fs call runs on the memory store first and commits the
// exact key diff in a single IndexedDB readwrite transaction before resolving.

import memoryMod from '../platform/memory.js';
import paths from '../shared/paths.js';

const { createMemoryPlatform } = memoryMod;
const FILES_STORE = 'files';
const DIRS_STORE = 'dirs';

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
    const keysReq = store.getAllKeys();
    const valsReq = store.getAll();
    keysReq.onsuccess = () => { keys = keysReq.result; };
    keysReq.onerror = () => reject(keysReq.error || new Error(`Failed to read keys from ${storeName}`));
    valsReq.onsuccess = () => { vals = valsReq.result; };
    valsReq.onerror = () => reject(valsReq.error || new Error(`Failed to read values from ${storeName}`));
    tx.oncomplete = () => resolve([keys || [], vals || []]);
    tx.onerror = () => reject(tx.error || new Error(`IndexedDB read transaction failed on ${storeName}`));
    tx.onabort = () => reject(tx.error || new Error(`IndexedDB read transaction aborted on ${storeName}`));
  });
}

function commitDiff(db, { putFiles = [], delFiles = [], putDirs = [], delDirs = [] }) {
  if (!putFiles.length && !delFiles.length && !putDirs.length && !delDirs.length) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([FILES_STORE, DIRS_STORE], 'readwrite');
    const fStore = tx.objectStore(FILES_STORE);
    const dStore = tx.objectStore(DIRS_STORE);
    for (const key of delFiles) fStore.delete(key);
    for (const [key, val] of putFiles) fStore.put({ data: val.data, mtimeMs: val.mtimeMs }, key);
    for (const key of delDirs) dStore.delete(key);
    for (const [key, val] of putDirs) dStore.put({ mtimeMs: val.mtimeMs }, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB write transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB write transaction aborted'));
  });
}

function ancestorDirs(dirPath) {
  if (!dirPath) return [];
  const segs = dirPath.split('/');
  const out = [];
  for (let i = 1; i <= segs.length; i++) out.push(segs.slice(0, i).join('/'));
  return out;
}

function keysUnder(map, prefix) {
  const out = [];
  for (const k of map.keys()) {
    if (k === prefix || k.startsWith(prefix + '/')) out.push(k);
  }
  return out;
}

/**
 * Open an IndexedDB-backed Platform adapter layered over createMemoryPlatform.
 * Falls back to an unpersisted memory platform if IndexedDB is unavailable.
 */
export async function openIndexedDbPlatform({
  dbName = 'studynotes-library',
  indexedDB = globalThis.indexedDB,
  now,
  uuid,
} = {}) {
  const mem = createMemoryPlatform({ now, uuid });
  if (!indexedDB) return { ...mem, close: () => {} };

  const db = await openDatabase(indexedDB, dbName);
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

  // Serialize mutating ops so memory state and IndexedDB transactions stay in strict lockstep.
  let queue = Promise.resolve();
  const enqueue = (fn) => {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  };

  const newAncestors = (dirPath, existingDirs) => {
    const added = [];
    for (const d of ancestorDirs(dirPath)) {
      if (!existingDirs.has(d) && mem._dirs.has(d)) added.push([d, mem._dirs.get(d)]);
    }
    return added;
  };

  const fs = {
    readFile: (p) => mem.fs.readFile(p),
    readText: (p) => mem.fs.readText(p),
    list: (dir, opts) => mem.fs.list(dir, opts),
    stat: (p) => mem.fs.stat(p),
    md5File: (p) => mem.fs.md5File(p),

    writeAtomic: (p, data) => enqueue(async () => {
      const n = paths.normalize(p);
      const parent = n ? paths.dirname(n) : '';
      const beforeDirs = new Set(ancestorDirs(parent).filter((d) => mem._dirs.has(d)));
      await mem.fs.writeAtomic(p, data);
      await commitDiff(db, {
        putFiles: [[n, mem._files.get(n)]],
        putDirs: newAncestors(parent, beforeDirs),
      });
    }),

    mkdirp: (p) => enqueue(async () => {
      const n = paths.normalize(p);
      const beforeDirs = new Set(ancestorDirs(n).filter((d) => mem._dirs.has(d)));
      await mem.fs.mkdirp(p);
      await commitDiff(db, { putDirs: newAncestors(n, beforeDirs) });
    }),

    mkdir: (p) => enqueue(async () => {
      const n = paths.normalize(p);
      await mem.fs.mkdir(p);
      await commitDiff(db, { putDirs: [[n, mem._dirs.get(n)]] });
    }),

    removeFile: (p) => enqueue(async () => {
      const n = paths.normalize(p);
      const existed = mem._files.has(n);
      await mem.fs.removeFile(p);
      if (existed) await commitDiff(db, { delFiles: [n] });
    }),

    removeEmptyDir: (p) => enqueue(async () => {
      const n = paths.normalize(p);
      await mem.fs.removeEmptyDir(p);
      await commitDiff(db, { delDirs: [n] });
    }),

    remove: (p) => enqueue(async () => {
      const n = paths.normalize(p);
      const oldFiles = n ? keysUnder(mem._files, n) : [];
      const oldDirs = n ? keysUnder(mem._dirs, n) : [];
      await mem.fs.remove(p);
      await commitDiff(db, { delFiles: oldFiles, delDirs: oldDirs });
    }),

    rename: (from, to) => enqueue(async () => {
      const a = paths.normalize(from);
      const b = paths.normalize(to);
      const oldFiles = a ? keysUnder(mem._files, a) : [];
      const oldDirs = a ? keysUnder(mem._dirs, a) : [];
      const parentB = b ? paths.dirname(b) : '';
      const beforeParentDirs = new Set(ancestorDirs(parentB).filter((d) => mem._dirs.has(d)));
      await mem.fs.rename(from, to);
      const newFileKeys = new Set(keysUnder(mem._files, b));
      const newDirKeys = new Set(keysUnder(mem._dirs, b));
      const putFiles = [...newFileKeys].map((k) => [k, mem._files.get(k)]);
      const putDirs = [
        ...newAncestors(parentB, beforeParentDirs),
        ...[...newDirKeys].map((k) => [k, mem._dirs.get(k)]),
      ];
      await commitDiff(db, {
        delFiles: oldFiles.filter((k) => !newFileKeys.has(k)),
        delDirs: oldDirs.filter((k) => !newDirKeys.has(k)),
        putFiles,
        putDirs,
      });
    }),

    copy: (from, to) => enqueue(async () => {
      const b = paths.normalize(to);
      const parentB = b ? paths.dirname(b) : '';
      const beforeParentDirs = new Set(ancestorDirs(parentB).filter((d) => mem._dirs.has(d)));
      await mem.fs.copy(from, to);
      const putFiles = keysUnder(mem._files, b).map((k) => [k, mem._files.get(k)]);
      const putDirs = [
        ...newAncestors(parentB, beforeParentDirs),
        ...keysUnder(mem._dirs, b).map((k) => [k, mem._dirs.get(k)]),
      ];
      await commitDiff(db, { putFiles, putDirs });
    }),
  };

  return {
    ...mem,
    fs,
    close: () => db.close(),
  };
}
