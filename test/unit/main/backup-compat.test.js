'use strict';
// The backup formats on disk must not change: fixtures/backup-compat was
// written by the backup code of 1.8.0 (before it moved behind the platform
// adapter) from the library in fixtures/backup-compat/StudyNotes, with every
// library file's mtime set to MTIME and the snapshot taken at 2026-10-20 10:05:
//   StudyNotes Backups/   local snapshot folder and index.json
//   library.studynotes    "Back up all notes" archive
//   notebook.studynotes   one-notebook archive of Semester 1/Physics
// These tests check that the current code reads all of it and writes the same.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yauzl = require('yauzl');
const { exportLibrary, exportNotebookArchive, importLibrary } = require('../../../src/main/backup');
const localBackup = require('../../../src/main/localbackup');

const FIXTURE = path.join(__dirname, 'fixtures', 'backup-compat');
const LIBRARY = path.join(FIXTURE, 'StudyNotes');
const BACKUPS = path.join(FIXTURE, 'StudyNotes Backups');
const MTIME = Date.UTC(2026, 9, 20, 8, 0, 0) / 1000;
const STAMP = '2026-10-20 10-00';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sn-compat-'));

// Every file below dir: { 'a/b.json': Buffer }.
function tree(dir) {
  const out = {};
  const walk = (abs, rel) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(path.join(abs, e.name), r);
      else out[r] = fs.readFileSync(path.join(abs, e.name));
    }
  };
  walk(dir, '');
  return out;
}

// A copy of the fixture library with the mtimes it had when the fixture was made.
function copyLibrary(dest) {
  fs.cpSync(LIBRARY, dest, { recursive: true });
  for (const rel of Object.keys(tree(dest))) fs.utimesSync(path.join(dest, ...rel.split('/')), MTIME, MTIME);
  return dest;
}

// Entries of a zip: [{ name, method, data }] sorted by name, plus the manifest.
async function zipEntries(file) {
  const zip = await yauzl.openPromise(file, { lazyEntries: true });
  const list = [];
  await new Promise((resolve, reject) => {
    zip.on('entry', (e) => {
      zip.openReadStream(e, (err, rs) => {
        if (err) return reject(err);
        const chunks = [];
        rs.on('data', (c) => chunks.push(c));
        rs.on('error', reject);
        rs.on('end', () => { list.push({ name: e.fileName, method: e.compressionMethod, data: Buffer.concat(chunks) }); zip.readEntry(); });
      });
    });
    zip.on('end', resolve);
    zip.on('error', reject);
    zip.readEntry();
  });
  const manifest = JSON.parse(list.find((e) => e.name === 'manifest.json').data.toString('utf8'));
  const files = list.filter((e) => e.name !== 'manifest.json').sort((a, b) => (a.name < b.name ? -1 : 1));
  return { files, manifest };
}

const sameManifest = (a, b) => {
  assert.deepStrictEqual(Object.keys(a), Object.keys(b));
  for (const k of ['format', 'version', 'files']) assert.strictEqual(a[k], b[k], k);
};

test('compat: a full backup made by the earlier code restores every file unchanged', async () => {
  const dest = path.join(tmp(), 'restored');
  const r = await importLibrary(path.join(FIXTURE, 'library.studynotes'), dest);
  assert.strictEqual(r.manifest.format, 'studynotes-backup');
  assert.strictEqual(r.files, 7);
  assert.deepStrictEqual(tree(dest), tree(LIBRARY));
});

test('compat: a one-notebook archive made by the earlier code restores as that notebook', async () => {
  const dest = path.join(tmp(), 'restored');
  const r = await importLibrary(path.join(FIXTURE, 'notebook.studynotes'), dest);
  assert.strictEqual(r.files, 6);
  assert.deepStrictEqual(tree(path.join(dest, 'Physics')), tree(path.join(LIBRARY, 'Semester 1', 'Physics')));
});

