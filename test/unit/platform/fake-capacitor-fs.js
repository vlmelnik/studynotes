'use strict';
const { bytesToBase64, base64ToBytes } = require('../../../src/platform/capacitor');
const { md5Hex } = require('../../../src/shared/hash');

const TEMP_FILE_RE = /^\.sn-[0-9a-f]+\.tmp$/;

/**
 * Realistic in-memory fake of Capacitor 8's @capacitor/filesystem plugin API
 * (Android behaviour: Directory buckets, base64 binary payload, FileInfo shapes,
 * OS-PLUG-FILE-XXXX error codes from FilesystemErrors.kt, and ionfilesystem-android's
 * non-atomic delete-then-rename behaviour).
 */
function createFakeCapacitorFilesystem({ now = () => Date.now(), onAfterRenameDelete = null } = {}) {
  const roots = new Map();

  function bucket(directory = 'DATA') {
    if (!roots.has(directory)) roots.set(directory, { files: new Map(), dirs: new Map() });
    return roots.get(directory);
  }

  function clean(p) {
    return String(p || '').replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
  }

  function parentOf(p) {
    const i = p.lastIndexOf('/');
    return i < 0 ? '' : p.slice(0, i);
  }

  function baseOf(p) {
    const i = p.lastIndexOf('/');
    return i < 0 ? p : p.slice(i + 1);
  }

  function capErr(code, message) {
    const e = new Error(message);
    e.code = code;
    return e;
  }

  function isDir(b, p) { return p === '' || b.dirs.has(p); }

  function ensureParents(b, p) {
    if (!p) return;
    const segs = p.split('/');
    for (let i = 1; i <= segs.length; i++) {
      const cur = segs.slice(0, i).join('/');
      if (b.files.has(cur)) throw capErr('OS-PLUG-FILE-0013', `'mkdir' failed: '${cur}' is a file`);
      if (!b.dirs.has(cur)) b.dirs.set(cur, { mtime: now() });
    }
  }

  function subtree(b, p) {
    const out = [];
    const match = (k) => k === p || k.startsWith(p + '/');
    for (const [k, v] of b.dirs) if (match(k)) out.push([k, v, true]);
    for (const [k, v] of b.files) if (match(k)) out.push([k, v, false]);
    return out;
  }

  const fake = {
    _roots: roots,
    _bucket: bucket,
    _clean: clean,
    _parentOf: parentOf,
    _isDir: isDir,
    _ensureParents: ensureParents,
    _subtree: subtree,
    _now: now,
    onAfterRenameDelete,

    async stat({ path: p, directory = 'DATA' }) {
      const b = bucket(directory);
      const k = clean(p);
      if (b.files.has(k)) {
        const f = b.files.get(k);
        return { name: baseOf(k), type: 'file', size: f.data.length, mtime: f.mtime, ctime: f.mtime, uri: `file:///data/${directory}/${k}` };
      }
      if (isDir(b, k)) {
        const d = b.dirs.get(k);
        return { name: baseOf(k), type: 'directory', size: 0, mtime: d ? d.mtime : 1, ctime: d ? d.mtime : 1, uri: `file:///data/${directory}/${k}` };
      }
      throw capErr('OS-PLUG-FILE-0008', `'stat' failed because file at '${k}' does not exist.`);
    },

    async readFile({ path: p, directory = 'DATA', encoding, offset = 0, length = -1 }) {
      const b = bucket(directory);
      const k = clean(p);
      if (isDir(b, k)) throw capErr('OS-PLUG-FILE-0009', `'readFile' not supported for directories.`);
      const f = b.files.get(k);
      if (!f) throw capErr('OS-PLUG-FILE-0008', `'readFile' failed because file at '${k}' does not exist.`);
      const start = Math.max(0, Number(offset) || 0);
      const end = Number(length) > 0 ? Math.min(f.data.length, start + Number(length)) : f.data.length;
      const slice = start === 0 && end === f.data.length ? f.data : f.data.subarray(start, end);
      if (encoding === 'utf8') return { data: new TextDecoder('utf-8').decode(slice) };
      return { data: bytesToBase64(slice) };
    },

    async writeFile({ path: p, data, directory = 'DATA', encoding, recursive = false }) {
      const b = bucket(directory);
      const k = clean(p);
      if (isDir(b, k)) throw capErr('OS-PLUG-FILE-0009', `'writeFile' not supported for directories.`);
      const parent = parentOf(k);
      if (recursive) {
        ensureParents(b, parent);
      } else if (parent && !isDir(b, parent)) {
        throw capErr('OS-PLUG-FILE-0011', 'Missing parent directory – possibly recursive=false was passed.');
      }
      const bytes = encoding === 'utf8' ? new TextEncoder().encode(String(data)) : base64ToBytes(data);
      b.files.set(k, { data: bytes, mtime: now() });
      return { uri: `file:///data/${directory}/${k}` };
    },

    async appendFile({ path: p, data, directory = 'DATA', encoding }) {
      const b = bucket(directory);
      const k = clean(p);
      if (isDir(b, k)) throw capErr('OS-PLUG-FILE-0009', `'appendFile' not supported for directories.`);
      const parent = parentOf(k);
      if (parent && !isDir(b, parent)) {
        throw capErr('OS-PLUG-FILE-0011', 'Missing parent directory.');
      }
      const chunk = encoding === 'utf8' ? new TextEncoder().encode(String(data)) : base64ToBytes(data);
      const existing = b.files.get(k);
      if (!existing) {
        b.files.set(k, { data: chunk, mtime: now() });
      } else {
        const merged = new Uint8Array(existing.data.length + chunk.length);
        merged.set(existing.data, 0);
        merged.set(chunk, existing.data.length);
        b.files.set(k, { data: merged, mtime: now() });
      }
    },

    async deleteFile({ path: p, directory = 'DATA' }) {
      const b = bucket(directory);
      const k = clean(p);
      if (isDir(b, k)) throw capErr('OS-PLUG-FILE-0009', `'deleteFile' not supported for directories.`);
      if (!b.files.has(k)) throw capErr('OS-PLUG-FILE-0008', `'deleteFile' failed because file at '${k}' does not exist.`);
      b.files.delete(k);
    },

    async mkdir({ path: p, directory = 'DATA', recursive = false }) {
      const b = bucket(directory);
      const k = clean(p);
      if (isDir(b, k) || b.files.has(k)) throw capErr('OS-PLUG-FILE-0010', `Directory at '${k}' already exists, cannot be overwritten.`);
      const parent = parentOf(k);
      if (recursive) {
        ensureParents(b, k);
      } else {
        if (parent && !isDir(b, parent)) throw capErr('OS-PLUG-FILE-0011', 'Missing parent directory.');
        b.dirs.set(k, { mtime: now() });
      }
    },

    async rmdir({ path: p, directory = 'DATA', recursive = false }) {
      const b = bucket(directory);
      const k = clean(p);
      if (b.files.has(k)) throw capErr('OS-PLUG-FILE-0009', `'rmdir' not supported for files, only directories are supported.`);
      if (!b.dirs.has(k)) throw capErr('OS-PLUG-FILE-0008', `'rmdir' failed because file at '${k}' does not exist.`);
      const tree = subtree(b, k);
      if (!recursive && tree.length > 1) {
        throw capErr('OS-PLUG-FILE-0012', 'Cannot delete directory with children; received recursive=false but directory has contents.');
      }
      for (const [key, , d] of tree) (d ? b.dirs : b.files).delete(key);
    },

    async readdir({ path: p, directory = 'DATA' }) {
      const b = bucket(directory);
      const k = clean(p);
      if (b.files.has(k)) throw capErr('OS-PLUG-FILE-0009', `'readdir' not supported for files, only directories are supported.`);
      if (!isDir(b, k)) throw capErr('OS-PLUG-FILE-0008', `'readdir' failed because file at '${k}' does not exist.`);
      const prefix = k ? k + '/' : '';
      const isChild = (key) => key.startsWith(prefix) && key.length > prefix.length && !key.includes('/', prefix.length);
      const files = [];
      for (const [key, v] of b.dirs) {
        if (!isChild(key)) continue;
        files.push({ name: key.slice(prefix.length), type: 'directory', size: 0, mtime: v.mtime, ctime: v.mtime, uri: `file:///data/${directory}/${key}` });
      }
      for (const [key, v] of b.files) {
        if (!isChild(key)) continue;
        files.push({ name: key.slice(prefix.length), type: 'file', size: v.data.length, mtime: v.mtime, ctime: v.mtime, uri: `file:///data/${directory}/${key}` });
      }
      return { files };
    },

    async rename({ from, to, directory = 'DATA', toDirectory }) {
      const srcB = bucket(directory);
      const dstB = bucket(toDirectory || directory);
      const a = clean(from);
      const b = clean(to);
      const srcDir = srcB.dirs.has(a);
      const srcFile = srcB.files.has(a);
      if (!srcDir && !srcFile) throw capErr('OS-PLUG-FILE-0008', `'rename' failed because file at '${a}' does not exist.`);
      const dstParent = parentOf(b);
      if (dstParent && !isDir(dstB, dstParent)) throw capErr('OS-PLUG-FILE-0011', 'Missing parent directory.');
      if (dstB.dirs.has(b)) throw capErr('OS-PLUG-FILE-0010', `Directory at '${b}' already exists, cannot be overwritten.`);
      if (srcDir && dstB.files.has(b)) throw capErr('OS-PLUG-FILE-0009', `'rename' not supported for the provided source and destinations.`);
      // Faithful to ionfilesystem-android renameFile: deletes existing
      // destination file before moving source into place (non-atomic window).
      if (srcFile && dstB.files.has(b)) {
        dstB.files.delete(b);
        if (typeof fake.onAfterRenameDelete === 'function') {
          await fake.onAfterRenameDelete({ from: a, to: b, directory, toDirectory: toDirectory || directory });
        }
      }
      const moved = subtree(srcB, a);
      for (const [key, , d] of moved) (d ? srcB.dirs : srcB.files).delete(key);
      for (const [key, v, d] of moved) (d ? dstB.dirs : dstB.files).set(b + key.slice(a.length), v);
    },

    async copy({ from, to, directory = 'DATA', toDirectory }) {
      const srcB = bucket(directory);
      const dstB = bucket(toDirectory || directory);
      const a = clean(from);
      const b = clean(to);
      const f = srcB.files.get(a);
      if (!f) throw capErr('OS-PLUG-FILE-0008', `'copy' failed because file at '${a}' does not exist.`);
      const dstParent = parentOf(b);
      if (dstParent && !isDir(dstB, dstParent)) throw capErr('OS-PLUG-FILE-0011', 'Missing parent directory.');
      if (dstB.dirs.has(b)) throw capErr('OS-PLUG-FILE-0010', `Directory at '${b}' already exists, cannot be overwritten.`);
      dstB.files.set(b, { data: f.data.slice(), mtime: now() });
      return { uri: `file:///data/${toDirectory || directory}/${b}` };
    },

    async getUri({ path: p, directory = 'DATA' }) {
      const k = clean(p);
      return { uri: `file:///data/${directory}/${k}` };
    },
  };

  return fake;
}

