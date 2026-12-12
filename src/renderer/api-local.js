// In-page window.api implementation for web and Android WebView builds (no IPC).
// Implements core library, settings, chat history, browser pickers, clipboard,
// and blob-URL library file serving on top of src/core + a Platform adapter.
// Desktop-only, later, and not-yet-ported methods return harmless empty values
// or clear "not supported" errors matching how the renderer calls each method.

import libraryMod from '../core/library.js';
import searchMod from '../core/search.js';
import memoryMod from '../platform/memory.js';
import paths from '../shared/paths.js';
import capabilitiesMod from '../shared/capabilities.js';
import shortcutsMod from '../shared/shortcuts.js';
import fontsMod from '../shared/fonts.js';
import licenceMod from '../shared/licence.js';
import { setLibUrlResolver, setOpenLibNotebooksHandler } from './lib-url.js';
import { openIndexedDbPlatform, NO_LOCKS_MESSAGE } from './idb-platform.js';
import { createWebSpeller } from './web-spell.js';
import { createWebBgRemove } from './web-bgremove.js';
import { createWebOcr } from './web-ocr.js';
import { readWebAsset, toUint8Array } from './web-assets.js';
import { createGisTokenProvider } from './google-token.js';
import { WebCloud } from './web-cloud.js';

const { Library } = libraryMod;
const { searchLibrary } = searchMod;
const { createMemoryPlatform } = memoryMod;
const { allOffCapabilities } = capabilitiesMod;
const { bindingError } = shortcutsMod;
const { USER_FILE } = fontsMod;
const { licenceState } = licenceMod;

const SETTINGS_FILE = 'settings.json';
const CHATS_FILE = 'chats.json';
const TRASH_DIR = '.trash';
const TRASH_ID = /^[a-zA-Z0-9_-]{1,80}$/;
const MAX_CHATS = 300;
const DEFAULT_MAX_BLOB_ENTRIES = 200;
const DEFAULT_MAX_BLOB_BYTES = 128 * 1024 * 1024;
// A 100 MB image-heavy PDF increased browser buffer memory by about 300 MB.
// Cap source PDFs at half that input size until export can use less memory.
const MAX_EXPORT_SOURCE_MIB = 50;
// Cap PDF imports in web/Android builds so a huge file cannot exhaust WebView RAM.
const MAX_IMPORT_PDF_MIB = 100;
const MAX_IMPORT_PDF_BYTES = MAX_IMPORT_PDF_MIB * 1024 * 1024;

const MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
};

function mimeForPath(filePath) {
  const m = /\.([a-z0-9]+)$/i.exec(String(filePath || ''));
  return (m && MIME_BY_EXT[m[1].toLowerCase()]) || 'application/octet-stream';
}

function normalizeRel(rel) {
  const s = String(rel || '').replace(/\\/g, '/');
  return s ? paths.normalize(s) : '';
}

function resolveLibPath(rel, file) {
  try {
    const base = normalizeRel(rel);
    const f = String(file || '').replace(/^\/+/, '');
    if (!base) return f ? paths.normalize(f) : '';
    return f ? paths.join(base, f) : base;
  } catch {
    return '';
  }
}

function notSupported(feature) {
  return Promise.reject(new Error(`${feature} is not supported in this build.`));
}

function validBindings(keys) {
  return keys && typeof keys === 'object' && !Array.isArray(keys) &&
    Object.entries(keys).every(([command, key]) => !bindingError(keys, command, key));
}

// ---------- Blob URL cache with explicit revocation and bounded LRU ----------

export class BlobUrlStore {
  constructor(fs, {
    blobUrlApi = globalThis.URL,
    maxEntries = DEFAULT_MAX_BLOB_ENTRIES,
    maxBytes = DEFAULT_MAX_BLOB_BYTES,
  } = {}) {
    this.fs = fs;
    this.blobUrlApi = blobUrlApi;
    this.maxEntries = Math.max(1, maxEntries);
    this.maxBytes = Math.max(1, maxBytes);
    this.entries = new Map(); // normalized library path -> { url, size, mtimeMs, kind }
    this.pinnedPrefixes = new Set(); // normalized notebook paths whose URLs cannot be evicted while open
    this.totalBytes = 0;
  }

  isPinned(fullPath) {
    if (!fullPath || !this.pinnedPrefixes.size) return false;
    for (const prefix of this.pinnedPrefixes) {
      if (fullPath === prefix || fullPath.startsWith(prefix + '/')) return true;
    }
    return false;
  }

  setPinnedPrefixes(prefixes) {
    const next = new Set();
    for (const p of prefixes || []) {
      const n = normalizeRel(p);
      if (n) next.add(n);
    }
    const removed = [];
    for (const prev of this.pinnedPrefixes) {
      if (!next.has(prev)) removed.push(prev);
    }
    this.pinnedPrefixes = next;
    for (const prev of removed) {
      const slash = prev + '/';
      for (const [k, entry] of [...this.entries.entries()]) {
        if (entry.kind !== 'cover' && !this.isPinned(k) && (k === prev || k.startsWith(slash))) {
          this._revokeEntry(k, entry);
        }
      }
    }
    this._evict(null);
  }

  get(fullPath) {
    if (!fullPath) return '';
    const entry = this.entries.get(fullPath);
    if (!entry) return '';
    // Refresh LRU position.
    this.entries.delete(fullPath);
    this.entries.set(fullPath, entry);
    return entry.url;
  }

  put(fullPath, bytes, mime, { mtimeMs = 0, kind = 'asset', reuse = false } = {}) {
    if (!fullPath) return '';
    const u8 = toUint8Array(bytes);
    const existing = this.entries.get(fullPath);
    if (existing) {
      if (reuse && existing.size === u8.byteLength) {
        this.entries.delete(fullPath);
        this.entries.set(fullPath, existing);
        return existing.url;
      }
      this._revokeEntry(fullPath, existing);
    }
    const url = this.blobUrlApi.createObjectURL(new Blob([u8], { type: mime || mimeForPath(fullPath) }));
    this.entries.set(fullPath, { url, size: u8.byteLength, mtimeMs, kind });
    this.totalBytes += u8.byteLength;
    this._evict(fullPath);
    return url;
  }

