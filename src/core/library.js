'use strict';
// Library storage: plain folders on disk so the user can put the library
// into OneDrive / Google Drive and get sync for free.
//
//   <root>/<Folder>/.../<Notebook>/notebook.json
//                                  source.pdf      (only for imported PDFs)
//                                  text.json       (extracted PDF text, for search)
//                                  ocr.json        (recognised text of scanned pages, with positions)
//                                  cover.png
//                                  pages/<pageId>.json   (ink + text boxes)
//
// A directory is a notebook if it contains notebook.json, otherwise a folder.

const paths = require('../shared/paths');
const { migrateNotebook, migratePage, pageIsEmpty, NOTEBOOK_VERSION } = require('../shared/format');
const { PAGE_SIZES, isDark } = require('../shared/paper');

const NOTEBOOK_FILE = 'notebook.json';
const VIEW_FILE = '.view.json';
const IMAGE_EXT = /^(png|jpg|jpeg|gif|webp)$/;
const PAGE_ID = /^[a-zA-Z0-9_-]+$/; // accepted when reading/writing a known id
const APP_ID = /^[a-z0-9]{6,40}$/;  // ids the app generates (hex / base36)

// A caller supplies the source and implements the copy using its own storage.
// The target is a normalized path relative to this library.
/** @typedef {(target: string) => Promise<void>} CopyIntoLibrary */
/** @typedef {{name: string, copyTo: CopyIntoLibrary}} PdfSource */

function sanitizeName(name) {
  let n = String(name || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  n = n.replace(/[. ]+$/, ''); // Windows: no trailing dot/space
  n = n.replace(/^[. ]+/, ''); // no leading dot (hidden/internal dirs like .trash, .fonts)
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n)) n = '_' + n;
  if (!n) n = 'Untitled';
  return n.slice(0, 120);
}

