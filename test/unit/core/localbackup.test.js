'use strict';
// Core backup logic on the platform adapters: the same suite runs on memory
// (two in-memory stores, a settable clock) and on Node (two temp folders).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const paths = require('../../../src/shared/paths');
const core = require('../../../src/core/localbackup');
const backup = require('../../../src/core/backup');
const { Library } = require('../../../src/core/library');
const { createMemoryPlatform } = require('../../../src/platform/memory');
const { createNodePlatform } = require('../../../src/platform/node');

const at = (day, hour) => new Date(2026, 9, day, hour, 5);

async function memory() {
  let time = at(1, 8).getTime();
  const clock = () => time;
  return {
    library: createMemoryPlatform({ now: clock }),
    backups: createMemoryPlatform({ now: clock }),
    tick: () => { time += 1000; },
    cleanup: async () => {},
  };
}

async function node() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-core-backup-'));
  return {
    library: createNodePlatform(path.join(dir, 'StudyNotes')),
    backups: createNodePlatform(path.join(dir, 'StudyNotes Backups')),
    tick: () => {},
    cleanup: () => fs.promises.rm(dir, { recursive: true, force: true }),
  };
}

async function files(P, dir = '') {
  const out = {};
  const walk = async (d) => {
    for (const e of await P.fs.list(d)) {
      const p = d ? d + '/' + e.name : e.name;
      if (e.dir) await walk(p); else out[p.slice(dir ? dir.length + 1 : 0)] = await P.fs.readText(p);
    }
  };
  await walk(dir);
  return out;
}

async function seed({ library }) {
  const w = (p, s) => library.fs.writeAtomic(p, s);
  await w('Sem 1/Physics/notebook.json', '{"id":"nbP","title":"Physics","pages":[{"id":"aaaaaa"}]}');
  await w('Sem 1/Physics/pages/aaaaaa.json', '{"strokes":[1]}');
  await w('Sem 1/Physics/source.pdf', '%PDF-1.4 big');
  await w('Sem 1/Physics/.view.json', '{}');
  await w('Sem 1/Physics/pages/x.json.1.tmp', 'partial');
  await w('Biology/notebook.json', '{"id":"nbB","title":"Biology","pages":[]}');
}