  async ensure(fullPath, { kind = 'asset' } = {}) {
    if (!fullPath) return '';
    const st = await this.fs.stat(fullPath).catch(() => null);
    if (!st || st.dir) {
      this.revoke(fullPath);
      return '';
    }
    const existing = this.entries.get(fullPath);
    if (existing && existing.mtimeMs === st.mtimeMs && existing.size === st.size) {
      this.entries.delete(fullPath);
      this.entries.set(fullPath, existing);
      return existing.url;
    }
    const bytes = await this.fs.readFile(fullPath).catch(() => null);
    if (!bytes) {
      this.revoke(fullPath);
      return '';
    }
    return this.put(fullPath, bytes, mimeForPath(fullPath), { mtimeMs: st.mtimeMs, kind });
  }

  revoke(fullPath) {
    const entry = this.entries.get(fullPath);
    if (entry) this._revokeEntry(fullPath, entry);
  }

  revokePrefix(prefix) {
    if (!prefix) return;
    const slash = prefix + '/';
    for (const [k, entry] of [...this.entries.entries()]) {
      if (k === prefix || k.startsWith(slash)) this._revokeEntry(k, entry);
    }
  }

  rekeyPrefix(oldPrefix, newPrefix) {
    if (!oldPrefix || !newPrefix || oldPrefix === newPrefix) return;
    const slash = oldPrefix + '/';
    const moved = [];
    for (const [k, entry] of [...this.entries.entries()]) {
      if (k === oldPrefix || k.startsWith(slash)) {
        this.entries.delete(k);
        moved.push([newPrefix + k.slice(oldPrefix.length), entry]);
      }
    }
    for (const [k, entry] of moved) {
      const prev = this.entries.get(k);
      if (prev) this._revokeEntry(k, prev);
      this.entries.set(k, entry);
    }
    if (this.pinnedPrefixes.size) {
      const nextPinned = new Set();
      for (const p of this.pinnedPrefixes) {
        if (p === oldPrefix || p.startsWith(slash)) nextPinned.add(newPrefix + p.slice(oldPrefix.length));
        else nextPinned.add(p);
      }
      this.pinnedPrefixes = nextPinned;
    }
  }

  pruneKind(kind, keepPaths) {
    for (const [k, entry] of [...this.entries.entries()]) {
      if (entry.kind === kind && !keepPaths.has(k)) this._revokeEntry(k, entry);
    }
  }

  dispose() {
    this.pinnedPrefixes.clear();
    for (const [k, entry] of [...this.entries.entries()]) this._revokeEntry(k, entry);
  }

  _revokeEntry(key, entry) {
    this.entries.delete(key);
    this.totalBytes = Math.max(0, this.totalBytes - entry.size);
    try { this.blobUrlApi.revokeObjectURL(entry.url); } catch { /* ignore */ }
  }

  _evict(keepKey) {
    for (const [k, entry] of [...this.entries.entries()]) {
      if (this.entries.size <= this.maxEntries && this.totalBytes <= this.maxBytes) break;
      if (k === keepKey || this.isPinned(k)) continue;
      this._revokeEntry(k, entry);
    }
  }
}

// ---------- Browser file picker fallback ----------

function importTooLargeError(name, maxMiB = MAX_IMPORT_PDF_MIB) {
  return new Error(`Cannot import "${name || 'file'}": files larger than ${maxMiB} MiB are not supported in this build.`);
}

function importBatchTooLargeError(count, maxMiB = MAX_IMPORT_PDF_MIB) {
  return new Error(`Cannot import ${count} files at once: importing more than ${maxMiB} MiB in total is not supported in this build.`);
}

async function readPickedBytes(entry) {
  if (!entry) return null;
  // A dropped or pasted File (checked first: it also has a bytes() method).
  if (typeof entry.arrayBuffer === 'function') return toUint8Array(await entry.arrayBuffer());
  if (entry.bytes) return toUint8Array(entry.bytes);
  if (typeof entry.readBytes === 'function') {
    const data = await entry.readBytes();
    return data ? toUint8Array(data) : null;
  }
  return null;
}

export function defaultPickFiles({ accept = '', multiple = false, maxBytes = 0 } = {}) {
  if (typeof document === 'undefined') return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    if (accept) input.accept = accept;
    input.multiple = !!multiple;
    input.style.display = 'none';
    let settled = false;
    const finish = (files) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(files);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      input.remove();
      reject(err);
    };
    input.addEventListener('change', () => {
      try {
        const list = [...(input.files || [])];
        if (maxBytes > 0) {
          const maxMiB = Math.round(maxBytes / (1024 * 1024));
          let totalBytes = 0;
          for (const f of list) {
            if (typeof f.size === 'number') {
              if (f.size > maxBytes) {
                fail(importTooLargeError(f.name, maxMiB));
                return;
              }
              totalBytes += f.size;
              if (totalBytes > maxBytes) {
                fail(importBatchTooLargeError(list.length, maxMiB));
                return;
              }
            }
          }
        }
        // Defer reading bytes so callers can process multiple files one by one
        // without holding every file's ArrayBuffer in memory simultaneously.
        const out = list.map((f) => ({
          name: f.name,
          size: typeof f.size === 'number' ? f.size : undefined,
          readBytes: async () => new Uint8Array(await f.arrayBuffer()),
        }));
        finish(out);
      } catch (err) {
        fail(err);
      }
    });
    input.addEventListener('cancel', () => finish([]));
    document.body.append(input);
    input.click();
  });
}

function escapeHtml(text) {
  return String(text).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]).replace(/\n/g, '<br>');
}

function uint8ToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

async function readJsonFile(fs, file, fallback) {
  try {
    return JSON.parse(await fs.readText(file));
  } catch {
    return fallback;
  }
}

function runFsBatch(fs, fn) {
  return typeof fs.batch === 'function' ? fs.batch(fn) : fn(fs);
}

async function uniquePathInDir(fs, dir, name) {
  const base = String(name || 'Untitled').trim() || 'Untitled';
  let candidate = base;
  let i = 2;
  while (await fs.stat(paths.join(dir, candidate)).catch(() => null)) {
    candidate = `${base} (${i++})`;
  }
  return paths.join(dir, candidate);
}

