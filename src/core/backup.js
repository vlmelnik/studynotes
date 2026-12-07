'use strict';
// Backup of all notes as one .studynotes file (a zip with a manifest).
// Import never overwrites anything: it unpacks into a new folder.
//
// Needs the platform's zip support (`platform.zip`, src/platform/types.js).
// Hosts without it (memory / web) report the `backups` capability as off.

const paths = require('../shared/paths');
const { BACKUP_VERSION } = require('../shared/format');
const { IMPORT_PREFIX, notTmpFile, isSafeRelative, requireDirectory } = require('./backup-paths');
const LIBRARY_PREFIX = 'library/';
const IMPORT_TOKEN_BYTES = 8;
const importTempDir = (name) => name.startsWith(IMPORT_PREFIX) &&
  /^[0-9a-f]+$/.test(name.slice(IMPORT_PREFIX.length)) && name.length === IMPORT_PREFIX.length + IMPORT_TOKEN_BYTES * 2;

function zipOf(platform) {
  if (!platform.zip) throw new Error('Backups are not available on this platform');
  return platform.zip;
}

async function* walk(fs, dir, base = '', skipImportDirs = false) {
  const filter = (name, isDir) => notTmpFile(name, isDir) && !(skipImportDirs && isDir && importTempDir(name));
  for (const e of await fs.list(dir, { directoryStats: false, strict: true, filter })) {
    const rel = base ? base + '/' + e.name : e.name;
    if (e.dir) yield* walk(fs, paths.join(dir, e.name), rel);
    else yield rel;
  }
}

/** Zip the whole library (the platform's root). Returns { files, bytes }. */
function exportLibrary({ platform, target, appVersion, onProgress }) {
  return zipFolder(platform, '', LIBRARY_PREFIX, target, appVersion, onProgress);
}

/**
 * One notebook as a .studynotes file (same format as a full backup, so
 * "Import notes…" restores it as a new notebook). `name` is the notebook
 * folder's name in the archive (default: the last segment of `rel`).
 */
function exportNotebookArchive({ platform, rel, name, target, appVersion }) {
  const dir = paths.normalize(rel);
  return zipFolder(platform, dir, LIBRARY_PREFIX + (name || paths.basename(dir)) + '/', target, appVersion);
}

async function zipFolder(platform, dir, prefix, target, appVersion, onProgress) {
  const zipAdapter = zipOf(platform);
  await requireDirectory(platform.fs, dir);
  const zip = zipAdapter.create(target);
  try {
    let files = 0;
    for await (const rel of walk(platform.fs, dir, '', prefix === LIBRARY_PREFIX)) {
      // PDFs and images are already compressed – store them as they are (much faster).
      const compress = !/\.(pdf|png|jpe?g|gif|webp)$/i.test(rel);
      await zip.addFile(paths.join(dir, rel), prefix + rel, { compress });
      files++;
      if (onProgress && files % 50 === 0) onProgress(files);
    }
    const manifest = { format: 'studynotes-backup', version: BACKUP_VERSION, appVersion, created: new Date(platform.now()).toISOString(), files };
    zip.addBytes(new TextEncoder().encode(JSON.stringify(manifest, null, 2)), 'manifest.json');
    const { bytes } = await zip.finish();
    return { files, bytes };
  } catch (err) {
    await zip.abort().catch((cleanupErr) => {
      // the writer may already have joined this cleanup failure to err
      if (cleanupErr === err || err?.cleanupError === cleanupErr) throw err;
      throw new Error(`${err.message}; ${cleanupErr.message}`, { cause: err });
    });
    throw err;
  }
}

async function readManifest(zip) {
  const m = zip.entries.find((e) => e.name === 'manifest.json');
  if (!m) throw new Error('This is not a StudyNotes backup (manifest missing)');
  const manifest = JSON.parse(new TextDecoder('utf-8', { ignoreBOM: true }).decode(await zip.read(m)));
  if (manifest.format !== 'studynotes-backup') throw new Error('This is not a StudyNotes backup');
  return manifest;
}

function extractionPlan(entries) {
  const seen = new Map();
  const files = [];
  for (const entry of entries) {
    const dir = entry.name.endsWith('/');
    const rel = dir ? entry.name.slice(0, -1) : entry.name;
    if (!isSafeRelative(rel)) throw new Error('Unsafe path in backup: ' + entry.name);
    // Validate directory prefixes too, so the archive works on case-insensitive hosts.
    let current = rel;
    let leaf = true;
    while (current) {
      const key = current.toLowerCase();
      const prior = seen.get(key);
      const file = leaf && !dir;
      if (prior && (prior.path !== current || file || prior.file || (leaf && prior.explicit))) {
        throw new Error('Duplicate or colliding path in backup: ' + entry.name);
      }
      if (!prior || leaf) seen.set(key, { path: current, file, explicit: leaf });
      current = paths.dirname(current);
      leaf = false;
    }
    if (!dir && rel.startsWith(LIBRARY_PREFIX)) files.push({ entry, rel: rel.slice(LIBRARY_PREFIX.length) });
  }
  return files;
}

/**
 * Unpack a backup into the folder `dest` (must not exist yet; its parent
 * must). Entries that would escape the destination ("zip slip") are rejected.
 */
async function importLibrary({ platform, source, dest, onProgress }) {
  const zip = await zipOf(platform).open(source);
  try {
    const manifest = await readManifest(zip);
    const root = paths.normalize(dest);
    if (!root) throw new Error('Cannot import over the library root');
    const plan = extractionPlan(zip.entries);
    if (await platform.fs.stat(root)) throw Object.assign(new Error('Backup destination already exists'), { code: 'EEXIST' });
    const stage = paths.join(paths.dirname(root), IMPORT_PREFIX + platform.randomHex(IMPORT_TOKEN_BYTES));
    await platform.fs.mkdir(stage);
    let n = 0;
    try {
      for (const { entry, rel } of plan) {
        await zip.extract(entry, paths.join(stage, rel));
        n++;
        if (onProgress && n % 50 === 0) onProgress(n);
      }
      await platform.fs.rename(stage, root);
    } catch (err) {
      await platform.fs.remove(stage, { retry: true }).catch((cleanupErr) => {
        throw new Error(`${err.message}; could not remove temporary import folder '${stage}': ${cleanupErr.message}`, { cause: err });
      });
      throw err;
    }
    return { files: n, manifest };
  } finally {
    zip.close();
  }
}

module.exports = { exportLibrary, exportNotebookArchive, importLibrary };
