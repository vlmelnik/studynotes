'use strict';
// Core backup logic on the platform adapters: the same suite runs on memory
// (two in-memory stores, a settable clock) and on Node (two temp folders).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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