/**
 * In-memory fake of the native SnFiles Capacitor plugin (SnFilesPlugin.java),
 * backed by the same storage buckets as createFakeCapacitorFilesystem().
 * Performs POSIX-style atomic replacement (never deletes destination first)
 * and records every fsynced path for test assertions.
 */
function createFakeSnFiles(fakeFs) {
  const synced = [];

  function posixErr(code, message) {
    const e = new Error(message);
    e.code = code;
    return e;
  }

  function validatePath(directory, relPath, allowRoot = false) {
    const dir = directory || 'DATA';
    if (dir !== 'DATA' && dir !== 'CACHE') {
      throw posixErr('EINVAL', `Unsupported directory: ${dir}`);
    }
    const k = fakeFs._clean(relPath);
    if (!k) throw posixErr('EINVAL', 'Path must specify an allowed root');
    const segs = k.split('/');
    for (const s of segs) {
      if (!s || s === '.' || s === '..') throw posixErr('EINVAL', `Invalid path segment in: ${relPath}`);
    }
    const rootSeg = segs[0];
    const allowed = dir === 'DATA' ? (rootSeg === 'library' || rootSeg === 'state') : rootSeg === 'export';
    if (!allowed) throw posixErr('EINVAL', `Path outside allowed roots (${dir}): ${relPath}`);
    if (!allowRoot && segs.length < 2) throw posixErr('EINVAL', `Refusing to target root directory: ${relPath}`);
    return { dir, k };
  }

  return {
    _synced: synced,

    async atomicWrite({ path: p, data, directory = 'DATA' }) {
      const { dir, k } = validatePath(directory, p, false);
      const b = fakeFs._bucket(dir);
      if (fakeFs._isDir(b, k)) throw posixErr('EISDIR', `is a directory: ${k}`);
      const parent = fakeFs._parentOf(k);
      if (parent) {
        const segs = parent.split('/');
        for (let i = 1; i <= segs.length; i++) {
          const cur = segs.slice(0, i).join('/');
          if (b.files.has(cur)) throw posixErr('ENOTDIR', `parent is a file: ${cur}`);
        }
        fakeFs._ensureParents(b, parent);
      }
      const bytes = base64ToBytes(data);
      synced.push(k);
      // Single atomic Map.set replaces existing entry without a missing window.
      b.files.set(k, { data: bytes, mtime: fakeFs._now() });
    },

    async atomicRename({ from, to, directory = 'DATA', sync = true }) {
      const { dir, k: a } = validatePath(directory, from, false);
      const { k: t } = validatePath(dir, to, false);
      const b = fakeFs._bucket(dir);
      const srcDir = b.dirs.has(a);
      const srcFile = b.files.has(a);
      if (!srcDir && !srcFile) throw posixErr('ENOENT', `no such file: ${a}`);
      const parent = fakeFs._parentOf(t);
      if (parent) fakeFs._ensureParents(b, parent);
      if (sync && srcFile) synced.push(a);
      // POSIX Os.rename: atomic replace on same filesystem (never deletes t first).
      const moved = fakeFs._subtree(b, a);
      for (const [key, , d] of moved) (d ? b.dirs : b.files).delete(key);
      for (const [key, v, d] of moved) (d ? b.dirs : b.files).set(t + key.slice(a.length), v);
    },

    async md5File({ path: p, directory = 'DATA' }) {
      const { dir, k } = validatePath(directory, p, false);
      const b = fakeFs._bucket(dir);
      if (fakeFs._isDir(b, k)) throw posixErr('EISDIR', `is a directory: ${k}`);
      const f = b.files.get(k);
      if (!f) throw posixErr('ENOENT', `no such file: ${k}`);
      return { md5: md5Hex(f.data) };
    },

    async cleanupTempFiles({ rootDir = '', directory = 'DATA' }) {
      const { dir, k: r } = validatePath(directory, rootDir, true);
      const b = fakeFs._bucket(dir);
      const prefix = r + '/';
      let removed = 0;
      for (const key of [...b.files.keys()]) {
        if (!key.startsWith(prefix)) continue;
        const base = key.slice(key.lastIndexOf('/') + 1);
        if (TEMP_FILE_RE.test(base)) {
          b.files.delete(key);
          removed++;
        }
      }
      return { removed };
    },
  };
}

module.exports = { createFakeCapacitorFilesystem, createFakeSnFiles };
