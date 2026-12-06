'use strict';
// Desktop bridge for .studynotes backups (src/core/backup.js): absolute
// folders and archive paths, each folder behind a Node platform adapter.

const path = require('path');
const core = require('../core/backup');
const { createNodePlatform } = require('../platform/node');

/** Zip the whole library folder. Returns { files, bytes }. */
function exportLibrary(root, outFile, appVersion, onProgress) {
  return core.exportLibrary({ platform: createNodePlatform(root), target: outFile, appVersion, onProgress });
}

/** One notebook folder as a .studynotes file. */
function exportNotebookArchive(notebookDir, outFile, appVersion) {
  const dir = path.resolve(notebookDir);
  return core.exportNotebookArchive({ platform: createNodePlatform(dir), rel: '', target: outFile, appVersion, name: path.basename(dir) });
}

/** Unpack a backup into `destDir` (must not exist yet). */
function importLibrary(zipFile, destDir, onProgress) {
  const dir = path.resolve(destDir);
  return core.importLibrary({ platform: createNodePlatform(path.dirname(dir)), source: zipFile, dest: path.basename(dir), onProgress });
}

module.exports = { exportLibrary, exportNotebookArchive, importLibrary };