function assertVisibleName(name) {
  const n = String(name || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (n.startsWith('.')) throw new Error('Name cannot start with "."');
}

function normalizeRel(rel) {
  return paths.normalize(String(rel || '').replace(/\\/g, '/'));
}

async function exists(fs, p) {
  try { return !!(await fs.stat(p)); } catch { return false; }
}

async function uniqueChild(fs, dir, name) {
  const base = sanitizeName(name);
  let candidate = base;
  let i = 2;
  while (await exists(fs, paths.join(dir, candidate))) candidate = `${base} (${i++})`;
  return candidate;
}

async function readJson(fs, file, fallback) {
  try {
    return JSON.parse(await fs.readText(file));
  } catch (err) {
    if (fallback !== undefined && (err.code === 'ENOENT' || err instanceof SyntaxError)) return fallback;
    throw err;
  }
}

class Library {
  /** @param {import('../platform/types').Platform} platform */
  constructor(platform) {
    this.platform = platform;
    this.fs = platform.fs;
    this._nbCache = new Map(); // notebook dir -> { text, modified, mtimeMs } of notebook.json
    this._views = new Map();   // notebook dir -> last written .view.json text
  }

  async ensureRoot() {
    await this.fs.mkdirp('');
  }

  isRoot(rel) {
    return normalizeRel(rel) === '';
  }

  async isNotebook(rel) {
    return exists(this.fs, paths.join(normalizeRel(rel), NOTEBOOK_FILE));
  }

  async listFolder(rel = '') {
    const dir = normalizeRel(rel);
    const entries = await this.fs.list(dir);
    const folders = [];
    const notebooks = [];
    for (const e of entries) {
      if (!e.dir || e.name.startsWith('.')) continue;
      // a folder name the portable paths refuse (e.g. "A: Physics" made on Linux) is skipped, not fatal
      let child;
      try { child = paths.join(dir, e.name); } catch { continue; }
      const nbFile = paths.join(child, NOTEBOOK_FILE);
      if (await exists(this.fs, nbFile)) {
        const nb = await readJson(this.fs, nbFile, null);
        if (!nb) continue;
        const hasCover = await exists(this.fs, paths.join(child, 'cover.png'));
        notebooks.push({
          path: child,
          name: e.name,
          title: nb.title || e.name,
          modified: nb.modified || 0,
          pageCount: Array.isArray(nb.pages) ? nb.pages.length : 0,
          hasPdf: !!nb.hasPdf,
          kind: nb.kind || 'notebook',
          coverColor: nb.coverColor || null,
          cover: hasCover ? (nb.coverVersion || 1) : 0,
          // first page, so the library can draw the real cover / paper
          first: firstPageLook(nb),
        });
      } else {
        folders.push({ path: child, name: e.name });
      }
    }
    folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    notebooks.sort((a, b) => b.modified - a.modified);
    return { path: rel, folders, notebooks };
  }

  // All folders (for the "move to" picker).
  async listAllFolders() {
    const out = [{ path: '', name: 'Library' }];
    const walk = async (rel, depth) => {
      if (depth > 12) return;
      const { folders } = await this.listFolder(rel);
      for (const f of folders) {
        out.push({ path: f.path, name: f.name });
        await walk(f.path, depth + 1);
      }
    };
    await walk('', 0);
    return out;
  }

  // All notebooks anywhere in the library (for search).
  async listAllNotebooks() {
    const out = [];
    const walk = async (rel, depth) => {
      if (depth > 12) return;
      const { folders, notebooks } = await this.listFolder(rel);
      out.push(...notebooks);
      for (const f of folders) await walk(f.path, depth + 1);
    };
    await walk('', 0);
    return out;
  }

  async createFolder(parentRel, name) {
    if (name !== undefined && name !== null && String(name).trim() !== '') assertVisibleName(name);
    const parent = normalizeRel(parentRel);
    await this.fs.mkdirp(parent);
    const dir = paths.join(parent, await uniqueChild(this.fs, parent, name || 'New Folder'));
    await this.fs.mkdir(dir);
    return dir;
  }

  async _createNotebookDir(parentRel, title) {
    const parent = normalizeRel(parentRel);
    if (await this.isNotebook(parentRel) && parentRel) throw new Error('Cannot create inside a notebook');
    await this.fs.mkdirp(parent);
    const dirName = await uniqueChild(this.fs, parent, title);
    const dir = paths.join(parent, dirName);
    await this.fs.mkdir(dir);
    await this.fs.mkdirp(paths.join(dir, 'pages'));
    return dir;
  }

  // Blank notebook with one or more paper pages.
  async createNotebook(parentRel, { title = 'Untitled Notebook', paper = 'lined', size = 'A4', coverColor = '#3b6ea5', pageCount = 1, kind = 'notebook', landscape = false, pc = null, cover = null } = {}) {
    let [w, h] = PAGE_SIZES[size] || PAGE_SIZES.A4;
    if (landscape !== (w > h)) [w, h] = [h, w];
    const dir = await this._createNotebookDir(parentRel, title);
    const now = this.platform.now();
    if (kind === 'board') {
      const nb = {
        version: NOTEBOOK_VERSION, id: this.platform.randomHex(8), kind: 'board', title, created: now, modified: now, coverColor,
        hasPdf: false, sources: {}, paperDefault: 'board',
        // Endless page: world coordinates, the page box grows with the content.
        pages: [{ id: this.platform.randomHex(8), kind: 'board', paper: 'board', ox: -1600, oy: -1000, w: 3200, h: 2000 }],
      };
      await this.fs.writeAtomic(paths.join(dir, NOTEBOOK_FILE), JSON.stringify(nb));
      return dir;
    }
    const nb = {
      version: NOTEBOOK_VERSION,
      kind: 'notebook',
      sources: {},
      id: this.platform.randomHex(8),
      title: title,
      created: now,
      modified: now,
      coverColor: cover ? cover.color : coverColor,
      hasPdf: false,
      paperDefault: paper,
      ...(pc && pc !== 'cream' ? { pcDefault: pc } : {}),
      pages: Array.from({ length: Math.min(500, Math.max(1, Number(pageCount) | 0)) }, () => ({ id: this.platform.randomHex(8), kind: 'paper', paper, w, h, ...(pc && pc !== 'cream' ? { pc } : {}) })),
    };
    if (cover && cover.color) {
      // First page: the cover, with the title as an editable text box.
      const c = { style: cover.style === 'solid' ? 'solid' : 'simple', color: String(cover.color), accent: String(cover.accent || '#ffffff') };
      const page = { id: this.platform.randomHex(8), kind: 'paper', paper: 'cover', cover: c, w, h };
      nb.pages.unshift(page);
      // Title size: as large as fits – the longest word on one line, at most 3 lines.
      const boxW = w * 0.66, cw = 0.56; // average bold character width / font size
      const longest = Math.max(1, ...String(title).split(/\s+/).map((x) => x.length));
      const fs = Math.max(12, Math.round(Math.min(Math.min(w, h) * 0.06, boxW / (longest * cw), (3 * boxW) / (Math.max(1, String(title).length) * cw))));
      const text = { id: this.platform.randomHex(8), x: Math.round(w * 0.16), y: Math.round(h * 0.34 - fs * 1.6), w: Math.round(w * 0.66), fs, c: isDark(c.color) ? '#ffffff' : '#2b2b2b', text: title, ff: 'carlito', b: true, lay: 'f' };
      await this.fs.writeAtomic(this.pagePath(dir, page.id), JSON.stringify({ strokes: [], texts: [text], items: [] }));
    }
    await this.fs.writeAtomic(paths.join(dir, NOTEBOOK_FILE), JSON.stringify(nb));
    return dir;
  }

  // Copy a PDF into a new notebook. Page list is filled by the renderer on
  // first open (it needs pdf.js to know every page's size and rotation).
  /** @param {PdfSource} source */
  async importPdf(parentRel, { name, copyTo }, title) {
    const t = title || name.replace(/\.pdf$/i, '');
    const dir = await this._createNotebookDir(parentRel, t);
    try {
      await copyTo(paths.join(dir, 'source.pdf'));
      const now = this.platform.now();
      const nb = {
        version: NOTEBOOK_VERSION,
        kind: 'notebook',
        sources: { main: { file: 'source.pdf', name } },
        id: this.platform.randomHex(8),
        title: t,
        created: now,
        modified: now,
        coverColor: null,
        hasPdf: true,
        needsInit: true,
        paperDefault: 'blank',
        pages: [],
      };
      await this.fs.writeAtomic(paths.join(dir, NOTEBOOK_FILE), JSON.stringify(nb));
    } catch (err) {
      await this.fs.remove(dir);
      throw err;
    }
    return dir;
  }

  // The reading position (zoom, page, scroll) lives in ".view.json" next to
  // notebook.json: it is local to this PC, not synced and not part of backups,
  // so just opening and closing a notebook changes nothing that gets uploaded.
  async _readNotebookWith(fs, dir) {
    const nb = migrateNotebook(await readJson(fs, paths.join(dir, NOTEBOOK_FILE)));
    const view = await readJson(fs, paths.join(dir, VIEW_FILE), null).catch(() => null);
    if (view) nb.view = view;
    return nb;
  }

  async readNotebook(rel) {
    return this._readNotebookWith(this.fs, normalizeRel(rel));
  }

  async _writeNotebookWith(fs, dir, nb) {
    const { view, modified, ...content } = nb;
    let nextView;
    if (view) {
      const v = JSON.stringify(view);
      if (this._views.get(dir) !== v) { await fs.writeAtomic(paths.join(dir, VIEW_FILE), v); nextView = v; }
    }
    // Rewrite notebook.json only when its content really changed. The cache
    // is trusted only while the file's mtime is unchanged (sync, rename… may
    // have written it meanwhile).
    const file = paths.join(dir, NOTEBOOK_FILE);
    const text = JSON.stringify(content);
    const st = await fs.stat(file).catch(() => null);
    let cached = this._nbCache.get(dir);
    if (st && (!cached || cached.mtimeMs !== st.mtimeMs || cached.size !== st.size)) {
      try {
        const { view: _v, modified: m, ...old } = JSON.parse(await fs.readText(file));
        cached = { text: JSON.stringify(old), modified: m, mtimeMs: st.mtimeMs, size: st.size };
      } catch { cached = null; } // damaged: write
    }
    if (st && cached && cached.text === text) {
      nb.modified = cached.modified;
      return { modified: nb.modified, cache: cached, view: nextView };
    }
    nb.modified = this.platform.now();
    await fs.writeAtomic(file, JSON.stringify({ ...content, modified: nb.modified }));
    const st2 = await fs.stat(file).catch(() => null);
    const nextCache = { text, modified: nb.modified, mtimeMs: st2 ? st2.mtimeMs : 0, size: st2 ? st2.size : -1 };
    return { modified: nb.modified, cache: nextCache, view: nextView };
  }

  async writeNotebook(rel, nb) {
    const dir = normalizeRel(rel);
    const res = await this._writeNotebookWith(this.fs, dir, nb);
    if (res.view !== undefined) this._views.set(dir, res.view);
    if (res.cache) this._nbCache.set(dir, res.cache);
    return res.modified;
  }

  _runBatch(fn) {
    return typeof this.fs.batch === 'function' ? this.fs.batch(fn) : fn(this.fs);
  }

  _invalidateCacheUnder(prefix) {
    if (!prefix) return;
    const slash = prefix + '/';
    for (const k of [...this._nbCache.keys()]) {
      if (k === prefix || k.startsWith(slash)) this._nbCache.delete(k);
    }
    for (const k of [...this._views.keys()]) {
      if (k === prefix || k.startsWith(slash)) this._views.delete(k);
    }
  }

  pagePath(rel, pageId) {
    if (!PAGE_ID.test(pageId)) throw new Error('Bad page id');
    return paths.join(normalizeRel(rel), 'pages', pageId + '.json');
  }

  async readPage(rel, pageId) {
    return migratePage(await readJson(this.fs, this.pagePath(rel, pageId), {}));
  }

  async readPages(rel, pageIds) {
    const out = {};
    await Promise.all(pageIds.map(async (id) => { out[id] = await this.readPage(rel, id); }));
    return out;
  }

  async writePage(rel, pageId, data) {
    const file = this.pagePath(rel, pageId);
    if (pageIsEmpty(data)) {
      await this.fs.removeFile(file);
      return;
    }
    await this.fs.writeAtomic(file, JSON.stringify(data));
  }

  // Which pages have stored data (so the renderer only loads those).
  async listPageFiles(rel) {
    const dir = paths.join(normalizeRel(rel), 'pages');
    const files = (await this.fs.list(dir).catch(() => [])).filter((e) => !e.dir).map((e) => e.name);
    // Only files named like our own page ids. Anything else (e.g. a sync
    // client's conflict copy "abc (1).json" or "abc-PC.json") is left alone.
    return files.filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter((id) => APP_ID.test(id));
  }

  // Delete page files no longer referenced by notebook.json.
  // Remove page files the notebook no longer lists. Files newer than
  // notebook.json are kept: they may have just arrived from another PC
  // (sync writes pages first, notebook.json last). `remove` lets the app use
  // the Recycle Bin.
  async cleanupPages(rel, remove = (f) => this.fs.removeFile(f)) {
    const nb = await this.readNotebook(rel);
    const nbStat = await this.fs.stat(paths.join(normalizeRel(rel), NOTEBOOK_FILE));
    if (!nbStat) throw Object.assign(new Error(`ENOENT: ${NOTEBOOK_FILE} is gone`), { code: 'ENOENT' });
    const nbTime = nbStat.mtimeMs;
    const used = new Set(nb.pages.map((p) => p.id));
    const removed = [];
    for (const id of await this.listPageFiles(rel)) {
      if (used.has(id)) continue;
      const f = this.pagePath(rel, id);
      const st = await this.fs.stat(f).catch(() => null);
      if (!st || st.mtimeMs > nbTime) continue;
      await remove(f);
      removed.push(id);
    }
    return removed;
  }

  // Extracted PDF text for search: text.json for the main PDF,
  // sources/<id>.text.json for PDFs inserted later.
  textPath(rel, src = 'main') {
    if (src === 'main') return paths.join(normalizeRel(rel), 'text.json');
    if (!PAGE_ID.test(src)) throw new Error('Bad source id');
    return paths.join(normalizeRel(rel), 'sources', src + '.text.json');
  }

  async writeText(rel, data, src = 'main') {
    await this.fs.writeAtomic(this.textPath(rel, src), JSON.stringify(data));
  }

  async readText(rel, src = 'main') {
    return readJson(this.fs, this.textPath(rel, src), null);
  }

  // OCR result of scanned pages: ocr.json / sources/<id>.ocr.json.
  ocrPath(rel, src = 'main') {
    if (src === 'main') return paths.join(normalizeRel(rel), 'ocr.json');
    if (!PAGE_ID.test(src)) throw new Error('Bad source id');
    return paths.join(normalizeRel(rel), 'sources', src + '.ocr.json');
  }

  async writeOcr(rel, data, src = 'main') {
    await this.fs.writeAtomic(this.ocrPath(rel, src), JSON.stringify(data));
  }

  async readOcr(rel, src = 'main') {
    return readJson(this.fs, this.ocrPath(rel, src), null);
  }

  // Copy a PDF into the notebook so its pages can be inserted. The renderer
  // records it in notebook.json (it owns that file while the notebook is open).
  /** @param {PdfSource} source */
  async addSource(rel, { name, copyTo }) {
    const id = this.platform.randomHex(8);
    const file = 'sources/' + id + '.pdf';
    const dir = normalizeRel(rel);
    await this.fs.mkdirp(paths.join(dir, 'sources'));
    await copyTo(paths.join(dir, file));
    return { id, file, name };
  }

  // Store an image (pasted or inserted). Same content → same file.
  async writeAsset(rel, bytes, ext) {
    ext = String(ext || 'png').toLowerCase().replace('jpeg', 'jpg');
    if (!IMAGE_EXT.test(ext)) throw new Error('Unsupported image type: ' + ext);
    const hash = (await this.platform.hash.sha1(bytes)).slice(0, 20);
    const name = 'assets/' + hash + '.' + ext;
    const file = paths.join(normalizeRel(rel), name);
    if (!(await exists(this.fs, file))) await this.fs.writeAtomic(file, bytes);
    return name;
  }

  async readAsset(rel, name) {
    if (!/^assets\/[a-f0-9]{20}\.(png|jpg|gif|webp)$/.test(name)) throw new Error('Bad asset name');
    return this.fs.readFile(paths.join(normalizeRel(rel), name));
  }

  async writeCover(rel, pngBuffer) {
    // notebook.json (coverVersion) is updated by the renderer through its
    // normal save, so there is no read-modify-write race with the editor.
    await this.fs.writeAtomic(paths.join(normalizeRel(rel), 'cover.png'), pngBuffer);
  }

  // Rename a folder, or a notebook (title + directory). Returns the new path.
  async rename(rel, newName) {
    if (this.isRoot(rel)) throw new Error('Cannot rename the library root');
    assertVisibleName(newName);
    const src = normalizeRel(rel);
    const parent = paths.dirname(src);
    let nbRes = null;
    const target = await this._runBatch(async (fs) => {
      const isNb = await exists(fs, paths.join(src, NOTEBOOK_FILE));
      let dst = src;
      const wanted = sanitizeName(newName);
      const current = paths.basename(src);
      if (wanted !== current) {
        if (wanted.toLowerCase() === current.toLowerCase()) {
          // Only the case changes ("physik" -> "Physik"): Windows sees the same
          // name, so go through a temporary name.
          dst = paths.join(parent, wanted);
          const tmp = paths.join(parent, `${wanted}.${this.platform.randomHex(8)}.renaming`);
          await fs.rename(src, tmp);
          try {
            await fs.rename(tmp, dst);
          } catch (err) {
            await fs.rename(tmp, src);
            throw err;
          }
        } else {
          const dirName = await uniqueChild(fs, parent, newName);
          dst = paths.join(parent, dirName);
          await fs.rename(src, dst);
        }
      }
      if (isNb) {
        const nb = await this._readNotebookWith(fs, dst);
        nb.title = String(newName).trim() || nb.title;
        nbRes = await this._writeNotebookWith(fs, dst, nb);
      }
      return dst;
    });
    if (target !== src) this._invalidateCacheUnder(src);
    if (nbRes) {
      if (nbRes.view !== undefined) this._views.set(target, nbRes.view);
      if (nbRes.cache) this._nbCache.set(target, nbRes.cache);
    }
    return target;
  }

  async move(rel, destFolderRel) {
    if (this.isRoot(rel)) throw new Error('Cannot move the library root');
    const src = normalizeRel(rel);
    const dest = normalizeRel(destFolderRel);
    if (paths.isInside(src, dest)) throw new Error('Cannot move a folder into itself');
    if (paths.dirname(src) === dest) {
      if (await this.isNotebook(destFolderRel) && destFolderRel) throw new Error('Destination is a notebook');
      return rel;
    }
    const target = await this._runBatch(async (fs) => {
      if (destFolderRel && await exists(fs, paths.join(dest, NOTEBOOK_FILE))) throw new Error('Destination is a notebook');
      const dirName = await uniqueChild(fs, dest, paths.basename(src));
      const dst = paths.join(dest, dirName);
      try {
        await fs.rename(src, dst);
      } catch (err) {
        if (err.code !== 'EXDEV') throw err;
        await fs.copy(src, dst);
        await fs.remove(src);
      }
      return dst;
    });
    this._invalidateCacheUnder(src);
    return target;
  }

  async duplicateNotebook(rel) {
    const src = normalizeRel(rel);
    const nb = await this.readNotebook(rel);
    const dirName = await uniqueChild(this.fs, paths.dirname(src), (nb.title || 'Notebook') + ' copy');
    const target = paths.join(paths.dirname(src), dirName);
    await this.fs.copy(src, target);
    const copy = await this.readNotebook(target);
    copy.id = this.platform.randomHex(8);
    copy.title = dirName;
    await this.writeNotebook(target, copy);
    return target;
  }

  // Copy a notebook folder from outside the library (a backup) into `parentRel`
  // under a new name and id. Returns the new notebook's rel.
  /** @param {CopyIntoLibrary} copyTo copies the notebook contents into the target folder */
  async importNotebookCopy(copyTo, parentRel, title) {
    const parent = normalizeRel(parentRel);
    await this.fs.mkdirp(parent);
    const dirName = await uniqueChild(this.fs, parent, title);
    const target = paths.join(parent, dirName);
    await this.fs.mkdir(target);
    try {
      await copyTo(target);
      const nb = await this.readNotebook(target);
      nb.id = this.platform.randomHex(8);
      nb.title = dirName;
      await this.writeNotebook(target, nb);
    } catch (err) {
      await this.fs.remove(target);
      throw err;
    }
    return target;
  }

  // Permanently delete (main process prefers shell.trashItem; this is the fallback).
  async remove(rel) {
    if (this.isRoot(rel)) throw new Error('Cannot delete the library root');
    await this.fs.remove(normalizeRel(rel));
  }
}

function firstPageLook(nb) {
  const p = Array.isArray(nb.pages) && nb.pages[0];
  if (!p || p.kind !== 'paper') return null;
  const out = { paper: p.paper, w: p.w, h: p.h };
  if (p.cover) out.cover = p.cover;
  if (p.pc) out.pc = p.pc;
  return out;
}

module.exports = { Library, sanitizeName, PAGE_SIZES };