for (const [name, make] of [['memory', memory], ['node', node]]) {
  const t = (title, fn) => test(`${name} backups: ${title}`, async () => {
    const env = await make();
    try { await seed(env); await fn(env); } finally { await env.cleanup(); }
  });

  t('a snapshot saves changed notebooks only, in the usual layout', async (env) => {
    const { library, backups } = env;
    let r = await core.snapshot({ library, backups, now: at(20, 10) });
    assert.deepStrictEqual(r, { saved: ['Biology', 'Sem 1/Physics'], failed: [] });
    assert.deepStrictEqual(await files(backups, '2026-10-20 10-00/Sem 1/Physics'), {
      'notebook.json': '{"id":"nbP","title":"Physics","pages":[{"id":"aaaaaa"}]}',
      'pages/aaaaaa.json': '{"strokes":[1]}',
      'source.pdf': '%PDF-1.4 big',
    });
    const ix = JSON.parse(await backups.fs.readText('index.json'));
    assert.strictEqual(ix.version, 2);
    assert.deepStrictEqual(ix.notebooks.nbP.paths, { '2026-10-20 10-00': 'Sem 1/Physics' });

    r = await core.snapshot({ library, backups, now: at(20, 11) });
    assert.deepStrictEqual(r.saved, []);
    env.tick();
    await library.fs.writeAtomic('Biology/notebook.json', '{"id":"nbB","title":"Biology 2","pages":[]}');
    r = await core.snapshot({ library, backups, now: at(20, 12) });
    assert.deepStrictEqual(r.saved, ['Biology']);
    assert.strictEqual(await backups.fs.stat('2026-10-20 12-00/Sem 1'), null);
    assert.deepStrictEqual((await core.listSnapshots({ library, backups, rel: 'Biology' })).map((s) => s.stamp), ['2026-10-20 12-00', '2026-10-20 10-00']);
  });

  t('old snapshots are pruned: today hourly, last of each day for 7 days, always the newest', async (env) => {
    const { library, backups } = env;
    const times = [at(1, 9), at(15, 8), at(15, 17), at(19, 10), at(20, 9), at(20, 10)];
    for (const [i, now] of times.entries()) {
      env.tick();
      await library.fs.writeAtomic('Sem 1/Physics/pages/aaaaaa.json', `{"strokes":[${'1,'.repeat(i)}1]}`);
      await core.snapshot({ library, backups, now });
    }
    const ix = JSON.parse(await backups.fs.readText('index.json'));
    assert.deepStrictEqual(ix.notebooks.nbP.stamps, ['2026-10-15 17-00', '2026-10-19 10-00', '2026-10-20 09-00', '2026-10-20 10-00']);
    assert.deepStrictEqual(ix.notebooks.nbB.stamps, ['2026-10-01 09-00'], 'unchanged since: the newest stays');
    assert.deepStrictEqual(Object.keys(ix.notebooks.nbP.paths).sort(), ix.notebooks.nbP.stamps);
    // Dropped snapshots are gone, with folders left empty by them.
    assert.strictEqual(await backups.fs.stat('2026-10-15 08-00'), null);
    assert.strictEqual(await backups.fs.stat('2026-10-01 09-00/Sem 1'), null);
    assert.ok(await backups.fs.stat('2026-10-01 09-00/Biology/notebook.json'));
    assert.strictEqual(await backups.fs.readText('2026-10-15 17-00/Sem 1/Physics/pages/aaaaaa.json'), '{"strokes":[1,1,1]}');
  });

  t('a snapshot is restored as a copy next to the notebook', async (env) => {
    const { library, backups } = env;
    await core.snapshot({ library, backups, now: at(20, 10) });
    env.tick();
    await library.fs.writeAtomic('Sem 1/Physics/pages/aaaaaa.json', '{"strokes":[1,2,3]}');
    const lib = new Library(library);
    const stamp = (await core.listSnapshots({ library, backups, rel: 'Sem 1/Physics' }))[0].stamp;
    assert.strictEqual(await core.snapshotDir({ library, backups, rel: 'Sem 1/Physics', stamp }), '2026-10-20 10-00/Sem 1/Physics');
    const rel = await core.restoreSnapshot({ lib, backups, rel: 'Sem 1/Physics', stamp });
    assert.strictEqual(rel, 'Sem 1/Physics (backup 2026-10-20 10-00)');
    assert.strictEqual(await library.fs.readText(rel + '/pages/aaaaaa.json'), '{"strokes":[1]}');
    assert.strictEqual(await library.fs.readText(rel + '/source.pdf'), '%PDF-1.4 big');
    const nb = JSON.parse(await library.fs.readText(rel + '/notebook.json'));
    assert.notStrictEqual(nb.id, 'nbP');
    assert.strictEqual(await library.fs.readText('Sem 1/Physics/pages/aaaaaa.json'), '{"strokes":[1,2,3]}', 'the original stays');
    await assert.rejects(core.snapshotDir({ library, backups, rel: 'Sem 1/Physics', stamp: '../x' }), /Bad backup name/);
    await assert.rejects(core.snapshotDir({ library, backups, rel: '../../x', stamp }), /Bad backup path/);
  });

  t('crash repair puts back the newest intact copy, sets unrepairable pages aside', async (env) => {
    const { library, backups } = env;
    await core.snapshot({ library, backups, now: at(20, 10) });
    await library.fs.writeAtomic('Sem 1/Physics/pages/aaaaaa.json', '');
    await library.fs.writeAtomic('Sem 1/Physics/pages/bbbbbb.json', '{"strokes":[');
    const r = await core.repairLibrary({ library, backups });
    assert.deepStrictEqual(r, { repaired: ['Sem 1/Physics/pages/aaaaaa.json'], unrepairable: ['Sem 1/Physics/pages/bbbbbb.json'] });
    assert.strictEqual(await library.fs.readText('Sem 1/Physics/pages/aaaaaa.json'), '{"strokes":[1]}');
    assert.strictEqual(await library.fs.readText('Sem 1/Physics/pages/aaaaaa.json.damaged'), '');
    assert.strictEqual(await library.fs.stat('Sem 1/Physics/pages/bbbbbb.json'), null);
    assert.ok(await library.fs.stat('Sem 1/Physics/pages/bbbbbb.json.damaged'));
  });
}

test('memory backups: no hard links, so the snapshot is an independent copy', async () => {
  const env = await memory();
  await seed(env);
  assert.strictEqual(env.backups.features.hardLinks, false);
  await core.snapshot({ ...env, now: at(20, 10) });
  await env.library.fs.writeAtomic('Sem 1/Physics/source.pdf', 'changed');
  assert.strictEqual(await env.backups.fs.readText('2026-10-20 10-00/Sem 1/Physics/source.pdf'), '%PDF-1.4 big');
});

