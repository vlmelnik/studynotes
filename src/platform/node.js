'use strict';
// Desktop platform adapter: Node fs.promises + crypto under one library root.
// Behaviour is defined in ./types.js and checked by test/unit/platform/contract.js.

const fsNode = require('fs');
const { promises: fsp, createReadStream, createWriteStream } = fsNode;
const { pipeline } = require('stream/promises');
const path = require('path');
const crypto = require('crypto');
const paths = require('../shared/paths');

// Windows sync clients and antivirus scanners briefly lock files. A rename
// gets eight attempts, with lock failures waiting 50, 100, ... 350 ms.
const LOCK_CODES = ['EPERM', 'EBUSY', 'EACCES'];
const LOCK_ATTEMPTS = 8;
const LOCK_DELAY_MS = 50;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** The original failure, with a cleanup failure appended (kept on .cleanupError). */
function withCleanupError(err, cleanupErr) {
  if (!cleanupErr || cleanupErr === err || err?.cleanupError === cleanupErr) return err;
  const combined = new Error(`${err?.message || err}; ${cleanupErr.message}`, { cause: err });
  if (err?.code) combined.code = err.code;
  combined.cleanupError = cleanupErr;
  return combined;
}

function fsError(code, message) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  return err;
}

async function retryOnLock(operation, attempts) {
  let lastErr;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastErr = err;
      if (!LOCK_CODES.includes(err.code) || attempt + 1 === attempts) break;
      await sleep(LOCK_DELAY_MS * (attempt + 1));
    }
  }
  throw lastErr;
}

function renameRetry(from, to) {
  return retryOnLock(() => fsp.rename(from, to), LOCK_ATTEMPTS);
}

