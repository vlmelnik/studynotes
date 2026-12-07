'use strict';
const { bytesToBase64, base64ToBytes } = require('../../../src/platform/capacitor');

/**
 * Realistic in-memory fake of Capacitor 8's @capacitor/filesystem plugin API
 * (Android behaviour: Directory buckets, base64 binary payload, FileInfo shapes,
 * and OS-PLUG-FILE-XXXX error codes from FilesystemErrors.kt).
 */
function createFakeCapacitorFilesystem({ now = () => Date.now() } = {}) {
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

  return {
    _roots: roots,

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

    async readFile({ path: p, directory = 'DATA', encoding }) {
      const b = bucket(directory);
      const k = clean(p);
      if (isDir(b, k)) throw capErr('OS-PLUG-FILE-0009', `'readFile' not supported for directories.`);
      const f = b.files.get(k);
      if (!f) throw capErr('OS-PLUG-FILE-0008', `'readFile' failed because file at '${k}' does not exist.`);
      if (encoding === 'utf8') return { data: new TextDecoder('utf-8').decode(f.data) };
      return { data: bytesToBase64(f.data) };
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
}

module.exports = { createFakeCapacitorFilesystem };
