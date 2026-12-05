'use strict';
// Desktop bridge for a library and state directory on the local filesystem.
// The remote's absolute-path transfers keep large PDFs out of memory.

const path = require('path');
const { syncLibrary: syncCore, validRemotePath, conflictName } = require('../core/sync');
const { normalize } = require('../shared/paths');
const { createNodePlatform, md5File, installDownload } = require('../platform/node');

async function syncLibrary({
  root, remote, statePath,
  caseInsensitive = process.platform === 'win32' || process.platform === 'darwin',
  trashLocal, hashFile = md5File, ...opts
}) {
  root = path.resolve(root);
  statePath = path.resolve(statePath);
  const stateDir = path.dirname(statePath);
  const platform = createNodePlatform(root);
  const state = createNodePlatform(stateDir);
  const absolute = (rel) => path.join(root, ...normalize(rel).split('/'));
  const stateRel = path.relative(root, statePath);
  const inLibrary = !path.isAbsolute(stateRel) && stateRel !== '..' && !stateRel.startsWith('..' + path.sep);
  const exclude = inLibrary ? stateRel.split(path.sep).join('/') : undefined;

  const downloadFile = remote.downloadToFile && (async (item, rel) => {
    await state.fs.mkdirp('');
    const tmp = `.sync-download.${process.pid}.${state.randomHex(8)}.tmp`;
    const tmpPath = path.join(stateDir, tmp);
    try {
      await remote.downloadToFile(item.id, tmpPath);
      const got = hashFile === md5File ? await state.fs.md5File(tmp) : await hashFile(tmpPath);
      if (item.md5 && got !== item.md5) throw new Error('download checksum mismatch');
      await installDownload(tmpPath, absolute(rel));
    } finally {
      await state.fs.removeFile(tmp);
    }
  });

  return syncCore({
    ...opts, platform, stateFs: state.fs, statePath: path.basename(statePath), exclude, remote,
    rootLabel: root, caseInsensitive,
    ...(trashLocal && { trashLocal: (rel) => trashLocal(absolute(rel)) }),
    ...(hashFile !== md5File && { hashFile: (rel) => hashFile(absolute(rel)) }),
    uploadFile: (rel) => remote.upload(rel, absolute(rel)),
    updateFile: (id, rel) => remote.update(id, rel, absolute(rel)),
    downloadFile: downloadFile || undefined,
  });
}

module.exports = { syncLibrary, validRemotePath, conflictName, md5File };