test('memory: .studynotes archives need zip support, which the memory adapter lacks', async () => {
  const platform = createMemoryPlatform();
  assert.strictEqual(platform.zip, undefined);
  await assert.rejects(backup.exportLibrary({ platform, target: 'x.studynotes', appVersion: 't' }), /not available on this platform/);
  await assert.rejects(backup.importLibrary({ platform, source: 'x.studynotes', dest: 'Imported' }), /not available on this platform/);
});

test('node: a .studynotes archive round trip through the core', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-core-zip-'));
  try {
    const platform = createNodePlatform(path.join(dir, 'StudyNotes'));
    await seed({ library: platform });
    const target = path.join(dir, 'all.studynotes');
    const r = await backup.exportLibrary({ platform, target, appVersion: 't' });
    assert.strictEqual(r.files, 5, 'the .tmp file is left out');
    const into = createNodePlatform(path.join(dir, 'restore'));
    await into.fs.mkdirp('');
    const imp = await backup.importLibrary({ platform: into, source: target, dest: 'Imported' });
    assert.strictEqual(imp.files, 5);
    assert.deepStrictEqual(await files(into, 'Imported'), Object.fromEntries(Object.entries(await files(platform)).filter(([k]) => !k.endsWith('.tmp'))));
    await assert.rejects(backup.importLibrary({ platform: into, source: target, dest: 'Imported' }), { code: 'EEXIST' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('desktop restore uses the validated snapshot and normalizes its parent', async (t) => {
  const { Library: DesktopLibrary } = require('../../../src/main/library');
  const { snapshot, restoreSnapshot } = require('../../../src/main/localbackup');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-desktop-restore-'));
  t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'Library'), backupDir = path.join(dir, 'Backups');
  const lib = new DesktopLibrary(root);
  await seed({ library: lib.platform });
  const now = at(20, 10), stamp = core.stampOf(now);
  await snapshot({ root, backupDir, now });
  const restored = await restoreSnapshot({ lib, backupDir, stamp, rel: 'Sem 1/Physics/' });
  assert.strictEqual(restored, 'Sem 1/Physics (backup 2026-10-20 10-00)');
  assert.strictEqual(await lib.platform.fs.readText(restored + '/pages/aaaaaa.json'), '{"strokes":[1]}');
  await assert.rejects(restoreSnapshot({ lib, backupDir, stamp, rel: 'Sem 1/../Physics' }), /Bad backup path/);
});

// Case-insensitive wrapper around a memory platform to simulate NTFS/APFS.
function makeCaseInsensitive(base) {
  const resolveSegmentwise = (p) => {
    const n = paths.normalize(p);
    if (!n) return '';
    const segs = n.split('/');
    let cur = '';
    for (const seg of segs) {
      const candidate = cur ? cur + '/' + seg : seg;
      const low = candidate.toLowerCase();
      let match = null;
      for (const k of base._dirs.keys()) if (k.toLowerCase() === low) { match = k; break; }
      if (!match) for (const k of base._files.keys()) if (k.toLowerCase() === low) { match = k; break; }
      cur = match || candidate;
    }
    return cur;
  };
  const fsWrap = {
    ...base.fs,
    readFile: (p) => base.fs.readFile(resolveSegmentwise(p)),
    readText: (p) => base.fs.readText(resolveSegmentwise(p)),
    list: (p, opts) => base.fs.list(resolveSegmentwise(p), opts),
    stat: (p) => base.fs.stat(resolveSegmentwise(p)),
    remove: (p) => base.fs.remove(resolveSegmentwise(p)),
    removeFile: (p) => base.fs.removeFile(resolveSegmentwise(p)),
    removeEmptyDir: (p) => base.fs.removeEmptyDir(resolveSegmentwise(p)),
    rename: (from, to) => base.fs.rename(resolveSegmentwise(from), resolveSegmentwise(to)),
    writeAtomic: (p, data) => base.fs.writeAtomic(resolveSegmentwise(p), data),
  };
  return { ...base, fs: fsWrap, features: { ...base.features, caseInsensitive: true } };
}

test('localbackup: same-hour case-only rename keeps the new snapshot on case-insensitive filesystems', async () => {
  const env = await memory();
  const backups = makeCaseInsensitive(env.backups);
  const { library } = env;
  await library.fs.writeAtomic('physik/notebook.json', '{"id":"nbP","title":"physik","pages":[{"id":"aaaaaa"}]}');
  await library.fs.writeAtomic('physik/pages/aaaaaa.json', '{"strokes":[1]}');

  let r = await core.snapshot({ library, backups, now: at(20, 10) });
  assert.deepStrictEqual(r, { saved: ['physik'], failed: [] });

  // Rename physik -> Physik and edit in the SAME hour.
  await library.fs.rename('physik', 'Physik');
  env.tick();
  await library.fs.writeAtomic('Physik/pages/aaaaaa.json', '{"strokes":[1,2]}');

  r = await core.snapshot({ library, backups, now: new Date(2026, 9, 20, 10, 30) });
  assert.deepStrictEqual(r, { saved: ['Physik'], failed: [] });
  assert.strictEqual(await backups.fs.readText('2026-10-20 10-00/Physik/pages/aaaaaa.json'), '{"strokes":[1,2]}');
  const ix = JSON.parse(await backups.fs.readText('index.json'));
  assert.strictEqual(ix.notebooks.nbP.paths['2026-10-20 10-00'], 'Physik');
});

test('node backups: same-hour case-only rename keeps the new snapshot on real disk', async () => {
  const env = await node();
  try {
    const { library, backups } = env;
    await library.fs.writeAtomic('physik/notebook.json', '{"id":"nbP","title":"physik","pages":[{"id":"aaaaaa"}]}');
    await library.fs.writeAtomic('physik/pages/aaaaaa.json', '{"strokes":[1]}');
    let r = await core.snapshot({ library, backups, now: at(20, 10) });
    assert.deepStrictEqual(r, { saved: ['physik'], failed: [] });

    // Two-step rename so it works on both case-insensitive (Windows/macOS) and case-sensitive (Linux) filesystems.
    await library.fs.rename('physik', 'physik-tmp');
    await library.fs.rename('physik-tmp', 'Physik');
    await library.fs.writeAtomic('Physik/pages/aaaaaa.json', '{"strokes":[1,2,3]}');

    r = await core.snapshot({ library, backups, now: new Date(2026, 9, 20, 10, 30) });
    assert.deepStrictEqual(r, { saved: ['Physik'], failed: [] });
    assert.strictEqual(await backups.fs.readText('2026-10-20 10-00/Physik/pages/aaaaaa.json'), '{"strokes":[1,2,3]}');
    const entries = await backups.fs.list('2026-10-20 10-00');
    assert.deepStrictEqual(entries.map((e) => e.name), ['Physik']);
  } finally { await env.cleanup(); }
});

test('repairLibrary: transient read errors skip files instead of overwriting or marking .damaged', async () => {
  const env = await memory();
  const { library, backups } = env;
  await seed(env);
  await core.snapshot({ library, backups, now: at(20, 10) });

  // Newer intact edit to a backed-up page + a brand-new intact page with no backup.
  env.tick();
  await library.fs.writeAtomic('Sem 1/Physics/pages/aaaaaa.json', '{"strokes":[1,2,3]}');
  await library.fs.writeAtomic('Sem 1/Physics/pages/cccccc.json', '{"strokes":[9]}');

  const origReadFile = library.fs.readFile;
  const flakyLibrary = {
    ...library,
    fs: {
      ...library.fs,
      async readFile(p) {
        if (p.endsWith('aaaaaa.json')) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
        if (p.endsWith('cccccc.json')) throw Object.assign(new Error('denied'), { code: 'EACCES' });
        return origReadFile(p);
      },
    },
  };

  const r = await core.repairLibrary({ library: flakyLibrary, backups });
  assert.deepStrictEqual(r, { repaired: [], unrepairable: [] });
  assert.strictEqual(await library.fs.readText('Sem 1/Physics/pages/aaaaaa.json'), '{"strokes":[1,2,3]}');
  assert.strictEqual(await library.fs.stat('Sem 1/Physics/pages/aaaaaa.json.damaged'), null);
  assert.strictEqual(await library.fs.readText('Sem 1/Physics/pages/cccccc.json'), '{"strokes":[9]}');
  assert.strictEqual(await library.fs.stat('Sem 1/Physics/pages/cccccc.json.damaged'), null);
});

test('notebookFiles and archive exports reject on missing or non-directory source', async () => {
  const env = await memory();
  await seed(env);
  await assert.rejects(core.notebookFiles(env.library.fs, 'Missing'), { code: 'ENOENT' });
  await assert.rejects(core.notebookFiles(env.library.fs, 'Biology/notebook.json'), { code: 'ENOTDIR' });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-missing-zip-'));
  try {
    const missingPlatform = createNodePlatform(path.join(dir, 'DoesNotExist'));
    const out1 = path.join(dir, 'missing-lib.studynotes');
    await assert.rejects(backup.exportLibrary({ platform: missingPlatform, target: out1, appVersion: 't' }), { code: 'ENOENT' });
    assert.strictEqual(fs.existsSync(out1), false);
    assert.strictEqual(fs.existsSync(out1 + '.part'), false);

    const existing = createNodePlatform(path.join(dir, 'StudyNotes'));
    await seed({ library: existing });
    const out2 = path.join(dir, 'missing-nb.studynotes');
    await assert.rejects(backup.exportNotebookArchive({ platform: existing, rel: 'NoSuchNb', target: out2, appVersion: 't' }), { code: 'ENOENT' });
    assert.strictEqual(fs.existsSync(out2), false);
    assert.strictEqual(fs.existsSync(out2 + '.part'), false);

    const out3 = path.join(dir, 'file-nb.studynotes');
    await assert.rejects(backup.exportNotebookArchive({ platform: existing, rel: 'Biology/notebook.json', target: out3, appVersion: 't' }), { code: 'ENOTDIR' });
    assert.strictEqual(fs.existsSync(out3), false);
    assert.strictEqual(fs.existsSync(out3 + '.part'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('node backups: locked notebook.json lands in failed; locked .tmp and dot files are ignored', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-lock-stat-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const library = createNodePlatform(path.join(dir, 'StudyNotes'));
  const backups = createNodePlatform(path.join(dir, 'StudyNotes Backups'));
  await seed({ library });
  await library.fs.writeAtomic('LockedNb/notebook.json', '{"id":"nbL","title":"Locked","pages":[]}');

  const origStat = fs.promises.stat;
  t.mock.method(fs.promises, 'stat', async (p, ...rest) => {
    const s = String(p).replace(/\\/g, '/');
    if (s.endsWith('/LockedNb/notebook.json') || s.endsWith('/.view.json') || s.endsWith('.tmp')) {
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    }
    return origStat(p, ...rest);
  });

  const found = await core.findNotebooks(library.fs);
  assert.ok(found.includes('LockedNb'), 'findNotebooks must still find notebook with locked notebook.json');

  const r = await core.snapshot({ library, backups, now: at(20, 10) });
  assert.deepStrictEqual(r.saved, ['Biology', 'Sem 1/Physics']);
  assert.deepStrictEqual(r.failed, ['LockedNb']);

  // exportLibrary ignores locked .tmp files instead of failing
  const out = path.join(dir, 'ok.studynotes');
  const libraryNoLocked = createNodePlatform(path.join(dir, 'StudyNotes2'));
  await libraryNoLocked.fs.writeAtomic('Bio/notebook.json', '{"id":"nbB","pages":[]}');
  await libraryNoLocked.fs.writeAtomic('Bio/page.json.1.tmp', 'partial');
  const exp = await backup.exportLibrary({ platform: libraryNoLocked, target: out, appVersion: 't' });
  assert.strictEqual(exp.files, 1);
});

test('localbackup: snapshotDir and deleteMarked reject invalid relative paths; restoreSnapshot normalizes trailing slash', async () => {
  const env = await memory();
  const { library, backups } = env;
  await seed(env);
  await core.snapshot({ library, backups, now: at(1, 9) });
  const stamp = '2026-10-01 09-00';

  for (const badRel of ['', '.', '..', '../other', '/abs', 'a/../b', 'C:x']) {
    await assert.rejects(core.snapshotDir({ library, backups, rel: badRel, stamp }), /Bad backup path/, `snapshotDir(${JSON.stringify(badRel)})`);
  }

  // Tampered index.json: snapshotDir must reject unsafe stored path.
  const ix = JSON.parse(await backups.fs.readText('index.json'));
  ix.notebooks.nbP.paths[stamp] = '../other';
  await backups.fs.writeAtomic('index.json', JSON.stringify(ix));
  await assert.rejects(core.snapshotDir({ library, backups, rel: 'Sem 1/Physics', stamp }), /Bad backup path/);

  // Tampered index.json during prune/deleteMarked must not delete sibling notebooks or other stamps.
  await backups.fs.writeAtomic('2026-10-20 10-00/Protected/notebook.json', '{"id":"prot"}');
  ix.notebooks.nbP.paths[stamp] = '';
  ix.notebooks.bad1 = { rel: '.', sig: 'x', stamps: [stamp, '2026-10-20 09-00'], paths: { [stamp]: '.', '2026-10-20 09-00': 'x' } };
  ix.notebooks.bad2 = { rel: 'x', sig: 'x', stamps: [stamp, '2026-10-20 09-00'], paths: { [stamp]: '../2026-10-20 10-00/Protected', '2026-10-20 09-00': 'x' } };
  ix.notebooks.bad3 = { rel: '/Biology', sig: 'x', stamps: [stamp, '2026-10-20 09-00'], paths: { [stamp]: '/Biology', '2026-10-20 09-00': 'x' } };
  await backups.fs.writeAtomic('index.json', JSON.stringify(ix));

  env.tick();
  await library.fs.writeAtomic('Sem 1/Physics/pages/aaaaaa.json', '{"strokes":[1,2]}');
  await core.snapshot({ library, backups, now: at(20, 10) });

  assert.ok(await backups.fs.stat('2026-10-01 09-00/Biology/notebook.json'), 'sibling notebook in same stamp must survive');
  assert.ok(await backups.fs.stat('2026-10-20 10-00/Protected/notebook.json'), 'notebook in another stamp must survive');

  // restoreSnapshot with trailing slash in rel restores next to the notebook, not inside it.
  const lib = new Library(library);
  const restored = await core.restoreSnapshot({ lib, backups, rel: 'Sem 1/Physics/', stamp: '2026-10-20 10-00' });
  assert.strictEqual(restored, 'Sem 1/Physics (backup 2026-10-20 10-00)');
});

test('exportLibrary aborts zip and cleans up .part when walking fails', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-zip-abort-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const platform = createNodePlatform(path.join(dir, 'StudyNotes'));
  await seed({ library: platform });
  const target = path.join(dir, 'aborted.studynotes');

  const origStat = fs.promises.stat;
  t.mock.method(fs.promises, 'stat', async (p, ...rest) => {
    if (String(p).replace(/\\/g, '/').endsWith('/pages/aaaaaa.json')) {
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    }
    return origStat(p, ...rest);
  });

  await assert.rejects(backup.exportLibrary({ platform, target, appVersion: 't' }), { code: 'EBUSY' });
  assert.strictEqual(fs.existsSync(target), false);
  assert.strictEqual(fs.existsSync(target + '.part'), false, '.part must be cleaned up on walk failure');
});

test('localbackup: missing notebook.json during copy fails the notebook and keeps intact same-hour snapshot', async () => {
  const env = await memory();
  const { library, backups } = env;
  await library.fs.writeAtomic('Physics/notebook.json', '{"id":"nbP","title":"Physics","pages":[{"id":"aaaaaa"}]}');
  await library.fs.writeAtomic('Physics/pages/aaaaaa.json', '{"strokes":[1]}');

  await core.snapshot({ library, backups, now: at(20, 10) });
  env.tick();
  await library.fs.writeAtomic('Physics/pages/aaaaaa.json', '{"strokes":[2]}');

  // Allow findNotebooks + notebookFiles + notebookId to see notebook.json, then vanish on copyFile's readFile.
  const origReadFile = library.fs.readFile;
  let reads = 0;
  const vanishingLibrary = {
    ...library,
    fs: {
      ...library.fs,
      async readFile(p) {
        if (p === 'Physics/notebook.json') {
          reads++;
          if (reads >= 2) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
        }
        return origReadFile(p);
      },
    },
  };
  const r = await core.snapshot({ library: vanishingLibrary, backups, now: new Date(2026, 9, 20, 10, 30) });
  assert.deepStrictEqual(r, { saved: [], failed: ['Physics'] });
  assert.strictEqual(await backups.fs.stat('2026-10-20 10-00/Physics.partial'), null);
  assert.strictEqual(await backups.fs.readText('2026-10-20 10-00/Physics/notebook.json'), '{"id":"nbP","title":"Physics","pages":[{"id":"aaaaaa"}]}');
  assert.strictEqual(await backups.fs.readText('2026-10-20 10-00/Physics/pages/aaaaaa.json'), '{"strokes":[1]}');
});

test('localbackup: vanished page file during copy fails the notebook and publishes nothing', async () => {
  const env = await memory();
  const { library, backups } = env;
  await library.fs.writeAtomic('Chemistry/notebook.json', '{"id":"nbC","title":"Chemistry","pages":[{"id":"aaaaaa"}]}');
  await library.fs.writeAtomic('Chemistry/pages/aaaaaa.json', '{"strokes":[1]}');

  const origReadFile = library.fs.readFile;
  const vanishingLibrary = {
    ...library,
    fs: {
      ...library.fs,
      async readFile(p) {
        if (p === 'Chemistry/pages/aaaaaa.json') throw Object.assign(new Error('gone'), { code: 'ENOENT' });
        return origReadFile(p);
      },
    },
  };
  const r = await core.snapshot({ library: vanishingLibrary, backups, now: at(20, 10) });
  assert.deepStrictEqual(r, { saved: [], failed: ['Chemistry'] });
  assert.strictEqual(await backups.fs.stat('2026-10-20 10-00/Chemistry'), null);
  assert.strictEqual(await backups.fs.stat('2026-10-20 10-00/Chemistry.partial'), null);
});

test('exportLibrary exports folders named *.tmp while still skipping *.tmp files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-tmp-dir-'));
  try {
    const platform = createNodePlatform(path.join(dir, 'StudyNotes'));
    await platform.fs.writeAtomic('Note.tmp/notebook.json', '{"id":"nbT","title":"Note.tmp","pages":[]}');
    await platform.fs.writeAtomic('Note.tmp/partial.tmp', 'ignore-me');
    await platform.fs.writeAtomic('.studynotes-import-0123456789abcdef/Hidden/notebook.json', '{"id":"partial"}');
    assert.deepStrictEqual(await core.findNotebooks(platform.fs), ['Note.tmp']);
    const out = path.join(dir, 'all.studynotes');
    const exp = await backup.exportLibrary({ platform, target: out, appVersion: 't' });
    assert.strictEqual(exp.files, 1);

    const into = createNodePlatform(path.join(dir, 'restore'));
    await into.fs.mkdirp('');
    await backup.importLibrary({ platform: into, source: out, dest: 'Imported' });
    assert.strictEqual(await into.fs.readText('Imported/Note.tmp/notebook.json'), '{"id":"nbT","title":"Note.tmp","pages":[]}');
    assert.strictEqual(await into.fs.stat('Imported/Note.tmp/partial.tmp'), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('archive export only skips root directories with the exact import temp name', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-export-filter-'));
  t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));
  const platform = createNodePlatform(path.join(dir, 'Library'));
  const retained = [
    '.studynotes-import-metadata/info.txt',
    'Notes/.studynotes-import-0123456789abcdef/info.txt',
    '.studynotes-import-0123456789abcdee',
  ];
  for (const rel of retained) await platform.fs.writeAtomic(rel, 'keep');
  await platform.fs.writeAtomic('.studynotes-import-0123456789abcdef/info.txt', 'incomplete');
  const target = path.join(dir, 'backup.studynotes');
  await backup.exportLibrary({ platform, target, appVersion: 't' });
  const zip = await platform.zip.open(target);
  try {
    assert.deepStrictEqual(zip.entries.map((entry) => entry.name).sort(), [
      ...retained.map((rel) => 'library/' + rel), 'manifest.json',
    ].sort());
  } finally { zip.close(); }
});

test('same-hour move into a child preserves the new snapshot and its ancestor', async () => {
  const { library, backups: disk } = await memory();
  const backups = makeCaseInsensitive(disk);
  const now = at(20, 10), stamp = core.stampOf(now);
  await library.fs.writeAtomic('A/notebook.json', '{"id":"note"}');
  await core.snapshot({ library, backups, now });
  await library.fs.remove('A');
  await library.fs.writeAtomic('a/B/notebook.json', '{"id":"note","title":"Moved"}');
  assert.deepStrictEqual(await core.snapshot({ library, backups, now }), { saved: ['a/B'], failed: [] });
  assert.strictEqual(await backups.fs.readText(stamp + '/A/notebook.json'), '{"id":"note"}');
  assert.strictEqual(await backups.fs.readText(stamp + '/a/B/notebook.json'), '{"id":"note","title":"Moved"}');
});

test('failed publication puts the previous snapshot back, or retains .old if rollback fails', async () => {
  for (const failRollback of [false, true]) {
    const { library, backups } = await memory();
    const now = at(20, 10), stamp = core.stampOf(now), dest = stamp + '/Note';
    await library.fs.writeAtomic('Note/notebook.json', '{"id":"note"}');
    await core.snapshot({ library, backups, now });
    await library.fs.writeAtomic('Note/notebook.json', '{"id":"note","title":"Edited"}');
    const rename = backups.fs.rename;
    backups.fs.rename = async (from, to) => {
      if (from === dest + '.partial' || (failRollback && from === dest + '.old')) {
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      }
      await rename(from, to);
    };
    assert.deepStrictEqual(await core.snapshot({ library, backups, now }), { saved: [], failed: ['Note'] });
    const retained = failRollback ? dest + '.old' : dest;
    assert.strictEqual(await backups.fs.readText(retained + '/notebook.json'), '{"id":"note"}');
    if (!failRollback) {
      assert.strictEqual(await backups.fs.stat(dest + '.old'), null);
      assert.deepStrictEqual((await core.listSnapshots({ library, backups, rel: 'Note' })).map((entry) => entry.stamp), [stamp]);
    }
  }
});

test('a missing library root rejects without creating the backup store', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-no-library-'));
  t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));
  const library = createNodePlatform(path.join(dir, 'Library'));
  const backups = createNodePlatform(path.join(dir, 'Backups'));
  await assert.rejects(core.snapshot({ library, backups, now: at(20, 10) }), { code: 'ENOENT' });
  assert.strictEqual(await backups.fs.stat(''), null);
});

test('same-hour rename preserves a snapshot that now occupies the notebook’s old path', async () => {
  const { library, backups } = await memory();
  const now = at(20, 10);
  await library.fs.writeAtomic('A/notebook.json', '{"id":"original"}');
  await core.snapshot({ library, backups, now });
  await library.fs.rename('A', 'B');
  await library.fs.writeAtomic('B/notebook.json', '{"id":"original","title":"Edited"}');
  await library.fs.writeAtomic('A/notebook.json', '{"id":"replacement"}');

  assert.deepStrictEqual(await core.snapshot({ library, backups, now }), { saved: ['A', 'B'], failed: [] });
  const stamp = core.stampOf(now);
  assert.strictEqual(await backups.fs.readText(stamp + '/A/notebook.json'), '{"id":"replacement"}');
  assert.strictEqual(await backups.fs.readText(stamp + '/B/notebook.json'), '{"id":"original","title":"Edited"}');
});

function importPlatform(entryNames) {
  const platform = createMemoryPlatform();
  const filesExtracted = [];
  platform.zip = { open: async () => ({
    entries: ['manifest.json', ...entryNames].map((name) => ({ name })),
    read: async () => new TextEncoder().encode('{"format":"studynotes-backup"}'),
    extract: async (entry, target) => {
      filesExtracted.push(target);
      if (entry.name === 'library/fail.json') throw new Error('corrupt entry');
      await platform.fs.writeAtomic(target, '{"id":"note"}');
    },
    close() {},
  }) };
  return { platform, filesExtracted };
}

test('archive import rejects unsafe segments and collisions before creating any folder', async () => {
  const cases = [
    { names: ['/absolute'], error: /Unsafe path/ },
    { names: ['manifest.json'], error: /colliding path/ },
    ...['/abs', 'a/C:x', 'a//file', 'a/../file', 'a/./file', 'a//'].map((name) => ({
      names: ['library/a/file', 'library/' + name], error: /Unsafe path/,
    })),
    ...[
      ['a/file', 'a/file'], ['a/File', 'a/file'], ['a/file', 'a/file/child'],
      ['folder/File', 'Folder/other'], ['a/file', 'a/file/'],
    ].map((names) => ({ names: names.map((name) => 'library/' + name), error: /colliding path/ })),
  ];
  for (const { names, error } of cases) {
    const { platform, filesExtracted } = importPlatform(names);
    await assert.rejects(backup.importLibrary({ platform, source: 'archive', dest: 'Imported' }), error, names.join(', '));
    assert.deepStrictEqual(filesExtracted, []);
    assert.deepStrictEqual(await platform.fs.list(''), []);
  }
});

test('archive import extracts into a hidden sibling and cleans it up on failure', async () => {
  const { platform, filesExtracted } = importPlatform(['library/notebook.json', 'library/fail.json']);
  await assert.rejects(backup.importLibrary({ platform, source: 'archive', dest: 'Imported' }), /corrupt entry/);
  assert.match(filesExtracted[0], /^\.studynotes-import-[a-f0-9]+\/notebook\.json$/);
  assert.deepStrictEqual(await platform.fs.list(''), []);
});

test('archive import reports its temporary directory if cleanup fails', async () => {
  const { platform } = importPlatform(['library/notebook.json', 'library/fail.json']);
  platform.fs.remove = async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); };
  await assert.rejects(backup.importLibrary({ platform, source: 'archive', dest: 'Imported' }),
    /corrupt entry.*\.studynotes-import-[a-f0-9]{16}/);
});
