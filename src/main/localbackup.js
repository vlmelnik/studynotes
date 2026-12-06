'use strict';
// Desktop bridge for local backups (src/core/localbackup.js): absolute
// library and backup folders on disk, each behind a Node platform adapter.

const path = require('path');
const core = require('../core/localbackup');
const { createNodePlatform } = require('../platform/node');

const platforms = (root, backupDir) => ({ library: createNodePlatform(root), backups: createNodePlatform(backupDir) });
const absolute = (dir, rel) => path.join(dir, ...rel.split('/'));

function backupRootFor(libraryRoot, fallback) {
  const root = path.resolve(libraryRoot);
  const parent = path.dirname(root);
  if (parent === root) return fallback; // library is a whole drive
  return path.join(parent, path.basename(root) + ' Backups');
}

/** All notebook folders in the library: [{ rel, abs }]. */
async function findNotebooks(root) {
  return (await core.findNotebooks(createNodePlatform(root).fs)).map((rel) => ({ rel, abs: absolute(root, rel) }));
}

/** Files of one notebook: [{ rel (inside the notebook), abs, size, mtimeMs }]. */
async function notebookFiles(abs) {
  return (await core.notebookFiles(createNodePlatform(abs).fs, '')).map((f) => ({ ...f, abs: absolute(abs, f.rel) }));
}

/** @returns {Promise<{ saved: string[], failed: string[] }>} notebook rels */
function snapshot({ root, backupDir, now = new Date(), skip }) {
  return core.snapshot({ ...platforms(root, backupDir), now, skip });
}

function listSnapshots({ backupDir, root, rel }) {
  return core.listSnapshots({ ...platforms(root, backupDir), rel });
}

/** Absolute folder of one snapshot (for restoring it as a copy). */
async function snapshotDir({ backupDir, root, rel, stamp }) {
  const dir = path.resolve(backupDir, ...(await core.snapshotDir({ ...platforms(root, backupDir), rel, stamp })).split('/'));
  if (!dir.startsWith(path.resolve(backupDir) + path.sep)) throw new Error('Bad backup path');
  return dir;
}

function restoreSnapshot({ lib, backupDir, rel, stamp }) {
  return core.restoreSnapshot({ lib, backups: createNodePlatform(backupDir), rel, stamp });
}

function repairLibrary({ root, backupDir }) {
  return core.repairLibrary(platforms(root, backupDir));
}

module.exports = {
  backupRootFor, snapshot, listSnapshots, snapshotDir, restoreSnapshot, repairLibrary, findNotebooks, notebookFiles,
  stampOf: core.stampOf, dayOf: core.dayOf, prune: core.prune,
};
