'use strict';
// Local backups ("snapshots") of every notebook that changed, kept in a
// backup folder (desktop: next to the library folder):
//
//   <Library> Backups/
//     index.json                         which notebook was saved when
//     2026-10-20 14-00/<notebook rel>/   one folder per hour with changed notebooks
//
// Kept: every snapshot of today, the last one of each of the previous 7 days,
// and always the newest snapshot of every notebook. Page files are copied; big
// files that never change once written (PDFs, pictures) are hard-linked where
// the platform supports it (features.hardLinks), so a snapshot costs almost no
// disk space.
//
// Also repairs damaged page / notebook files (after a crash or power cut) from
// the newest snapshot that has an intact copy.
//
// Works on two platform adapters (src/platform/types.js): `library` is rooted
// at the library folder, `backups` at the backup folder.

const paths = require('../shared/paths');
const { notTmpFile, isSafeRelative, requireDirectory } = require('./backup-paths');

const NOTEBOOK_FILE = 'notebook.json';
const KEEP_DAYS = 7;
const IMMUTABLE = /\.(pdf|png|jpe?g|gif|webp|bmp)$/i;
const COPY_BATCH_SIZE = 8;
const DIRECTORY_MOVE = { directory: true };
const snapshotEntry = (name, dir) => !name.startsWith('.') && notTmpFile(name, dir);

const pad = (n) => String(n).padStart(2, '0');
const dayOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const stampOf = (d) => `${dayOf(d)} ${pad(d.getHours())}-00`;
const STAMP_RE = /^\d{4}-\d{2}-\d{2} \d{2}-00$/;

// UTF-8 text with a leading byte-order mark kept, as Node's readFile(…, 'utf8')
// does: such a file does not parse as JSON here.
async function readUtf8(fs, p) {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await fs.readFile(p));
}

async function exists(fs, p) {
  try { return !!(await fs.stat(p)); } catch { return false; }
}

/** All notebook folders in the library, as library-relative paths. */
async function findNotebooks(fs) {
  const out = [];
  const walk = async (rel, depth) => {
    if (depth > 16) return;
    let entries;
    try { entries = await fs.list(rel, { stats: false }); } catch { return; }
    if (entries.some((e) => !e.dir && e.name === NOTEBOOK_FILE)) { out.push(rel); return; }
    for (const e of entries) {
      if (e.dir && !e.name.startsWith('.')) await walk(rel ? rel + '/' + e.name : e.name, depth + 1);
    }
  };
  await walk('', 0);
  return out.filter(Boolean);
}

/** Files of one notebook: [{ rel (inside the notebook), size, mtimeMs }]. */
async function notebookFiles(fs, nbRel) {
  await requireDirectory(fs, nbRel);
  const out = [];
  const walk = async (rel) => {
    // strict: a file that cannot be read fails the notebook (skipped this
    // time) instead of a snapshot without that file.
    for (const e of await fs.list(paths.join(nbRel, rel), { directoryStats: false, strict: true, filter: snapshotEntry })) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.dir) await walk(r);
      else out.push({ rel: r, size: e.size, mtimeMs: e.mtimeMs });
    }
  };
  await walk('');
  return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

const signature = (library, files) => library.hash.md5(files.map((f) => `${f.rel}:${f.size}:${Math.round(f.mtimeMs)}`).join('\n'));

// index.json (version 2), keyed by the notebook's id so a renamed or moved
// notebook keeps its backups:
//   { version: 2, notebooks: { <id>: { rel, sig, stamps: [stamp], paths: { stamp: rel } } } }
async function loadIndex(fs) {
  try {
    const ix = JSON.parse(await readUtf8(fs, 'index.json'));
    if (ix && ix.version === 2 && ix.notebooks) return ix;
  } catch { /* first run (or an unreadable index: start a new one, old folders stay) */ }
  return { version: 2, notebooks: {} };
}
const saveIndex = (fs, ix) => fs.writeAtomic('index.json', JSON.stringify(ix));

