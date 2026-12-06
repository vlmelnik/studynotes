'use strict';
// Backup of all notes as one .studynotes file (a zip with a manifest).
// Import never overwrites anything: it unpacks into a new folder.
//
// Needs the platform's zip support (`platform.zip`, src/platform/types.js).
// Hosts without it (memory / web) report the `backups` capability as off.

const paths = require('../shared/paths');
const { BACKUP_VERSION } = require('../shared/format');

function zipOf(platform) {
  if (!platform.zip) throw new Error('Backups are not available on this platform');
  return platform.zip;
}

async function* walk(fs, dir, base = '') {
  for (const e of await fs.list(dir, { directoryStats: false, strict: true })) {
    const rel = base ? base + '/' + e.name : e.name;
    if (e.name.endsWith('.tmp')) continue;
    if (e.dir) yield* walk(fs, paths.join(dir, e.name), rel);
    else yield rel;
  }
}

/** Zip the whole library (the platform's root). Returns { files, bytes }. */
function exportLibrary({ platform, target, appVersion, onProgress }) {
  return zipFolder(platform, '', 'library/', target, appVersion, onProgress);
}

/**
 * One notebook as a .studynotes file (same format as a full backup, so
 * "Import notes…" restores it as a new notebook). `name` is the notebook
 * folder's name in the archive (default: the last segment of `rel`).
 */
function exportNotebookArchive({ platform, rel, name, target, appVersion }) {
  const dir = paths.normalize(rel);
  return zipFolder(platform, dir, 'library/' + (name || paths.basename(dir)) + '/', target, appVersion);
}

async function zipFolder(platform, dir, prefix, target, appVersion, onProgress) {
  const zip = zipOf(platform).create(target);
  let files = 0;
  for await (const rel of walk(platform.fs, dir)) {
    // PDFs and images are already compressed – store them as they are (much faster).
    const compress = !/\.(pdf|png|jpe?g|gif|webp)$/i.test(rel);
    zip.addFile(paths.join(dir, rel), prefix + rel, { compress });
    files++;
    if (onProgress && files % 50 === 0) onProgress(files);
  }
  const manifest = { format: 'studynotes-backup', version: BACKUP_VERSION, appVersion, created: new Date(platform.now()).toISOString(), files };
  zip.addBytes(new TextEncoder().encode(JSON.stringify(manifest, null, 2)), 'manifest.json');
  const { bytes } = await zip.finish();
  return { files, bytes };
}

async function readManifest(zip) {
  const m = zip.entries.find((e) => e.name === 'manifest.json');
  if (!m) throw new Error('This is not a StudyNotes backup (manifest missing)');
  const manifest = JSON.parse(new TextDecoder('utf-8', { ignoreBOM: true }).decode(await zip.read(m)));
  if (manifest.format !== 'studynotes-backup') throw new Error('This is not a StudyNotes backup');
  return manifest;
}

/**
 * Unpack a backup into the folder `dest` (must not exist yet; its parent
 * must). Entries that would escape the destination ("zip slip") are rejected.
 */
async function importLibrary({ platform, source, dest, onProgress }) {
  const zip = await zipOf(platform).open(source);
  try {
    const manifest = await readManifest(zip);
    await platform.fs.mkdir(dest);
    const root = paths.normalize(dest);
    let n = 0;
    for (const e of zip.entries) {
      if (!e.name.startsWith('library/') || e.name.endsWith('/')) continue;
      let target = null;
      try { target = paths.join(root, e.name.slice('library/'.length)); } catch { /* escapes the library */ }
      if (target === null || target === root || !paths.isInside(root, target)) throw new Error('Unsafe path in backup: ' + e.name);
      await zip.extract(e, target);
      n++;
      if (onProgress && n % 50 === 0) onProgress(n);
    }
    return { files: n, manifest };
  } finally {
    zip.close();
  }
}

module.exports = { exportLibrary, exportNotebookArchive, importLibrary };