// A Buffer would let callers use Buffer-only methods that do not exist on
// Android; hand out a plain Uint8Array view of the same memory instead.
function plainBytes(buf) {
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function checkData(data) {
  if (typeof data !== 'string' && !(data instanceof Uint8Array)) {
    throw new TypeError('writeAtomic: data must be a Uint8Array or a string');
  }
}

function hashHex(algo, bytes) {
  if (typeof bytes !== 'string' && !(bytes instanceof Uint8Array)) {
    throw new TypeError(`${algo}: expected a Uint8Array or a string`);
  }
  return crypto.createHash(algo).update(bytes).digest('hex'); // strings: UTF-8
}

const randomHex = (n) => crypto.randomBytes(n).toString('hex');

async function md5File(file) {
  const hash = crypto.createHash('md5');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// Fill a temp file next to the target, then rename it over the target.
const creatingParents = new Map();
async function replaceVia(target, fill) {
  const dir = path.dirname(target);
  let parent = creatingParents.get(dir);
  if (!parent) {
    // Parallel copies into one folder share the in-flight mkdir.
    parent = fsp.mkdir(dir, { recursive: true }).finally(() => creatingParents.delete(dir));
    creatingParents.set(dir, parent);
  }
  await parent;
  const tmp = path.join(dir, `.sn-${randomHex(8)}.tmp`);
  try {
    const res = await fill(tmp);
    await renameRetry(tmp, target);
    // On POSIX, rename(tmp, target) is a no-op when both are hard links to
    // the same inode, leaving tmp behind.
    if (res === 'linked' && process.platform !== 'win32') {
      await fsp.rm(tmp, { force: true }).catch(() => {});
    }
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

async function atomicWrite(file, data) {
  await replaceVia(file, async (tmp) => {
    // Flush before the rename so a power cut cannot leave a partial file.
    const fh = await fsp.open(tmp, 'w');
    try {
      await fh.writeFile(data);
      await fh.sync();
    } finally {
      await fh.close();
    }
  });
}

// Install by rename, with an atomic copy fallback for cross-volume sources.
async function installDownload(tmp, target) {
  await fsp.mkdir(path.dirname(target), { recursive: true });
  try {
    await renameRetry(tmp, target);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    await replaceVia(target, (sibling) => fsp.copyFile(tmp, sibling));
  }
}

// Each fs this module made -> its path resolver, so importFrom can hard-link
// or copy between two roots without reading the file into memory.
const resolvers = new WeakMap();

// .studynotes archives (yazl / yauzl). `abs` maps this platform's paths;
// targets and sources are absolute file paths outside the library.
function createZip(abs, absTarget) {
  return {
    create(target) {
      const yazl = require('yazl');
      const zip = new yazl.ZipFile();
      const tmp = target + '.part';
      const out = createWriteStream(tmp);
      const closed = new Promise((resolve) => out.once('close', resolve));
      const inputs = new Map();
      let cleanup;
      function abort(err) {
        if (!cleanup) {
          cleanup = Promise.all([closed, ...inputs.values()])
            .then(() => retryOnLock(() => fsp.rm(tmp, { force: true }), 3))
            .catch((cause) => { throw new Error(`Could not remove temporary archive '${tmp}': ${cause.message}`, { cause }); });
          for (const input of inputs.keys()) input.destroy();
          zip.outputStream.destroy(err);
          out.destroy();
        }
        return cleanup;
      }
      zip.on('error', (err) => { abort(err).catch(() => {}); });
      const done = pipeline(zip.outputStream, out).catch(async (err) => {
        await abort().catch((cleanupErr) => { throw withCleanupError(err, cleanupErr); });
        throw err;
      });
      done.catch(() => {}); // The walk can still be adding files when the stream fails.
      return {
        async addFile(p, name, { compress = true } = {}) {
          try {
            const file = abs(p);
            const stat = await fsp.stat(file);
            if (!stat.isFile()) throw fsError('EISDIR', `not a file: '${p}'`);
            if (cleanup) return done;
            const { size, mtime, mode } = stat;
            zip.addReadStreamLazy(name, { compress, size, mtime, mode }, (callback) => {
              if (cleanup) return;
              const input = fsNode.createReadStream(file);
              inputs.set(input, new Promise((resolve) => input.once('close', () => {
                inputs.delete(input);
                resolve();
              })));
              input.once('error', (err) => zip.emit('error', err));
              callback(null, input);
            });
          } catch (err) {
            await abort(err).catch((cleanupErr) => { throw withCleanupError(err, cleanupErr); });
            throw err;
          }
        },
        addBytes(bytes, name) { zip.addBuffer(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), name); },
        async finish() {
          try {
            zip.end();
            await done;
            const { size: bytes } = await fsp.stat(tmp);
            await renameRetry(tmp, target);
            return { bytes };
          } catch (err) {
            await abort().catch((cleanupErr) => { throw withCleanupError(err, cleanupErr); });
            throw err;
          }
        },
        abort,
      };
    },

    async open(source) {
      const yauzl = require('yauzl');
      const zip = await new Promise((resolve, reject) => yauzl.open(source, { lazyEntries: true, autoClose: false }, (e, z) => (e ? reject(e) : resolve(z))));
      const stream = (entry) => new Promise((resolve, reject) => zip.openReadStream(entry, (e, s) => (e ? reject(e) : resolve(s))));
      let raw;
      try {
        raw = await new Promise((resolve, reject) => {
          const list = [];
          zip.on('entry', (e) => { list.push(e); zip.readEntry(); });
          zip.on('end', () => resolve(list));
          zip.on('error', reject);
          zip.readEntry();
        });
      } catch (err) {
        zip.close();
        throw err;
      }
      const handles = new WeakMap();
      const entries = raw.map((e) => { const h = { name: e.fileName }; handles.set(h, e); return h; });
      return {
        entries,
        async read(entry) {
          const chunks = [];
          for await (const c of await stream(handles.get(entry))) chunks.push(c);
          return plainBytes(Buffer.concat(chunks));
        },
        async extract(entry, p) {
          const target = absTarget(p, 'extract');
          await fsp.mkdir(path.dirname(target), { recursive: true });
          const rs = await stream(handles.get(entry));
          await pipeline(rs, createWriteStream(target));
        },
        close() { zip.close(); },
      };
    },
  };
}

/**
 * @param {string} rootDir  absolute or cwd-relative library folder (need not exist yet)
 * @returns {import('./types').Platform}
 */
function createNodePlatform(rootDir) {
  if (typeof rootDir !== 'string' || !rootDir) throw new Error('createNodePlatform: rootDir is required');
  const root = path.resolve(rootDir);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;

  // Library-relative path -> absolute path. normalize() already refuses
  // escapes; the prefix check is a second line of defence.
  function abs(p) {
    const n = paths.normalize(p);
    if (!n) return root;
    const a = path.join(root, ...n.split('/'));
    if (!a.startsWith(prefix)) throw new Error('Path outside library: ' + p);
    return a;
  }

  // Same, for operations that change something: never the root itself.
  function absTarget(p, op) {
    const a = abs(p);
    if (a === root) throw new Error(`${op}: refusing to act on the library root`);
    return a;
  }

  async function statAbs(a) {
    try { return await fsp.stat(a); } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
      throw err;
    }
  }

  const fs = {
    async readFile(p) {
      return plainBytes(await fsp.readFile(abs(p)));
    },

    async readText(p) {
      // TextDecoder drops a leading BOM, like the memory and Android adapters.
      return new TextDecoder('utf-8').decode(await fsp.readFile(abs(p)));
    },

    async writeAtomic(p, data) {
      const a = absTarget(p, 'writeAtomic');
      checkData(data);
      await atomicWrite(a, data);
    },

    async list(dir, { directoryStats = true, stats = true, strict = false, filter } = {}) {
      const a = abs(dir);
      let entries;
      try {
        entries = await fsp.readdir(a, { withFileTypes: true });
      } catch (err) {
        if (!strict && err.code === 'ENOENT') return [];
        throw err;
      }
      const out = await Promise.all(entries.map(async (e) => {
        // Like the existing library and sync code: symlinks and other special
        // entries are not followed.
        const dir = e.isDirectory();
        if ((!dir && !e.isFile()) || (filter && !filter(e.name, dir))) return null;
        if (!stats || (dir && !directoryStats)) return { name: e.name, dir, size: 0, mtimeMs: 0 };
        const entryPath = path.join(a, e.name);
        let st;
        try {
          st = await (strict ? fsp.stat(entryPath) : statAbs(entryPath));
        } catch (err) {
          if (!strict && LOCK_CODES.includes(err.code)) return null;
          throw err;
        }
        return st ? { name: e.name, dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtimeMs: st.mtimeMs } : null;
      }));
      return out.filter(Boolean).sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
    },

    async stat(p) {
      const st = await statAbs(abs(p));
      if (!st) return null;
      const dir = st.isDirectory();
      return { dir, size: dir ? 0 : st.size, mtimeMs: st.mtimeMs };
    },

    async mkdirp(p) {
      await fsp.mkdir(abs(p), { recursive: true });
    },

    async mkdir(p) {
      await fsp.mkdir(absTarget(p, 'mkdir'));
    },

    async rename(from, to, { directory = false } = {}) {
      const a = absTarget(from, 'rename');
      const b = absTarget(to, 'rename');
      const sameParent = path.dirname(a) === path.dirname(b);
      // Windows refuses to rename a directory over another directory, but it
      // replaces a FILE silently: take the fast path only when nothing is there.
      if (directory && sameParent && process.platform === 'win32' && a.toLowerCase() !== b.toLowerCase() &&
          !(await fsp.lstat(b).catch(() => null))) {
        try {
          await fsp.rename(a, b);
          return;
        } catch { /* Check the paths and retry transient errors below. */ }
      }
      const [src, dst] = await Promise.all([statAbs(a), a === b ? null : statAbs(b)]);
      if (!src) throw fsError('ENOENT', `no such file or directory, rename '${from}'`);
      if (a === b) return;
      if (paths.isInside(from, to)) throw fsError('EINVAL', `cannot move '${from}' into itself`);
      // Check up front so desktop and memory agree (POSIX would let a folder
      // replace an empty folder, Windows would not).
      if (dst && (src.isDirectory() || dst.isDirectory())) {
        throw fsError(dst.isDirectory() ? 'EISDIR' : 'EEXIST', `rename '${from}' -> '${to}': target exists`);
      }
      if (!sameParent) await fsp.mkdir(path.dirname(b), { recursive: true });
      await renameRetry(a, b);
    },

    async remove(p, { retry = false } = {}) {
      const target = absTarget(p, 'remove');
      const remove = () => fsp.rm(target, { recursive: true, force: true });
      if (retry) await retryOnLock(remove, 3);
      else await remove();
    },

    async removeFile(p) {
      await fsp.rm(absTarget(p, 'removeFile'), { force: true });
    },

    async removeEmptyDir(p) {
      await fsp.rmdir(absTarget(p, 'removeEmptyDir'));
    },

    async md5File(p) {
      return md5File(abs(p));
    },

    async copy(from, to) {
      const a = abs(from);
      const b = absTarget(to, 'copy');
      const src = await statAbs(a);
      if (!src) throw fsError('ENOENT', `no such file or directory, copy '${from}'`);
      if (src.isDirectory()) {
        if (paths.isInside(from, to)) throw fsError('EINVAL', `cannot copy '${from}' into itself`);
        await fsp.mkdir(path.dirname(b), { recursive: true });
        await fsp.cp(a, b, { recursive: true, force: true });
        return;
      }
      const dst = await statAbs(b);
      if (dst && dst.isDirectory()) throw fsError('EISDIR', `copy '${from}' -> '${to}': target is a folder`);
      await replaceVia(b, (tmp) => fsp.copyFile(a, tmp));
    },

    async importFrom(source, from, to, { link = false } = {}) {
      const b = absTarget(to, 'importFrom');
      const resolve = resolvers.get(source);
      if (!resolve) {
        const data = await source.readFile(from);
        await replaceVia(b, (tmp) => fsp.writeFile(tmp, data));
        return;
      }
      const a = resolve(from);
      await replaceVia(b, async (tmp) => {
        if (link) {
          try { await fsp.link(a, tmp); return 'linked'; } catch (err) {
            if (err.code === 'ENOENT') throw err;
            /* other drive / FAT: copy */
          }
        }
        await fsp.copyFile(a, tmp);
      });
    },
  };
  resolvers.set(fs, abs);

  const caseInsensitive = process.platform === 'win32' || process.platform === 'darwin';

  return {
    fs,
    hash: {
      md5: async (bytes) => hashHex('md5', bytes),
      sha1: async (bytes) => hashHex('sha1', bytes),
      sha256: async (bytes) => hashHex('sha256', bytes),
    },
    uuid: () => crypto.randomUUID(),
    randomHex,
    now: () => Date.now(),
    features: { hardLinks: true, caseInsensitive },
    zip: createZip(abs, absTarget),
  };
}

module.exports = { createNodePlatform, atomicWrite, randomHex, md5File, installDownload };