async function notebookId(fs, rel, { strictRead = false } = {}) {
  let text;
  try { text = await readUtf8(fs, paths.join(rel, NOTEBOOK_FILE)); } catch (err) {
    if (strictRead) throw err;
    return null;
  }
  try {
    const nb = JSON.parse(text);
    if (nb && typeof nb.id === 'string' && nb.id) return nb.id;
  } catch { /* damaged */ }
  return null;
}

// Index entry for a notebook folder: by id, or (notebook.json damaged) by its path.
function entryFor(ix, id, rel) {
  if (id && ix.notebooks[id]) return [id, ix.notebooks[id]];
  for (const [k, rec] of Object.entries(ix.notebooks)) if (rec.rel === rel) return [k, rec];
  return [id, null];
}

// Copy one file from `source` (a PlatformFs) to `to` in `target` (a Platform),
// hard-linking where asked and possible. A missing source rejects with ENOENT.
async function copyFile(source, from, target, to, link) {
  if (target.fs.importFrom) return target.fs.importFrom(source, from, to, { link: link && !!(target.features && target.features.hardLinks) });
  await target.fs.writeAtomic(to, await source.readFile(from));
}

/**
 * Snapshot every notebook that changed since its last snapshot. A notebook
 * that fails (locked file, online-only file…) is skipped; the others are saved.
 * Callers must serialize snapshot runs for the same backup store.
 * @param {{ library: import('../platform/types').Platform, backups: import('../platform/types').Platform,
 *   now?: Date, skip?: (rel: string) => boolean }} args
 * @returns {Promise<{ saved: string[], failed: string[] }>} notebook rels
 */
async function snapshot({ library, backups, now = new Date(library.now()), skip }) {
  await requireDirectory(library.fs, '');
  const store = backups.fs;
  await store.mkdirp('');
  const ix = await loadIndex(store);
  const stamp = stampOf(now);
  const saved = [], failed = [];
  const notebooks = await findNotebooks(library.fs);
  const inspect = (rel) => rel && Promise.all([
    notebookFiles(library.fs, rel),
    notebookId(library.fs, rel, { strictRead: true }),
  ]).catch(() => null);
  let next = skip ? null : inspect(notebooks[0]);
  // Read one notebook ahead while keeping all writes in notebook order.
  for (const [i, nbRel] of notebooks.entries()) {
    if (skip?.(nbRel)) continue;
    const inspection = next ?? inspect(nbRel);
    if (!skip) next = inspect(notebooks[i + 1]);
    try {
      const [files, notebook] = (await inspection) || [];
      if (!files?.some((file) => file.rel === NOTEBOOK_FILE)) {
        failed.push(nbRel);
        continue;
      }
      const sig = await signature(library, files);
      const id = notebook || 'path:' + nbRel;
      const rec = ix.notebooks[id] || (ix.notebooks[id] = { rel: nbRel, sig: null, stamps: [], paths: {} });
      rec.rel = nbRel;
      if (rec.sig === sig) continue;
      const dest = paths.join(stamp, nbRel);
      const tmp = dest + '.partial';
      await store.remove(tmp);
      try {
        for (let i = 0; i < files.length; i += COPY_BATCH_SIZE) {
          // Wait for every in-flight copy before proceeding, even if a file vanished.
          const batch = await Promise.allSettled(files.slice(i, i + COPY_BATCH_SIZE).map(({ rel }) =>
            copyFile(library.fs, paths.join(nbRel, rel), backups, paths.join(tmp, rel), IMMUTABLE.test(rel))));
          const rejected = batch.find((result) => result.status === 'rejected');
          if (rejected) throw rejected.reason;
        }
      } catch (err) {
        await store.remove(tmp).catch(() => {});
        throw err;
      }
      // Replace this hour's earlier snapshot only once the new one is complete.
      const old = dest + '.old';
      const previousMoved = await store.stat(dest);
      if (previousMoved) {
        await store.remove(old);
        await store.rename(dest, old, previousMoved.dir ? DIRECTORY_MOVE : undefined);
      }
      try {
        await store.rename(tmp, dest, DIRECTORY_MOVE);
      } catch (err) {
        if (previousMoved) {
          // On rollback failure, retain .old.
          await store.rename(old, dest, previousMoved.dir ? DIRECTORY_MOVE : undefined).catch(() => {});
        }
        throw err;
      }
      if (previousMoved || rec.paths[stamp]) await store.remove(old);
      // An earlier snapshot of this hour under another path (renamed meanwhile)
      const previous = checkedSnapshotPath(stamp, rec.paths[stamp]);
      if (previous && !containsPath(backups, previous, dest) && await notebookId(store, previous) === id) {
        await store.remove(previous);
      }
      rec.sig = sig;
      rec.paths[stamp] = nbRel;
      if (!rec.stamps.includes(stamp)) rec.stamps.push(stamp);
      rec.stamps.sort();
      saved.push(nbRel);
    } catch {
      failed.push(nbRel);
    }
  }
  prune(ix, now);
  await deleteMarked(ix, store);
  await saveIndex(store, ix);
  return { saved, failed };
}