test('compat: archives are written with the same entries, compression and manifest as before', async () => {
  const dir = tmp();
  const root = copyLibrary(path.join(dir, 'StudyNotes'));
  const full = path.join(dir, 'full.studynotes');
  assert.strictEqual((await exportLibrary(root, full, '1.8.0')).files, 7);
  const [got, want] = [await zipEntries(full), await zipEntries(path.join(FIXTURE, 'library.studynotes'))];
  assert.deepStrictEqual(got.files, want.files);
  sameManifest(got.manifest, want.manifest);
  assert.strictEqual(got.manifest.appVersion, '1.8.0');

  const one = path.join(dir, 'one.studynotes');
  await exportNotebookArchive(path.join(root, 'Semester 1', 'Physics'), one, '1.8.0');
  const [got1, want1] = [await zipEntries(one), await zipEntries(path.join(FIXTURE, 'notebook.studynotes'))];
  assert.deepStrictEqual(got1.files, want1.files);
  sameManifest(got1.manifest, want1.manifest);
  assert.ok(!fs.existsSync(full + '.part') && !fs.existsSync(one + '.part'));
});

test('compat: a local snapshot writes the same folders, files and index as before', async () => {
  const root = copyLibrary(path.join(tmp(), 'StudyNotes'));
  const backupDir = localBackup.backupRootFor(root);
  const r = await localBackup.snapshot({ root, backupDir, now: new Date(2026, 9, 20, 10, 5) });
  assert.deepStrictEqual(r.saved.sort(), ['Biology', 'Semester 1/Physics']);
  assert.deepStrictEqual(tree(backupDir), tree(BACKUPS));
});

test('compat: snapshots made by the earlier code are listed, kept, restored and used for repair', async () => {
  const dir = tmp();
  const root = copyLibrary(path.join(dir, 'StudyNotes'));
  const backupDir = localBackup.backupRootFor(root);
  fs.cpSync(BACKUPS, backupDir, { recursive: true });

  // Same signature as recorded by the earlier code: nothing to save.
  let r = await localBackup.snapshot({ root, backupDir, now: new Date(2026, 9, 20, 11, 5) });
  assert.deepStrictEqual(r, { saved: [], failed: [] });

  for (const rel of ['Semester 1/Physics', 'Biology']) {
    const list = await localBackup.listSnapshots({ backupDir, root, rel });
    assert.deepStrictEqual(list, [{ stamp: STAMP, label: '2026-10-20 10:00' }]);
    const snap = await localBackup.snapshotDir({ backupDir, root, rel, stamp: STAMP });
    assert.strictEqual(snap, path.join(backupDir, STAMP, ...rel.split('/')));
    const want = tree(path.join(root, ...rel.split('/')));
    delete want['.view.json']; // dot files are not part of snapshots
    assert.deepStrictEqual(tree(snap), want);
  }

  // A page cut off by a crash comes back from the old snapshot.
  const page = path.join(root, 'Semester 1', 'Physics', 'pages', 'aaaaaa.json');
  fs.writeFileSync(page, '{"strokes":[');
  const fixed = await localBackup.repairLibrary({ root, backupDir });
  assert.deepStrictEqual(fixed, { repaired: ['Semester 1/Physics/pages/aaaaaa.json'], unrepairable: [] });
  assert.deepStrictEqual(fs.readFileSync(page), fs.readFileSync(path.join(LIBRARY, 'Semester 1', 'Physics', 'pages', 'aaaaaa.json')));

  // Eight days later, after a change: the old snapshot stays as the newest
  // of Biology and is pruned for Physics (now older than seven days).
  fs.writeFileSync(page, '{"strokes":[],"texts":[],"items":[]}');
  r = await localBackup.snapshot({ root, backupDir, now: new Date(2026, 9, 28, 9, 0) });
  assert.deepStrictEqual(r.saved, ['Semester 1/Physics']);
  const ix = JSON.parse(fs.readFileSync(path.join(backupDir, 'index.json'), 'utf8'));
  assert.deepStrictEqual(ix.notebooks.nbphys01.stamps, ['2026-10-28 09-00']);
  assert.deepStrictEqual(ix.notebooks['path:Biology'].stamps, [STAMP]);
  assert.ok(!fs.existsSync(path.join(backupDir, STAMP, 'Semester 1')));
  assert.ok(fs.existsSync(path.join(backupDir, STAMP, 'Biology', 'notebook.json')));
});