async function canRestoreIntoParent(fs, parent) {
  if (!parent) return true;
  const segs = parent.split('/');
  for (let i = 1; i <= segs.length; i++) {
    const p = segs.slice(0, i).join('/');
    const st = await fs.stat(p).catch(() => null);
    if (!st) continue;
    if (!st.dir) return false;
    if (await fs.stat(paths.join(p, 'notebook.json')).catch(() => null)) return false;
  }
  return true;
}

function assertTrashId(id) {
  const s = String(id || '');
  if (!TRASH_ID.test(s)) throw new Error('Invalid trash id');
  return s;
}

async function readValidTrashEntry(fs, id) {
  if (!TRASH_ID.test(id)) return null;
  const entryDir = paths.join(TRASH_DIR, id);
  const itemPath = paths.join(entryDir, 'item');
  const itemStat = await fs.stat(itemPath).catch(() => null);
  if (!itemStat) return null;
  const meta = await readJsonFile(fs, paths.join(entryDir, 'meta.json'), null);
  if (!meta || typeof meta !== 'object' || Array.isArray(meta) || meta.id !== id) return null;
  return { id, entryDir, itemPath, meta };
}

// ---------- Local API factory ----------

/**
 * Build an in-page window.api backed by src/core/library.js and a Platform adapter.
 * Registers a blob-URL resolver via setLibUrlResolver(); call dispose() on teardown.
 */