// Mark snapshots to delete (rec.drop) according to the keep rules.
function prune(ix, now) {
  const today = dayOf(now);
  const oldest = dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - KEEP_DAYS));
  for (const rec of Object.values(ix.notebooks)) {
    const keep = new Set();
    const lastOfDay = new Map();
    for (const s of rec.stamps) {
      const day = s.slice(0, 10);
      if (day === today) keep.add(s);
      else if (day >= oldest) lastOfDay.set(day, s); // stamps are sorted: the last one wins
    }
    for (const s of lastOfDay.values()) keep.add(s);
    if (rec.stamps.length) keep.add(rec.stamps[rec.stamps.length - 1]); // never lose the newest
    rec.drop = rec.stamps.filter((s) => !keep.has(s));
    rec.stamps = rec.stamps.filter((s) => keep.has(s));
  }
}

async function deleteMarked(ix, store) {
  for (const rec of Object.values(ix.notebooks)) {
    for (const s of rec.drop || []) {
      const dir = checkedSnapshotPath(s, rec.paths?.[s] ?? rec.rel);
      if (dir) {
        await store.remove(dir);
        // remove now-empty parent folders up to and including the stamp folder
        let d = paths.dirname(dir);
        while (paths.isInside(s, d)) {
          try { await store.removeEmptyDir(d); } catch { break; }
          if (d === s) break;
          d = paths.dirname(d);
        }
      }
      if (rec.paths) delete rec.paths[s];
    }
    delete rec.drop;
  }
}

/** Snapshots of one notebook (found by its id, so renames don't matter), newest first. */
async function listSnapshots({ library, backups, rel }) {
  const ix = await loadIndex(backups.fs);
  const id = await notebookId(library.fs, rel);
  const [, rec] = entryFor(ix, id, rel);
  if (!rec) return [];
  const out = [];
  for (const s of [...rec.stamps].reverse()) {
    const r = (rec.paths && rec.paths[s]) || rec.rel;
    let file;
    try { file = paths.join(s, r, NOTEBOOK_FILE); } catch { continue; }
    if (await exists(backups.fs, file)) out.push({ stamp: s, label: `${s.slice(0, 10)} ${s.slice(11, 13)}:00` });
  }
  return out;
}

function containsPath(platform, parent, child) {
  if (platform.features?.caseInsensitive) return paths.isInside(parent.toLowerCase(), child.toLowerCase());
  return paths.isInside(parent, child);
}

function checkedSnapshotPath(stamp, rel) {
  if (!STAMP_RE.test(stamp) || !isSafeRelative(rel, { allowEmptySegments: true })) return null;
  const dir = paths.join(stamp, rel);
  return dir !== stamp && paths.isInside(stamp, dir) ? dir : null;
}

