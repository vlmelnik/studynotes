'use strict';
// Capacitor platform adapter: implements Platform (./types.js) on top of
// @capacitor/filesystem (Directory.Data, default rootDir 'library') and the
// native SnFiles plugin (atomic write + FileDescriptor.sync() + Os.rename()
// + streaming native MD5).
//
// Pure JS with no Node, Electron, or DOM globals (checked by
// test/unit/platform/platform-guard.test.js).

const paths = require('../shared/paths');
const { md5Hex, sha1Hex, sha256Hex, createMd5 } = require('../shared/hash');

const utf8 = new TextEncoder();

const WRITE_CHUNK_BYTES = 768 * 1024; // 768 KiB (multiple of 3 for clean base64 chunks)
const HASH_CHUNK_BYTES = 256 * 1024;  // 256 KiB bounded reads for fallback md5File
const LIST_RETRY_ATTEMPTS = 4;
const TEMP_FILE_RE = /^\.sn-[0-9a-f]+\.tmp$/;

// Checked by tag, not instanceof (cross-realm safe, same as memory.js).
const isBytes = (x) => ArrayBuffer.isView(x) && Object.prototype.toString.call(x) === '[object Uint8Array]';

function toBytes(data, what) {
  if (typeof data === 'string') return utf8.encode(data);
  if (isBytes(data)) return data;
  throw new TypeError(`${what}: expected a Uint8Array or a string`);
}

function fsError(code, message, cause) {
  const err = new Error(`${code}: ${message}`, cause ? { cause } : undefined);
  err.code = code;
  return err;
}

function sleep(ms) {
  if (typeof globalThis.setTimeout === 'function') {
    return new Promise((r) => globalThis.setTimeout(r, ms));
  }
  return Promise.resolve();
}

// ---------------------------------------------------------------- base64

const B64_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_REV = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHA.length; i++) B64_REV[B64_ALPHA.charCodeAt(i)] = i;

/**
 * Encode a Uint8Array to standard base64. Uses chunked native btoa when
 * available (~9x faster than JS char concatenation) with a pure-JS fallback
 * for bare runtimes without btoa.
 */
function bytesToBase64(bytes) {
  const len = bytes.length;
  if (!len) return '';
  const CHUNK = 0x6000; // multiple of 3 (24 KiB) so non-final chunks have no '=' padding
  if (typeof globalThis.btoa === 'function') {
    const btoaFn = globalThis.btoa;
    const parts = [];
    for (let start = 0; start < len; start += CHUNK) {
      const sub = bytes.subarray(start, Math.min(start + CHUNK, len));
      parts.push(btoaFn(String.fromCharCode.apply(null, sub)));
    }
    return parts.length === 1 ? parts[0] : parts.join('');
  }
  const parts = [];
  for (let start = 0; start < len; start += CHUNK) {
    const end = Math.min(start + CHUNK, len);
    let s = '';
    let i = start;
    for (; i + 2 < end; i += 3) {
      const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      s += B64_ALPHA[(n >>> 18) & 63] + B64_ALPHA[(n >>> 12) & 63] + B64_ALPHA[(n >>> 6) & 63] + B64_ALPHA[n & 63];
    }
    if (i < end) {
      const a = bytes[i];
      const b = i + 1 < end ? bytes[i + 1] : 0;
      const n = (a << 16) | (b << 8);
      s += B64_ALPHA[(n >>> 18) & 63] + B64_ALPHA[(n >>> 12) & 63];
      s += i + 1 < end ? B64_ALPHA[(n >>> 6) & 63] + '=' : '==';
    }
    parts.push(s);
  }
  return parts.length === 1 ? parts[0] : parts.join('');
}

/** Decode standard base64 (ignoring whitespace) to a plain Uint8Array. */
function base64ToBytes(b64) {
  const str = String(b64 || '');
  if (!str) return new Uint8Array(0);
  // Strip any optional data: prefix (defensive for web plugin fallback).
  const comma = str.startsWith('data:') ? str.indexOf(',') : -1;
  const raw = comma >= 0 ? str.slice(comma + 1) : str;
  if (typeof globalThis.atob === 'function') {
    const clean = /\s/.test(raw) ? raw.replace(/\s+/g, '') : raw;
    if (!clean) return new Uint8Array(0);
    const bin = globalThis.atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const out = new Uint8Array(Math.floor((raw.length * 3) / 4));
  let pos = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 61 /* '=' */) break;
    if (c <= 32) continue; // skip whitespace / newlines
    const v = c < 128 ? B64_REV[c] : -1;
    if (v < 0) throw new Error('Invalid base64 character');
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[pos++] = (acc >>> bits) & 0xff;
    }
  }
  return pos === out.length ? out : out.slice(0, pos);
}