export async function createLocalApi({
  platform,
  stateFs = null,
  version = '0.0.0',
  platformName = 'web',
  libraryLabel = 'Browser storage',
  capabilities = null,
  pro = null,
  proOpen = false,
  test = false,
  agreementTest = false,
  blobUrlApi = globalThis.URL,
  maxBlobEntries = DEFAULT_MAX_BLOB_ENTRIES,
  maxBlobBytes = DEFAULT_MAX_BLOB_BYTES,
  pickFiles = defaultPickFiles,
  clipboard = globalThis.navigator && globalThis.navigator.clipboard,
  readAsset = readWebAsset,
  ocr = null,
  bgRemove = null,
  googleClientId = '',
  googleTokens = null,
  driveFetch = null,
  sharePdf = null,
} = {}) {
  if (!platform || !platform.fs) throw new TypeError('createLocalApi requires a platform adapter');
  const appStateFs = stateFs || createMemoryPlatform().fs;
  const library = new Library(platform);
  const speller = createWebSpeller();
  // Text recognition: the desktop's pool with browser workers (started on first use).
  const ocrPool = ocr || createWebOcr();
  let bgRemover = bgRemove; // started on first use
  if (!platform.readOnly) await library.ensureRoot();

  const blobs = new BlobUrlStore(platform.fs, {
    blobUrlApi,
    maxEntries: maxBlobEntries,
    maxBytes: maxBlobBytes,
  });
  // Two callers pin notebooks: the editor (open and still preparing ones,
  // via lib-url.js) and Drive sync (open ones). Neither may unpin the other's.
  const pins = { editor: [], sync: [] };
  const pinNotebooks = (who, list) => {
    pins[who] = Array.isArray(list) ? list : [];
    blobs.setPinnedPrefixes([...pins.editor, ...pins.sync]);
  };
  setLibUrlResolver((rel, file) => blobs.get(resolveLibPath(rel, file)));
  setOpenLibNotebooksHandler((list) => pinNotebooks('editor', list));

  // Settings (persisted in stateFs, separate from the library folder).
  let settings = await readJsonFile(appStateFs, SETTINGS_FILE, {});
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) settings = {};
  let settingsWrite = Promise.resolve();

  function updateSettings(partial) {
    const run = settingsWrite.then(async () => {
      const previous = settings;
      const next = { ...previous, ...(partial || {}) };
      if (partial && Object.hasOwn(partial, 'keys') && !validBindings(next.keys)) {
        throw new Error('Invalid keyboard shortcuts.');
      }
      settings = next;
      try {
        await appStateFs.writeAtomic(SETTINGS_FILE, JSON.stringify(settings, null, 2));
      } catch (err) {
        settings = previous;
        throw err;
      }
      return { ...settings };
    });
    settingsWrite = run.catch(() => {});
    return run;
  }

  // Chat history (persisted in stateFs/chats.json, same shape as desktop ChatHistory).
  let chatWrite = Promise.resolve();
  const readChats = async () => {
    const j = await readJsonFile(appStateFs, CHATS_FILE, null);
    return j && Array.isArray(j.chats) ? j.chats : [];
  };
  const writeChats = (fn) => {
    const run = chatWrite.then(async () => {
      const next = await fn(await readChats());
      await appStateFs.writeAtomic(CHATS_FILE, JSON.stringify({ version: 1, chats: next }));
    });
    chatWrite = run.catch(() => {});
    return run;
  };

  // Event registries.
  const listeners = {
    cloudStatus: new Set(),
    cloudRequestSync: new Set(),
    libraryChanged: new Set(),
    chatEvent: new Set(),
  };
  const noopListener = () => {};

  // Google Drive sync: only with a Web OAuth client id from the build, and
  // never in a read-only tab (downloads would have nowhere to go).
  const cloud = googleClientId && !platform.readOnly ? new WebCloud({
    platform,
    stateFs: appStateFs,
    tokens: googleTokens || createGisTokenProvider({ clientId: googleClientId }),
    fetch: driveFetch,
    auto: () => !(settings.drive && settings.drive.auto === false),
    onStatus: (st) => { for (const fn of listeners.cloudStatus) { try { fn(st); } catch { /* ignore */ } } },
    requestSync: () => { for (const fn of listeners.cloudRequestSync) { try { fn(); } catch { /* ignore */ } } },
    onLibraryChanged: () => { for (const fn of listeners.libraryChanged) { try { fn(); } catch { /* ignore */ } } },
  }) : null;
  if (cloud) await cloud.start();

  const caps = { ...allOffCapabilities(), ...(capabilities || {}), ...(cloud && { driveSync: true }) };
  const stableVersion = String(version || '0.0.0').replace(/-.*$/, '') || '0.0.0';
  const proState = () => {
    if (pro && typeof pro === 'object') return { ...pro };
    if (proOpen) return { pro: true, reason: 'test build' };
    return licenceState({ version: stableVersion, key: settings.proKey || '', verified: false });
  };

  async function warmNotebookSources(rel, nb) {
    const files = new Set();
    if (nb && nb.hasPdf) files.add((nb.sources && nb.sources.main && nb.sources.main.file) || 'source.pdf');
    for (const s of Object.values((nb && nb.sources) || {})) {
      if (s && s.file) files.add(s.file);
    }
    await Promise.all([...files].map((f) => blobs.ensure(resolveLibPath(rel, f), { kind: 'pdf' })));
  }

  async function warmPageAssets(rel, pages) {
    const srcs = new Set();
    for (const data of Object.values(pages || {})) {
      for (const it of (data && data.items) || []) {
        if (it && it.src && typeof it.src === 'string') srcs.add(it.src);
      }
    }
    await Promise.all([...srcs].map((src) => blobs.ensure(resolveLibPath(rel, src), { kind: 'asset' })));
  }

  async function renderExportPdf(rel, pageIds, inline, editorPages) {
    const { default: { exportNotebook } } = await import('../core/export.js');
    const notebook = await library.readNotebook(rel);
    // Read-only editors can recover PDF pages that are absent from notebook.json.
    if (editorPages) notebook.pages = editorPages;
    const ids = await library.listPageFiles(rel);
    const pages = await library.readPages(rel, ids);
    const sourcePath = (src) => {
      const source = notebook.sources && notebook.sources[src];
      const file = source ? source.file : src === 'main' ? 'source.pdf' : null;
      const relativeFile = file && paths.normalize(file);
      return relativeFile ? paths.join(normalizeRel(rel), relativeFile) : null;
    };
    const bytes = await exportNotebook({
      notebook, pages, pageIds, inline,
      checkSources: async (sources) => {
        let total = 0;
        for (const src of sources) {
          const file = sourcePath(src);
          if (!file) continue;
          total += (await platform.fs.stat(file)).size;
          if (total > MAX_EXPORT_SOURCE_MIB * 1024 * 1024) {
            throw new Error(`Browser PDF export supports up to ${MAX_EXPORT_SOURCE_MIB} MiB of source PDFs. Try exporting from the desktop app.`);
          }
        }
      },
      readSource: async (src) => {
        const file = sourcePath(src);
        return file ? platform.fs.readFile(file) : null;
      },
      readAsset: (name) => library.readAsset(rel, name),
      readFont: (file) => {
        if (file.startsWith('user:') && USER_FILE.test(file.slice(5))) {
          return platform.fs.readFile(paths.join('.fonts', file.slice(5)));
        }
        if (!/^[A-Za-z0-9_.-]+\.ttf$/.test(file)) throw new Error('Bad font');
        return readAsset(`fonts/${file}`);
      },
    });
    const name = (notebook.title || 'Notebook').replace(/[<>:"/\\|?*]/g, ' ') + '.pdf';
    return { bytes, name, notebook };
  }

  const api = {
    // ---------- App & settings ----------
    info: async () => ({
      libraryRoot: libraryLabel,
      settings: { ...settings },
      version,
      platform: platformName,
      capabilities: { ...caps },
      readOnly: !!platform.readOnly,
      readOnlyReason: platform.readOnlyReason || null,
      readOnlyMessage: !platform.readOnly ? null
        : platform.readOnlyReason === 'no-locks' ? NO_LOCKS_MESSAGE
          : platform.readOnlyReason === 'locked' ? 'StudyNotes is open in another tab. This tab is read-only.'
            : 'Read-only mode: changes cannot be saved.',
      test: !!test,
      agreementTest: !!agreementTest,
      pro: proState(),
    }),
    setSettings: (partial) => updateSettings(partial),
    setTheme: async (pref) => {
      if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.style.colorScheme = pref === 'dark' ? 'dark' : pref === 'system' ? 'light dark' : 'light';
      }
    },
    chooseLibrary: () => notSupported('chooseLibrary'),
    showLibraryFolder: async () => 'Not supported in this build.',
    closeReady: async () => {},
    closeAck: async () => {},
    notices: async () => {
      try {
        return new TextDecoder().decode(await readAsset('THIRD-PARTY-NOTICES.txt'));
      } catch {
        return '';
      }
    },
    startupReport: async () => null,
    exportSettings: () => notSupported('exportSettings'),
    importSettings: () => notSupported('importSettings'),

    // ---------- Library (notebooks, folders) ----------
    list: async (rel = '') => {
      const res = await library.listFolder(rel);
      const activeCovers = new Set();
      await Promise.all(res.notebooks.map(async (nb) => {
        if (!nb.cover) return;
        const p = resolveLibPath(nb.path, 'cover.png');
        activeCovers.add(p);
        await blobs.ensure(p, { kind: 'cover' });
      }));
      blobs.pruneKind('cover', activeCovers);
      return res;
    },
    allFolders: () => library.listAllFolders(),
    createFolder: (parentRel, name) => library.createFolder(parentRel, name),
    createNotebook: (parentRel, opts) => library.createNotebook(parentRel, opts),
    importDialog: async (parentRel) =>
      api.importFiles(parentRel, await pickFiles({ accept: 'application/pdf,.pdf', multiple: true, maxBytes: MAX_IMPORT_PDF_BYTES })),
    // Picker entries, or the File objects of a drop or paste (see pathForFile).
    importFiles: async (parentRel, files) => {
      // like the desktop: only PDFs are imported, other files are skipped
      const picked = (files || []).filter((f) => !f || !f.name || /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
      let knownTotal = 0;
      for (const f of picked) {
        if (!f) continue;
        const size = typeof f.size === 'number' ? f.size : (f.bytes ? f.bytes.byteLength : 0);
        if (size > MAX_IMPORT_PDF_BYTES) throw importTooLargeError(f.name);
        knownTotal += size;
        if (knownTotal > MAX_IMPORT_PDF_BYTES) throw importBatchTooLargeError(picked.length);
      }
      const out = [];
      let totalRead = 0;
      for (const f of picked) {
        const bytes = await readPickedBytes(f);
        if (!bytes) continue;
        if (bytes.byteLength > MAX_IMPORT_PDF_BYTES) throw importTooLargeError(f.name);
        totalRead += bytes.byteLength;
        if (totalRead > MAX_IMPORT_PDF_BYTES) throw importBatchTooLargeError(picked.length);
        const rel = await library.importPdf(parentRel, {
          name: f.name || 'Imported.pdf',
          copyTo: (target) => platform.fs.writeAtomic(target, bytes),
        });
        const srcPath = resolveLibPath(rel, 'source.pdf');
        const st = await platform.fs.stat(srcPath).catch(() => null);
        blobs.put(srcPath, bytes, 'application/pdf', { mtimeMs: st ? st.mtimeMs : 0, kind: 'pdf' });
        out.push(rel);
      }
      return out;
    },
    readNotebook: async (rel) => {
      const nb = await library.readNotebook(rel);
      await warmNotebookSources(rel, nb);
      return nb;
    },
    writeNotebook: (rel, nb) => library.writeNotebook(rel, nb),
    rename: async (rel, name) => {
      const oldRel = normalizeRel(rel);
      const nextRel = await library.rename(rel, name);
      blobs.rekeyPrefix(oldRel, normalizeRel(nextRel));
      return nextRel;
    },
    move: async (rel, destFolderRel) => {
      const oldRel = normalizeRel(rel);
      const nextRel = await library.move(rel, destFolderRel);
      blobs.rekeyPrefix(oldRel, normalizeRel(nextRel));
      return nextRel;
    },
    duplicate: (rel) => library.duplicateNotebook(rel),
    trash: async (rel) => {
      if (library.isRoot(rel)) throw new Error('Cannot delete the library root');
      const norm = normalizeRel(rel);
      await runFsBatch(platform.fs, async (fs) => {
        const st = await fs.stat(norm);
        if (!st) return;
        const nbFile = paths.join(norm, 'notebook.json');
        const isNb = !!(await fs.stat(nbFile).catch(() => null));
        let title = paths.basename(norm);
        if (isNb) {
          const nb = await readJsonFile(fs, nbFile, null);
          if (nb && nb.title) title = nb.title;
        }
        const id = `${platform.now()}-${platform.randomHex(6)}`;
        const entryDir = paths.join(TRASH_DIR, id);
        await fs.rename(norm, paths.join(entryDir, 'item'));
        await fs.writeAtomic(paths.join(entryDir, 'meta.json'), JSON.stringify({
          id,
          originalPath: norm,
          name: paths.basename(norm),
          title,
          isFolder: !isNb,
          deletedAt: platform.now(),
        }));
      });
      if (typeof library._invalidateCacheUnder === 'function') library._invalidateCacheUnder(norm);
      blobs.revokePrefix(norm);
    },
    listTrash: async () => {
      const entries = await platform.fs.list(TRASH_DIR).catch(() => []);
      const out = [];
      for (const e of entries) {
        if (!e.dir) continue;
        const valid = await readValidTrashEntry(platform.fs, e.name);
        if (!valid) continue;
        const { meta } = valid;
        out.push({
          id: e.name,
          originalPath: String(meta.originalPath || meta.name || e.name),
          name: String(meta.name || paths.basename(String(meta.originalPath || e.name))),
          title: String(meta.title || meta.name || e.name),
          isFolder: !!meta.isFolder,
          deletedAt: Number(meta.deletedAt) || 0,
        });
      }
      out.sort((a, b) => b.deletedAt - a.deletedAt);
      return out;
    },
    restoreTrash: async (id) => {
      const safeId = assertTrashId(id);
      return runFsBatch(platform.fs, async (fs) => {
        const valid = await readValidTrashEntry(fs, safeId);
        if (!valid) throw Object.assign(new Error('Trash item not found'), { code: 'ENOENT' });
        const { entryDir, itemPath, meta } = valid;
        const orig = meta && meta.originalPath ? normalizeRel(meta.originalPath) : '';
        const origParent = orig ? paths.dirname(orig) : '';
        const parent = (await canRestoreIntoParent(fs, origParent)) ? origParent : '';
        if (parent) await fs.mkdirp(parent);
        const name = (meta && meta.name) || (orig ? paths.basename(orig) : 'Restored');
        const target = await uniquePathInDir(fs, parent, name);
        await fs.rename(itemPath, target);
        await fs.remove(entryDir);
        await fs.removeEmptyDir(TRASH_DIR).catch(() => {});
        return target;
      });
    },
    deleteTrashItem: async (id) => {
      const safeId = assertTrashId(id);
      await runFsBatch(platform.fs, async (fs) => {
        const valid = await readValidTrashEntry(fs, safeId);
        if (!valid) throw Object.assign(new Error('Trash item not found'), { code: 'ENOENT' });
        await fs.remove(valid.entryDir);
        await fs.removeEmptyDir(TRASH_DIR).catch(() => {});
      });
    },
    emptyTrash: async () => {
      await runFsBatch(platform.fs, async (fs) => {
        const entries = await fs.list(TRASH_DIR).catch(() => []);
        for (const e of entries) {
          if (!e.dir) continue;
          const valid = await readValidTrashEntry(fs, e.name);
          if (!valid) continue;
          await fs.remove(valid.entryDir);
        }
        await fs.removeEmptyDir(TRASH_DIR).catch(() => {});
      });
    },
    search: (query) => searchLibrary(library, query),

    // ---------- Pages & assets ----------
    readPages: async (rel) => {
      const ids = await library.listPageFiles(rel);
      const pages = await library.readPages(rel, ids);
      await warmPageAssets(rel, pages);
      return pages;
    },
    writePage: (rel, pageId, data) => library.writePage(rel, pageId, data),
    // A sync may be writing this notebook right now.
    cleanupPages: async (rel) => (cloud && cloud.running ? [] : library.cleanupPages(rel)),
    readText: (rel, src) => library.readText(rel, src),
    writeText: (rel, data, src) => library.writeText(rel, data, src),
    writeAsset: async (rel, bytes, ext) => {
      const u8 = toUint8Array(bytes);
      const name = await library.writeAsset(rel, u8, ext);
      const fullPath = resolveLibPath(rel, name);
      const st = await platform.fs.stat(fullPath).catch(() => null);
      blobs.put(fullPath, u8, mimeForPath(name), { mtimeMs: st ? st.mtimeMs : 0, kind: 'asset', reuse: true });
      return name;
    },
    writeCover: async (rel, bytes) => {
      const u8 = toUint8Array(bytes);
      await library.writeCover(rel, u8);
      const fullPath = resolveLibPath(rel, 'cover.png');
      const st = await platform.fs.stat(fullPath).catch(() => null);
      blobs.put(fullPath, u8, 'image/png', { mtimeMs: st ? st.mtimeMs : 0, kind: 'cover' });
    },
    addSourceDialog: async (rel) => {
      const picked = await pickFiles({ accept: 'application/pdf,.pdf', multiple: false, maxBytes: MAX_IMPORT_PDF_BYTES });
      return api.addSourceFile(rel, picked && picked[0]);
    },
    addSourceFile: async (rel, first) => {
      // a dropped file is not checked by the picker: refuse it before reading it into memory
      if (first && typeof first.size === 'number' && first.size > MAX_IMPORT_PDF_BYTES) throw importTooLargeError(first.name);
      const bytes = await readPickedBytes(first);
      if (!bytes) return null;
      if (bytes.byteLength > MAX_IMPORT_PDF_BYTES) throw importTooLargeError(first.name);
      const src = await library.addSource(rel, {
        name: first.name || 'Document.pdf',
        copyTo: (target) => platform.fs.writeAtomic(target, bytes),
      });
      const fullPath = resolveLibPath(rel, src.file);
      const st = await platform.fs.stat(fullPath).catch(() => null);
      blobs.put(fullPath, bytes, 'application/pdf', { mtimeMs: st ? st.mtimeMs : 0, kind: 'pdf' });
      return src;
    },
    pickImages: async () => {
      const picked = await pickFiles({ accept: 'image/png,image/jpeg,image/gif,image/webp,image/bmp', multiple: true, maxBytes: MAX_IMPORT_PDF_BYTES });
      const out = [];
      for (const f of picked || []) {
        const bytes = await readPickedBytes(f);
        if (bytes) out.push({ name: f.name || 'image.png', bytes });
      }
      return out;
    },
    readImageFile: () => notSupported('readImageFile'),
    // Offline background removal in a browser worker (onnxruntime-web, WebAssembly).
    // Pro gating happens in the renderer, as on the desktop.
    removeBackground: (bytes) => {
      if (!caps.bgRemove) return notSupported('removeBackground');
      bgRemover ||= createWebBgRemove();
      return bgRemover.removeBackground(bytes);
    },

    // ---------- Export ----------
    exportPdf: async (rel, pageIds, inline, editorPages) => {
      const { bytes, name, notebook } = await renderExportPdf(rel, pageIds, inline, editorPages);
      if (sharePdf) {
        const res = await sharePdf({ bytes, filename: name, title: notebook.title || 'Notebook' });
        return res && res.canceled ? null : name;
      }
      const url = blobUrlApi.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        setTimeout(() => blobUrlApi.revokeObjectURL(url), 0);
      }
      return name;
    },
    exportTo: () => notSupported('exportTo'),
    send: async (rel, pageIds, via, label, inline, editorPages) => {
      if (!sharePdf || !caps.send) return notSupported('send');
      const { bytes, name, notebook } = await renderExportPdf(rel, pageIds, inline, editorPages);
      const cleanTitle = notebook.title || 'Notebook';
      const title = cleanTitle + (label ? ' – ' + label : '');
      const filename = label
        ? `${cleanTitle.replace(/[<>:"/\\|?*]/g, ' ')} – ${String(label).replace(/[<>:"/\\|?*]/g, ' ')}.pdf`
        : name;
      return sharePdf({ bytes, filename, title });
    },

    // ---------- Sync & cloud ----------
    cloudInfo: async () => (cloud ? cloud.info() : {
      configured: false,
      ownClient: false,
      account: null,
      status: { state: 'idle', message: 'Google Drive sync is not supported in this build yet.' },
      auto: false,
    }),
    cloudConfigure: async (cfg) => {
      if (!cloud) return notSupported('cloudConfigure');
      // Only the automatic-sync switch applies: the web build has one client id.
      await updateSettings({ drive: { auto: !(cfg && cfg.auto === false) } });
      cloud.schedule();
      return cloud.info();
    },
    cloudSignIn: async () => {
      if (!cloud) return notSupported('cloudSignIn');
      const account = await cloud.signIn();
      return { account, info: await cloud.info() };
    },
    cloudSignOut: async () => {
      if (!cloud) return notSupported('cloudSignOut');
      await cloud.signOut();
      return cloud.info();
    },
    cloudSync: (opts) => (cloud ? cloud.sync(opts || {}) : notSupported('cloudSync')),
    cloudOpenNotebooks: async (list) => {
      pinNotebooks('sync', list);
      if (cloud) cloud.setOpenNotebooks(list);
    },

    // ---------- Recognition (OCR, handwriting, spelling) ----------
    ocrStatus: () => ocrPool.status(),
    ocrRecognize: (image, langs) => ocrPool.recognize(image, langs),
    ocrGoogle: () => notSupported('ocrGoogle'),
    readOcr: (rel, src) => library.readOcr(rel, src),
    writeOcr: (rel, data, src) => library.writeOcr(rel, data, src),
    ocrSpell: speller.check,
    inkRecognize: () => notSupported('inkRecognize'),
    inkRecognizeLive: () => notSupported('inkRecognizeLive'),
    inkGoogle: () => notSupported('inkGoogle'),
    inkRecognizers: async () => [],

    // ---------- Backup ----------
    exportBackup: () => notSupported('exportBackup'),
    importBackup: () => notSupported('importBackup'),
    testExportBackup: () => notSupported('testExportBackup'),
    testImportBackup: () => notSupported('testImportBackup'),
    backupSnapshotNow: async () => ({ saved: [] }),
    backupList: async () => [],
    backupRestore: () => notSupported('backupRestore'),
    backupOpenFolder: async () => 'Not supported in this build.',

    // ---------- External PDFs ----------
    extPending: async () => [],
    extOpen: () => notSupported('extOpen'),
    extPath: async () => null,
    extWrite: () => notSupported('extWrite'),
    extWriteAll: async () => [],
    extPickFill: async () => null,

    // ---------- Signatures & forms ----------
    formFields: async () => [],
    sigList: async () => [],
    sigSave: () => notSupported('sigSave'),
    sigRemove: async () => {},

    // ---------- Other ----------
    // Page canvases have pointer-events disabled. Find their page first,
    // then map the CSS position into each visible bitmap at its own scale.
    screenPixel: async (x, y) => {
      const page = globalThis.document?.elementFromPoint(x, y)?.closest('.page');
      if (!page) return null;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = getComputedStyle(page).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      for (const layer of page.querySelectorAll('.page-bg canvas, .page-ink')) {
        const r = layer.getBoundingClientRect();
        if (!layer.width || !layer.height || x < r.left || x >= r.right || y < r.top || y >= r.bottom) continue;
        const sx = Math.floor((x - r.left) * layer.width / r.width);
        const sy = Math.floor((y - r.top) * layer.height / r.height);
        ctx.drawImage(layer, sx, sy, 1, 1, 0, 0, 1, 1);
      }
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
    },
    clipboardFiles: async () => [],
    copyToClipboard: async ({ png, text, html } = {}) => {
      const bytes = png ? toUint8Array(png) : null;
      if (clipboard && typeof clipboard.write === 'function' && typeof ClipboardItem !== 'undefined') {
        try {
          const items = {
            'text/plain': new Blob([text || ''], { type: 'text/plain' }),
          };
          const htmlBody = (bytes ? `<img src="data:image/png;base64,${uint8ToBase64(bytes)}">` : '')
            + (text ? `<p>${escapeHtml(text)}</p>` : '')
            + (html || '');
          if (htmlBody) items['text/html'] = new Blob([htmlBody], { type: 'text/html' });
          if (bytes) items['image/png'] = new Blob([bytes], { type: 'image/png' });
          await clipboard.write([new ClipboardItem(items)]);
          return !!bytes;
        } catch { /* fall through to writeText */ }
      }
      if (clipboard && typeof clipboard.writeText === 'function') {
        await clipboard.writeText(String(text || ''));
      }
      return false;
    },
    copyText: async (text) => {
      if (clipboard && typeof clipboard.writeText === 'function') {
        await clipboard.writeText(String(text || ''));
      }
    },
    // The page has no file paths: the File itself stands in for one.
    pathForFile: (file) => (typeof file?.arrayBuffer === 'function' ? file : ''),
    setProKey: async (key) => {
      if (!pro && !proOpen) {
        const cleaned = String(key || '').replace(/\s+/g, '');
        await updateSettings({ proKey: cleaned });
      }
      return proState();
    },
    activatePro: async () => ({ state: proState(), ...(!proState().pro && { code: 'offline' }) }),
    restorePro: async () => ({ state: proState(), code: 'google_sign_in' }),
    releasePro: async () => ({ state: proState(), code: 'not_available' }),
    proOffer: async () => ({ available: false }),
    buyPro: async () => false,
    claimPro: async () => ({ code: 'not_available' }),
    cancelPurchase: async () => {},
    listFonts: async () => {
      const entries = await platform.fs.list('.fonts').catch(() => []);
      const files = entries
        .filter((e) => !e.dir && USER_FILE.test(e.name))
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b));
      const keep = new Set();
      await Promise.all(files.map(async (f) => {
        const p = resolveLibPath('.fonts', f);
        keep.add(p);
        await blobs.ensure(p, { kind: 'font' });
      }));
      blobs.pruneKind('font', keep);
      return files;
    },
    addFonts: () => notSupported('addFonts'),
    removeFont: () => notSupported('removeFont'),
    openFontsFolder: async () => {},
    getUpdate: async () => null,
    installUpdate: () => notSupported('installUpdate'),

    // ---------- Events ----------
    onBeforeClose: noopListener,
    onProChanged: noopListener,
    onOpenFile: noopListener,
    onUpdate: noopListener,
    onUpdateProgress: noopListener,
    onExtConflict: noopListener,
    onExtError: noopListener,
    onCloudStatus: (fn) => { if (typeof fn === 'function') listeners.cloudStatus.add(fn); },
    onCloudRequestSync: (fn) => { if (typeof fn === 'function') listeners.cloudRequestSync.add(fn); },
    onLibraryChanged: (fn) => { if (typeof fn === 'function') listeners.libraryChanged.add(fn); },

    // ---------- AI, chat, speech, stickers ----------
    aiInfo: async () => ({ providers: {}, keys: {}, used: 0 }),
    aiSetKey: () => notSupported('aiSetKey'),
    aiModels: () => notSupported('aiModels'),
    aiRequest: () => notSupported('aiRequest'),
    chatAuth: () => notSupported('chatAuth'),
    chatInfo: async () => ({ found: false, path: '', version: '' }),
    chatDetect: async () => ({}),
    chatModels: async () => null,
    chatSend: async (id) => {
      queueMicrotask(() => {
        for (const fn of listeners.chatEvent) {
          try { fn(id, { kind: 'done', error: 'Chat CLI is not supported in this build.' }); } catch { /* ignore */ }
        }
      });
      return false;
    },
    chatList: async () => (await readChats()).map(({ id, title, notebook, updated, sessionId }) => ({ id, title, notebook, updated, sessionId })),
    chatGet: async (id) => (await readChats()).find((c) => c.id === id) || null,
    chatSave: (chat) => {
      if (!chat || typeof chat.id !== 'string' || !/^[\w-]{1,64}$/.test(chat.id)) {
        return Promise.reject(new Error('bad chat'));
      }
      return writeChats((chats) => [
        { ...chat, updated: platform.now() },
        ...chats.filter((c) => c.id !== chat.id),
      ].slice(0, MAX_CHATS));
    },
    chatDelete: (id) => writeChats((chats) => chats.filter((c) => c.id !== id)),
    chatStop: async () => {},
    onChatEvent: (fn) => { if (typeof fn === 'function') listeners.chatEvent.add(fn); },
    // speech to text runs on the desktop only (transcribe.cpp)
    speechStatus: async () => ({ supported: false }),
    speechModels: async () => ({ models: [], selectedId: null, suggestedId: null, tier: 'cpu', gpus: [] }),
    speechDownload: () => notSupported('speechDownload'),
    speechCancelDownload: async () => {},
    speechRemove: async () => {},
    speechLink: () => notSupported('speechLink'),
    speechOldModels: async () => ({ bytes: 0 }),
    speechRemoveOldModels: async () => {},
    speechUnload: async () => true,
    speechBegin: () => notSupported('speechBegin'),
    speechFeed: () => notSupported('speechFeed'),
    speechFinish: () => notSupported('speechFinish'),
    speechCancel: async () => {},
    speechTranscribe: () => notSupported('speechTranscribe'),
    speechTranscribeCancel: async () => {},
    onSpeechProgress: noopListener,
    stickerPack: () => notSupported('stickerPack'),
    stickerPicture: () => notSupported('stickerPicture'),
    stickerRemove: async () => {},

    // ---------- Reference reader (desktop-only) ----------
    readerOpen: () => notSupported('readerOpen'),
    readerDock: () => notSupported('readerDock'),
    readerUndock: () => notSupported('readerUndock'),
    readerClose: async () => {},
    readerPick: async () => null,
    readerReport: async () => {},
    readerYield: async () => {},
    onReaderZone: noopListener,
    onReaderState: noopListener,
    onReaderDocked: noopListener,
    onReaderUndocked: noopListener,

    // ---------- Study session (desktop-only) ----------
    studyStart: () => notSupported('studyStart'),
    studyState: async () => null,
    studyCapture: async () => {},
    studyToggle: () => notSupported('studyToggle'),
    studyNote: async () => {},
    studyRemove: async () => {},
    studyFinish: () => notSupported('studyFinish'),
    studyImage: () => notSupported('studyImage'),
    studyBarHeight: async () => {},
    snipDone: async () => {},
    onStudyState: noopListener,
    onStudyPaused: noopListener,
    onStudyHotkey: noopListener,
    onStudyError: noopListener,
    onStudyDone: noopListener,
    onSnipRect: noopListener,
    onSnipImage: noopListener,

    // ---------- Claude MCP (desktop-only) ----------
    mcpSetEnabled: async (on) => {
      if (!on) return false;
      return notSupported('mcpSetEnabled');
    },
    mcpInstallClaude: () => notSupported('mcpInstallClaude'),
    mcpTest: async () => ({ files: [], pipe: false, bridge: null, tools: 0, error: 'MCP is not supported in this build.' }),
    onMcpCall: noopListener,
    mcpResult: () => {},
  };

  const dispose = () => {
    if (cloud) cloud.dispose();
    speller.dispose();
    ocrPool.close();
    bgRemover?.dispose();
    setOpenLibNotebooksHandler(null);
    blobs.dispose();
    setLibUrlResolver(null);
    for (const set of Object.values(listeners)) set.clear();
  };

  return { api, library, blobs, cloud, dispose };
}

