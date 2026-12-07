'use strict';

const IMPORT_PREFIX = '.studynotes-import-';
const notTmpFile = (name, dir) => dir || !name.endsWith('.tmp');

function isSafeRelative(rel, { allowEmptySegments = false } = {}) {
  return typeof rel === 'string' && rel !== '' && !rel.startsWith('/') &&
    !rel.includes('\\') && !rel.includes('\u0000') &&
    rel.split('/').every((part) => (part || allowEmptySegments) &&
      part !== '.' && part !== '..' && !/^[A-Za-z]:/.test(part));
}

async function requireDirectory(fs, dir) {
  const stat = await fs.stat(dir);
  if (stat?.dir) return;
  const code = stat ? 'ENOTDIR' : 'ENOENT';
  throw Object.assign(new Error(`${code}: expected a directory at '${dir}'`), { code });
}

module.exports = { IMPORT_PREFIX, notTmpFile, isSafeRelative, requireDirectory };