// ---------------------------------------------------------------- random / hash

function randomBytes(n) {
  const c = globalThis.crypto;
  const b = new Uint8Array(n);
  if (c && typeof c.getRandomValues === 'function') {
    for (let i = 0; i < b.length; i += 65536) c.getRandomValues(b.subarray(i, i + 65536));
  } else {
    for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256);
  }
  return b;
}

function bufHex(result) {
  let s = '';
  for (const b of new Uint8Array(result)) s += (b < 16 ? '0' : '') + b.toString(16);
  return s;
}

function randomUuid() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  let s = '';
  for (let i = 0; i < 16; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16) + ([3, 5, 7, 9].includes(i) ? '-' : '');
  return s;
}

// ---------------------------------------------------------------- error mapping

const POSIX_CODES = new Set([
  'ENOENT', 'EEXIST', 'EISDIR', 'ENOTDIR', 'ENOTEMPTY', 'EINVAL', 'EACCES', 'ENOSPC', 'EXDEV',
]);

/**
 * Map Capacitor @capacitor/filesystem v8 and SnFiles error codes to POSIX
 * codes. Never regex-matches arbitrary error messages that may contain user
 * file or folder names.
 */
function classifyError(err) {
  if (!err) return '';
  const code = typeof err.code === 'string' ? err.code : '';
  if (POSIX_CODES.has(code)) return code;
  if (code === 'OS-PLUG-FILE-0008' || code === 'OS-PLUG-FILE-0011') return 'ENOENT';
  if (code === 'OS-PLUG-FILE-0010') return 'EEXIST';
  if (code === 'OS-PLUG-FILE-0012') return 'ENOTEMPTY';
  if (code === 'OS-PLUG-FILE-0007') return 'EACCES';
  if (code === 'OS-PLUG-FILE-0005' || code === 'OS-PLUG-FILE-0006') return 'EINVAL';
  // OS-PLUG-FILE-0009 (FilesystemErrors.notAllowed) uses fixed messages with
  // no user paths to distinguish directory vs file misuse.
  if (code === 'OS-PLUG-FILE-0009') {
    const msg = String(err.message || '');
    if (/not supported for files|only directories are supported/i.test(msg)) return 'ENOTDIR';
    if (/not supported for directories/i.test(msg)) return 'EISDIR';
    return 'EINVAL';
  }
  return '';
}

function normalizeError(err, fallbackCode) {
  const code = classifyError(err) || fallbackCode;
  if (!code) return err;
  if (err instanceof Error && err.code === code) return err;
  return fsError(code, (err && err.message) || String(err), err);
}

// ---------------------------------------------------------------- platform

/**
 * Create a Platform adapter backed by Capacitor's Filesystem plugin and the
 * native SnFiles plugin.
 *
 * @param {object} opts
 * @param {import('@capacitor/filesystem').FilesystemPlugin} opts.Filesystem
 * @param {object} [opts.SnFiles]           native SnFiles plugin (atomicWrite, atomicRename, md5File, cleanupTempFiles)
 * @param {(uri: string) => string} [opts.convertFileSrc] Capacitor.convertFileSrc for zero-base64 reads
 * @param {typeof fetch} [opts.fetch]       fetch function paired with convertFileSrc
 * @param {string} [opts.directory='DATA']  Capacitor Directory enum value
 * @param {string} [opts.rootDir='library'] folder inside `directory` holding the library
 * @param {number} [opts.writeChunkBytes]   chunk size for large writes (default 768 KiB)
 * @param {number} [opts.hashChunkBytes]    chunk size for fallback md5File (default 256 KiB)
 * @param {() => number} [opts.now]
 * @param {() => string} [opts.uuid]
 * @returns {import('./types').Platform & { cleanupTempFiles: () => Promise<number> }}
 */