/**
 * Bootstrap window.api in the browser (IndexedDB-backed memory platforms) or
 * in Capacitor (pre-built native filesystem platforms passed via opts).
 */
export async function installWebApi(opts = {}) {
  const ownsPlatforms = !opts.platform;
  const [platform, statePlatform] = ownsPlatforms
    ? await Promise.all([
      openIndexedDbPlatform({
        dbName: opts.libraryDbName || 'studynotes-library',
        indexedDB: opts.indexedDB,
        locks: opts.locks,
      }),
      openIndexedDbPlatform({
        dbName: opts.stateDbName || 'studynotes-state',
        indexedDB: opts.indexedDB,
        locks: opts.locks,
      }),
    ])
    : [opts.platform, opts.statePlatform || null];
  const lockedByOtherTab = platform.readOnlyReason === 'locked' || (statePlatform && statePlatform.readOnlyReason === 'locked');
  if (lockedByOtherTab) {
    if (typeof platform.close === 'function') platform.close();
    if (statePlatform && typeof statePlatform.close === 'function') statePlatform.close();
    return { readOnly: true, readOnlyReason: 'locked', api: null, platform: null, statePlatform: null, dispose: () => {} };
  }
  const readOnly = !!(platform.readOnly || (statePlatform && statePlatform.readOnly));
  const readOnlyReason = platform.readOnlyReason || (statePlatform && statePlatform.readOnlyReason) || null;
  const local = await createLocalApi({
    ...opts,
    platform,
    stateFs: opts.stateFs || (statePlatform && statePlatform.fs) || null,
  });
  globalThis.window.api = local.api;
  const cleanup = () => {
    local.dispose();
    if (typeof platform.close === 'function') platform.close();
    if (statePlatform && typeof statePlatform.close === 'function') statePlatform.close();
  };
  const onPageShow = (event) => {
    if (event && event.persisted && globalThis.location && typeof globalThis.location.reload === 'function') {
      globalThis.location.reload();
    }
  };
  // Leaving the page: save what is still unsaved, then close the databases.
  const onPageHide = () => {
    platform.leave?.();
    statePlatform?.leave?.();
    Promise.resolve(opts.saveOnLeave?.())
      .catch((err) => console.error('Could not save while leaving the page', err))
      .then(cleanup);
  };
  const dispose = () => {
    if (typeof globalThis.window.removeEventListener === 'function') {
      globalThis.window.removeEventListener('pagehide', onPageHide);
      globalThis.window.removeEventListener('pageshow', onPageShow);
    }
    cleanup();
  };
  if (typeof globalThis.window.addEventListener === 'function') {
    globalThis.window.addEventListener('pagehide', onPageHide, { once: true });
    globalThis.window.addEventListener('pageshow', onPageShow);
  }
  return { ...local, readOnly, readOnlyReason, platform, statePlatform, dispose };
}