/** Folder of one snapshot (for restoring it as a copy), relative to the backup folder. */
async function snapshotDir({ library, backups, rel, stamp }) {
  if (!STAMP_RE.test(stamp)) throw new Error('Bad backup name');
  if (!checkedSnapshotPath(stamp, rel)) throw new Error('Bad backup path');
  rel = paths.normalize(rel);
  const ix = await loadIndex(backups.fs);
  const id = await notebookId(library.fs, rel);
  const [, rec] = entryFor(ix, id, rel);
  const dir = checkedSnapshotPath(stamp, rec?.paths?.[stamp] ?? rel);
  if (!dir) throw new Error('Bad backup path');
  return dir;
}

// Copy a snapshot folder from the backups into the library.
async function copyTree(backups, from, library, to) {
  for (const e of await backups.fs.list(from, { directoryStats: false, strict: true })) {
    const a = paths.join(from, e.name), b = paths.join(to, e.name);
    if (e.dir) await copyTree(backups, a, library, b);
    else await copyFile(backups.fs, a, library, b, false);
  }
}

/**
 * Restore one snapshot as a copy next to the notebook – never overwrites
 * anything. `lib` is a src/core/library.js Library.
 * @returns {Promise<string>} rel of the restored notebook
 */
async function restoreSnapshot({ lib, backups, rel, stamp }) {
  const library = lib.platform;
  const dir = await snapshotDir({ library, backups, rel, stamp });
  const parentRel = paths.dirname(paths.normalize(rel));
  const nb = JSON.parse(await readUtf8(backups.fs, paths.join(dir, NOTEBOOK_FILE)));
  const title = `${nb.title || 'Notebook'} (backup ${stamp.slice(0, 10)} ${stamp.slice(11, 13)}-00)`;
  return lib.importNotebookCopy((target) => copyTree(backups, dir, library, target), parentRel, title);
}

/**
 * Find damaged JSON files (empty / cut off after a crash) and put back the
 * newest intact copy from the snapshots of the same notebook. A damaged page
 * without any intact copy is set aside as "<name>.damaged" and reported, so
 * the app can fetch it from Google Drive instead.
 * @returns {Promise<{ repaired: string[], unrepairable: string[] }>} library-relative paths
 */
async function repairLibrary({ library, backups }) {
  const fs = library.fs;
  const ix = await loadIndex(backups.fs);
  const repaired = [], unrepairable = [];
  for (const nbRel of await findNotebooks(fs)) {
    let files;
    try { files = await notebookFiles(fs, nbRel); } catch { continue; }
    let rec = null;
    for (const f of files) {
      if (!f.rel.endsWith('.json')) continue;
      const file = paths.join(nbRel, f.rel);
      let text;
      try { text = await readUtf8(fs, file); } catch { continue; }
      try { JSON.parse(text); continue; } catch { /* damaged JSON */ }
      if (rec === null) rec = entryFor(ix, await notebookId(fs, nbRel), nbRel)[1] || false;
      let fixed = false;
      for (const s of rec ? [...rec.stamps].reverse() : []) {
        const r = (rec.paths && rec.paths[s]) || rec.rel;
        try {
          const text = await readUtf8(backups.fs, paths.join(s, r, f.rel));
          JSON.parse(text);
          await fs.copy(file, file + '.damaged').catch(() => {});
          await fs.writeAtomic(file, text);
          fixed = true;
          break;
        } catch { /* try an older snapshot */ }
      }
      if (fixed) repaired.push(file);
      else {
        // A damaged page is set aside (the page opens empty, or comes back
        // from Drive); notebook.json stays so the notebook does not vanish.
        if (f.rel !== NOTEBOOK_FILE) await fs.rename(file, file + '.damaged').catch(() => {});
        unrepairable.push(file);
      }
    }
  }
  return { repaired, unrepairable };
}

module.exports = { snapshot, listSnapshots, snapshotDir, restoreSnapshot, repairLibrary, findNotebooks, notebookFiles, stampOf, dayOf, prune, STAMP_RE };