function createCapacitorPlatform({
  Filesystem,
  SnFiles = null,
  convertFileSrc = null,
  fetch: fetchFn = null,
  directory = 'DATA',
  rootDir = 'library',
  writeChunkBytes = WRITE_CHUNK_BYTES,
  hashChunkBytes = HASH_CHUNK_BYTES,
  now = () => Date.now(),
  uuid = randomUuid,
} = {}) {
  if (!Filesystem || typeof Filesystem.readFile !== 'function') {
    throw new TypeError('createCapacitorPlatform requires a Capacitor Filesystem plugin');
  }
  if (!SnFiles || typeof SnFiles.atomicWrite !== 'function' || typeof SnFiles.atomicRename !== 'function') {
    throw new Error('createCapacitorPlatform requires the native SnFiles plugin for atomic file writes');
  }

  const root = rootDir ? paths.normalize(rootDir) : '';
  const randomHex = (n) => bufHex(randomBytes(n));
  const useFetch = typeof convertFileSrc === 'function' && typeof fetchFn === 'function';
  const stats = {
    fetchReads: 0,
    fetchReadFallbacks: 0,
    bridgeReads: 0,
    fetchMd5: 0,
  };

  function fullPath(p) {
    const n = paths.normalize(p);
    if (!root) return n;
    return n ? `${root}/${n}` : root;
  }

  function targetPath(p, op) {
    const n = paths.normalize(p);
    if (!n) throw new Error(`${op}: refusing to act on the library root`);
    return { n, full: root ? `${root}/${n}` : n };
  }

  async function statRaw(full) {
    try {
      const st = await Filesystem.stat({ path: full, directory });
      const dir = st.type === 'directory';
      return {
        dir,
        size: dir ? 0 : (Number(st.size) || 0),
        mtimeMs: Number(st.mtime) || 0,
        uri: typeof st.uri === 'string' ? st.uri : '',
      };
    } catch (err) {
      const code = classifyError(err);
      if (code === 'ENOENT' || code === 'ENOTDIR') return null;
      throw normalizeError(err);
    }
  }

  async function statFull(full) {
    const st = await statRaw(full);
    return st ? { dir: st.dir, size: st.size, mtimeMs: st.mtimeMs } : null;
  }

  // Share in-flight mkdirp calls for the same directory so concurrent writes
  // into a new folder do not race on directory creation.
  const creatingDirs = new Map();

  async function ensureDirFull(full) {
    if (!full) return;
    let pending = creatingDirs.get(full);
    if (pending) return pending;
    pending = (async () => {
      const existing = await statFull(full);
      if (existing) {
        if (existing.dir) return;
        throw fsError('EEXIST', `not a folder: '${full}'`);
      }
      // Verify no ancestor segment is an existing file before creating.
      const segs = full.split('/');
      for (let i = 1; i < segs.length; i++) {
        const ancestor = segs.slice(0, i).join('/');
        const st = await statFull(ancestor);
        if (st && !st.dir) throw fsError('ENOTDIR', `not a folder: '${ancestor}'`);
      }
      // Android File.mkdirs() can lose a concurrent race on a shared ancestor
      // and throw ENOENT; retry once before failing.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await Filesystem.mkdir({ path: full, directory, recursive: true });
          return;
        } catch (err) {
          const after = await statFull(full);
          if (after && after.dir) return;
          if (attempt === 0 && classifyError(err) === 'ENOENT') continue;
          throw normalizeError(err);
        }
      }
    })().finally(() => creatingDirs.delete(full));
    creatingDirs.set(full, pending);
    return pending;
  }

  async function renameAtomic(fromFull, toFull, { sync = true } = {}) {
    await SnFiles.atomicRename({ from: fromFull, to: toFull, directory, sync });
  }

  async function writeChunksToTemp(tmpFull, bytes) {
    if (bytes.length <= writeChunkBytes || typeof Filesystem.appendFile !== 'function') {
      await Filesystem.writeFile({ path: tmpFull, data: bytesToBase64(bytes), directory, recursive: false });
      return;
    }
    const firstEnd = Math.min(writeChunkBytes, bytes.length);
    await Filesystem.writeFile({
      path: tmpFull,
      data: bytesToBase64(bytes.subarray(0, firstEnd)),
      directory,
      recursive: false,
    });
    for (let offset = firstEnd; offset < bytes.length; offset += writeChunkBytes) {
      const chunk = bytes.subarray(offset, Math.min(offset + writeChunkBytes, bytes.length));
      await Filesystem.appendFile({ path: tmpFull, data: bytesToBase64(chunk), directory });
    }
  }

  async function decodeReadResult(res) {
    if (typeof res.data === 'string') return base64ToBytes(res.data);
    if (res.data && typeof res.data.arrayBuffer === 'function') {
      return new Uint8Array(await res.data.arrayBuffer());
    }
    throw new Error('Unexpected data type from Filesystem.readFile');
  }

  async function copyFileAtomic(fromFull, toRel, toFull) {
    const dst = await statFull(toFull);
    if (dst && dst.dir) throw fsError('EISDIR', `copy -> '${toRel}': target is a folder`);
    const parentRel = paths.dirname(toRel);
    const parentFull = fullPath(parentRel);
    await ensureDirFull(parentFull);
    const tmpFull = `${parentFull ? parentFull + '/' : ''}.sn-${randomHex(8)}.tmp`;
    try {
      await Filesystem.copy({ from: fromFull, to: tmpFull, directory, toDirectory: directory });
      await renameAtomic(tmpFull, toFull, { sync: true });
    } catch (err) {
      await Filesystem.deleteFile({ path: tmpFull, directory }).catch(() => {});
      throw normalizeError(err);
    }
  }

  async function copyDirRecursive(fromFull, toRel, toFull) {
    const dst = await statFull(toFull);
    if (dst && !dst.dir) throw fsError('EEXIST', `copy -> '${toRel}': target is a file`);
    await ensureDirFull(toFull);
    const { files = [] } = await Filesystem.readdir({ path: fromFull, directory });
    for (const entry of files) {
      const childFrom = `${fromFull}/${entry.name}`;
      const childToRel = `${toRel}/${entry.name}`;
      const childToFull = `${toFull}/${entry.name}`;
      if (entry.type === 'directory') {
        await copyDirRecursive(childFrom, childToRel, childToFull);
      } else {
        await copyFileAtomic(childFrom, childToRel, childToFull);
      }
    }
  }

  async function sweepTempFilesFallback(dirFull, depth = 0) {
    if (depth > 20) return 0;
    let res;
    try {
      res = await Filesystem.readdir({ path: dirFull, directory });
    } catch {
      return 0;
    }
    let removed = 0;
    for (const entry of (res && Array.isArray(res.files) ? res.files : [])) {
      const child = dirFull ? `${dirFull}/${entry.name}` : entry.name;
      if (entry.type === 'directory') {
        removed += await sweepTempFilesFallback(child, depth + 1);
      } else if (entry.type === 'file' && TEMP_FILE_RE.test(entry.name)) {
        try {
          await Filesystem.deleteFile({ path: child, directory });
          removed++;
        } catch { /* vanished concurrently */ }
      }
    }
    return removed;
  }

  const fs = {
    async readFile(p) {
      const full = fullPath(p);
      if (useFetch) {
        const st = await statRaw(full);
        if (!st) throw fsError('ENOENT', `no such file: '${p}'`);
        if (st.dir) throw fsError('EISDIR', `is a folder: '${p}'`);
        if (st.size === 0) return new Uint8Array(0);
        if (st.uri) {
          try {
            const res = await fetchFn(convertFileSrc(st.uri), { cache: 'no-store' });
            if (res && res.ok) {
              const bytes = new Uint8Array(await res.arrayBuffer());
              stats.fetchReads++;
              return bytes;
            }
            stats.fetchReadFallbacks++;
          } catch {
            stats.fetchReadFallbacks++;
          }
        } else {
          stats.fetchReadFallbacks++;
        }
      }
      try {
        stats.bridgeReads++;
        return await decodeReadResult(await Filesystem.readFile({ path: full, directory }));
      } catch (err) {
        throw normalizeError(err);
      }
    },

    async readText(p) {
      return new TextDecoder('utf-8').decode(await fs.readFile(p));
    },

    async writeAtomic(p, data) {
      const { n, full } = targetPath(p, 'writeAtomic');
      const bytes = toBytes(data, 'writeAtomic');
      const existing = await statFull(full);
      if (existing && existing.dir) throw fsError('EISDIR', `is a folder: '${p}'`);
      const parentFull = fullPath(paths.dirname(n));
      await ensureDirFull(parentFull);
      if (bytes.length <= writeChunkBytes && SnFiles && typeof SnFiles.atomicWrite === 'function') {
        try {
          await SnFiles.atomicWrite({ path: full, data: bytesToBase64(bytes), directory });
          return;
        } catch (err) {
          throw normalizeError(err);
        }
      }
      const tmpFull = `${parentFull ? parentFull + '/' : ''}.sn-${randomHex(8)}.tmp`;
      try {
        await writeChunksToTemp(tmpFull, bytes);
        await renameAtomic(tmpFull, full, { sync: true });
      } catch (err) {
        await Filesystem.deleteFile({ path: tmpFull, directory }).catch(() => {});
        throw normalizeError(err);
      }
    },

    async list(dir, { directoryStats = true, stats = true, strict = false, filter } = {}) {
      const full = fullPath(dir);
      let entries;
      for (let attempt = 0; ; attempt++) {
        try {
          const res = await Filesystem.readdir({ path: full, directory });
          entries = res && Array.isArray(res.files) ? res.files : [];
          break;
        } catch (err) {
          // Concurrent rename/delete of a sibling .tmp file can make Android's
          // readdir fail mid-listing with OS-PLUG-FILE-0013; retry a few times.
          if (err && err.code === 'OS-PLUG-FILE-0013' && attempt + 1 < LIST_RETRY_ATTEMPTS) {
            await sleep(10 * (attempt + 1));
            continue;
          }
          const code = classifyError(err);
          if (code === 'ENOENT') {
            if (strict) throw normalizeError(err, 'ENOENT');
            return [];
          }
          if (code === 'ENOTDIR') throw normalizeError(err, 'ENOTDIR');
          const st = await statFull(full);
          if (st && !st.dir) throw fsError('ENOTDIR', `not a folder: '${dir}'`, err);
          if (!st && !strict) return [];
          throw normalizeError(err);
        }
      }
      const out = [];
      for (const e of entries) {
        const isDir = e.type === 'directory';
        if (!isDir && e.type !== 'file') continue;
        if (filter && !filter(e.name, isDir)) continue;
        if (!stats || (isDir && !directoryStats)) {
          out.push({ name: e.name, dir: isDir, size: 0, mtimeMs: 0 });
        } else {
          out.push({
            name: e.name,
            dir: isDir,
            size: isDir ? 0 : (Number(e.size) || 0),
            mtimeMs: Number(e.mtime) || 0,
          });
        }
      }
      return out.sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
    },

    async stat(p) {
      return statFull(fullPath(p));
    },

    async mkdirp(p) {
      await ensureDirFull(fullPath(p));
    },

    async mkdir(p) {
      const { n, full } = targetPath(p, 'mkdir');
      const existing = await statFull(full);
      if (existing) throw fsError('EEXIST', `already exists: '${p}'`);
      const parentRel = paths.dirname(n);
      if (!parentRel) {
        // Ensure the library root folder itself exists under Directory.Data.
        await ensureDirFull(root);
      } else {
        const parentSt = await statFull(fullPath(parentRel));
        if (!parentSt) throw fsError('ENOENT', `no such folder: '${parentRel}'`);
        if (!parentSt.dir) throw fsError('ENOTDIR', `not a folder: '${parentRel}'`);
      }
      try {
        await Filesystem.mkdir({ path: full, directory, recursive: false });
      } catch (err) {
        throw normalizeError(err);
      }
    },

    async rename(from, to) {
      const { n: a, full: fromFull } = targetPath(from, 'rename');
      const { n: b, full: toFull } = targetPath(to, 'rename');
      const [src, dst] = await Promise.all([statFull(fromFull), a === b ? null : statFull(toFull)]);
      if (!src) throw fsError('ENOENT', `no such file or directory, rename '${from}'`);
      if (a === b) return;
      if (paths.isInside(a, b)) throw fsError('EINVAL', `cannot move '${from}' into itself`);
      if (dst && (src.dir || dst.dir)) {
        throw fsError(dst.dir ? 'EISDIR' : 'EEXIST', `rename '${from}' -> '${to}': target exists`);
      }
      await ensureDirFull(fullPath(paths.dirname(b)));
      try {
        await renameAtomic(fromFull, toFull, { sync: false });
      } catch (err) {
        throw normalizeError(err);
      }
    },

    async remove(p) {
      const { full } = targetPath(p, 'remove');
      const st = await statFull(full);
      if (!st) return;
      try {
        if (st.dir) await Filesystem.rmdir({ path: full, directory, recursive: true });
        else await Filesystem.deleteFile({ path: full, directory });
      } catch (err) {
        if (classifyError(err) === 'ENOENT') return;
        throw normalizeError(err);
      }
    },

    async removeFile(p) {
      const { full } = targetPath(p, 'removeFile');
      const st = await statFull(full);
      if (!st) return;
      if (st.dir) throw fsError('EISDIR', `is a folder: '${p}'`);
      try {
        await Filesystem.deleteFile({ path: full, directory });
      } catch (err) {
        if (classifyError(err) === 'ENOENT') return;
        throw normalizeError(err);
      }
    },

    async removeEmptyDir(p) {
      const { full } = targetPath(p, 'removeEmptyDir');
      const st = await statFull(full);
      if (!st) throw fsError('ENOENT', `no such folder: '${p}'`);
      if (!st.dir) throw fsError('ENOTDIR', `not a folder: '${p}'`);
      try {
        await Filesystem.rmdir({ path: full, directory, recursive: false });
      } catch (err) {
        throw normalizeError(err);
      }
    },

    async md5File(p) {
      const full = fullPath(p);
      if (SnFiles && typeof SnFiles.md5File === 'function') {
        try {
          const res = await SnFiles.md5File({ path: full, directory });
          return res.md5;
        } catch (err) {
          throw normalizeError(err);
        }
      }
      const st = await statRaw(full);
      if (!st) throw fsError('ENOENT', `no such file: '${p}'`);
      if (st.dir) throw fsError('EISDIR', `is a folder: '${p}'`);
      if (st.size === 0) return md5Hex(new Uint8Array(0));
      if (useFetch && st.uri) {
        try {
          const res = await fetchFn(convertFileSrc(st.uri), { cache: 'no-store' });
          if (res && res.ok && res.body && typeof res.body.getReader === 'function') {
            const hasher = createMd5();
            const reader = res.body.getReader();
            try {
              for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value && value.byteLength) hasher.update(value);
              }
            } finally {
              reader.releaseLock();
            }
            stats.fetchMd5++;
            return hasher.digest();
          }
        } catch { /* fall through to chunked readFile */ }
      }
      const hasher = createMd5();
      let offset = 0;
      try {
        while (offset < st.size) {
          const length = Math.min(hashChunkBytes, st.size - offset);
          const chunk = await decodeReadResult(
            await Filesystem.readFile({ path: full, directory, offset, length })
          );
          if (!chunk.length) break;
          hasher.update(chunk);
          offset += chunk.length;
        }
      } catch (err) {
        throw normalizeError(err);
      }
      return hasher.digest();
    },

    async copy(from, to) {
      const fromRel = paths.normalize(from);
      const fromFull = fullPath(fromRel);
      const { n: toRel, full: toFull } = targetPath(to, 'copy');
      const src = await statFull(fromFull);
      if (!src) throw fsError('ENOENT', `no such file or directory, copy '${from}'`);
      if (src.dir) {
        if (paths.isInside(fromRel, toRel)) throw fsError('EINVAL', `cannot copy '${from}' into itself`);
        await copyDirRecursive(fromFull, toRel, toFull);
        return;
      }
      await copyFileAtomic(fromFull, toRel, toFull);
    },
  };

  async function cleanupTempFiles() {
    if (SnFiles && typeof SnFiles.cleanupTempFiles === 'function') {
      try {
        const res = await SnFiles.cleanupTempFiles({ rootDir: root, directory });
        return (res && Number(res.removed)) || 0;
      } catch {
        return 0;
      }
    }
    return sweepTempFilesFallback(root);
  }

  async function sha256(bytes) {
    const data = toBytes(bytes, 'sha256');
    const subtle = globalThis.crypto && globalThis.crypto.subtle;
    if (subtle) return bufHex(await subtle.digest('SHA-256', data));
    return sha256Hex(data);
  }

  return {
    fs,
    hash: {
      md5: async (bytes) => md5Hex(bytes),
      sha1: async (bytes) => sha1Hex(bytes),
      sha256,
    },
    uuid,
    randomHex,
    now,
    features: { hardLinks: false, caseInsensitive: false },
    cleanupTempFiles,
    getStats: () => ({ ...stats }),
  };
}

module.exports = { createCapacitorPlatform, bytesToBase64, base64ToBytes, classifyError };
