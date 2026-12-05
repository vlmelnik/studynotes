'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { syncLibrary } = require('../../../src/core/sync');
const { createMemoryPlatform } = require('../../../src/platform/memory');
const { FakeRemote } = require('../../fake-sync-remote');

const page = 'Notes/pages/aaaaaa.json';
const spare = 'Notes/pages/bbbbbb.json';
const conflict = ' (Drive conflict 2026-01-02 03-04)';
const contents = (text) => JSON.stringify({ text });

async function setup({ seed = true } = {}) {
  const remote = new FakeRemote();
  const device = () => {
    let ms = 0;
    const platform = createMemoryPlatform({ now: () => ++ms });
    const stateFs = createMemoryPlatform().fs;
    const { fs } = platform;
    const sync = (opts = {}) => syncLibrary({
      platform, stateFs, statePath: 'sync.json', remote, now: () => new Date(2026, 0, 2, 3, 4), ...opts,
    });
    return { fs, sync, state: async () => JSON.parse(await stateFs.readText('sync.json')) };
  };
  const a = device();
  const b = device();
  const run = async (device) => {
    const result = await device.sync();
    assert.deepEqual(result.errors, []);
    return result;
  };
  const create = async (device, title, firstPage) => {
    await device.fs.writeAtomic('Notes/notebook.json', JSON.stringify({
      title, pages: [{ id: 'aaaaaa' }, { id: 'bbbbbb' }],
    }));
    await device.fs.writeAtomic(page, contents(firstPage));
    await device.fs.writeAtomic(spare, contents('second page'));
  };
  if (seed) {
    await create(a, 'Notes', 'original');
    await run(a);
    await run(b);
  }
  const assertPages = async (expected) => {
    const readPages = async (fs, dir = '') => {
      const entries = [];
      for (const entry of await fs.list(dir)) {
        const path = dir ? dir + '/' + entry.name : entry.name;
        if (entry.dir) entries.push(...await readPages(fs, path));
        else if (path.includes('/pages/')) entries.push([path, await fs.readText(path)]);
      }
      return entries;
    };
    const files = Object.fromEntries(Object.entries(expected).map(([p, text]) => [p, contents(text)]));
    assert.deepEqual(Object.fromEntries(await readPages(a.fs)), files, 'all page files on device A');
    assert.deepEqual(Object.fromEntries(await readPages(b.fs)), files, 'all page files on device B');
    const remotePages = (await remote.list()).filter((f) => f.path.includes('/pages/'));
    assert.equal(remotePages.length, Object.keys(expected).length, 'remote contains each page exactly once');
    assert.deepEqual(Object.fromEntries(remotePages.map((f) => [f.path, remote.byPath(f.path).bytes.toString()])), files);
    assert.equal(remote.byPath('sync.json'), undefined, 'state stays outside the library');
  };
  return { a, b, remote, run, create, assertPages };
}

test('memory sync: a one-sided edit reaches the other device', async () => {
  const { a, b, run, assertPages } = await setup();
  await b.fs.writeAtomic(page, contents('edited'));
  assert.equal((await run(b)).uploaded, 1);
  assert.equal((await run(a)).downloaded, 1);
  await assertPages({ [page]: 'edited', [spare]: 'second page' });
});

test('memory sync: concurrent edits keep both versions on both devices', async () => {
  const { a, b, run, assertPages } = await setup();
  await a.fs.writeAtomic(page, contents('edit A'));
  await b.fs.writeAtomic(page, contents('edit B'));
  await run(a);
  assert.deepEqual((await run(b)).conflicts, [page]);
  await run(a);
  await assertPages({ [page]: 'edit B', ['Notes/pages/aaaaaa' + conflict + '.json']: 'edit A', [spare]: 'second page' });
});

test('memory sync: a page edit wins against deletion in either sync order', async () => {
  for (const deleteFirst of [true, false]) {
    const { a, b, run, assertPages } = await setup();
    await a.fs.removeFile(page);
    await b.fs.writeAtomic(page, contents('edited before deletion arrived'));
    await run(deleteFirst ? a : b);
    await run(deleteFirst ? b : a);
    await run(deleteFirst ? a : b);
    await assertPages({ [page]: 'edited before deletion arrived', [spare]: 'second page' });
  }
});

test('memory sync: moving a notebook removes the old folder and keeps its pages', async () => {
  const { a, b, run, assertPages } = await setup();
  await a.fs.rename('Notes', 'Archive/Renamed');
  await run(a);
  await run(b);
  assert.equal(await b.fs.stat('Notes'), null);
  assert.ok(await b.fs.stat('Archive/Renamed/notebook.json'));
  await assertPages({
    'Archive/Renamed/pages/aaaaaa.json': 'original',
    'Archive/Renamed/pages/bbbbbb.json': 'second page',
  });
});

test('memory sync: new notebooks at the same path retain overlapping and distinct pages', async () => {
  const { a, b, run, create, assertPages } = await setup({ seed: false });
  await create(a, 'Notes from A', 'page A');
  await create(b, 'Notes from B', 'page B');
  const extra = 'Notes/pages/cccccc.json';
  await b.fs.writeAtomic(extra, contents('B only'));
  await run(a);
  assert.deepEqual((await run(b)).conflicts, [page, 'Notes/notebook.json']);
  await run(a);
  assert.ok(await a.fs.stat('Notes/notebook' + conflict + '.json'));
  await assertPages({
    [page]: 'page B', ['Notes/pages/aaaaaa' + conflict + '.json']: 'page A',
    [spare]: 'second page', [extra]: 'B only',
  });
});

test('memory sync: an interrupted pass resumes from its last checkpoint', async () => {
  const { a, b, remote, run, assertPages } = await setup();
  await a.fs.writeAtomic(page, contents('edit one'));
  await a.fs.writeAtomic(spare, contents('edit two'));
  await run(a);
  const downloads = remote.calls.download;
  await assert.rejects(b.sync({
    saveEveryMs: 0,
    onProgress: ({ done }) => { if (done === 1) throw new Error('interrupted'); },
  }), /interrupted/);
  assert.equal((await b.state()).files[page].md5, (await remote.list()).find((f) => f.path === page).md5);
  assert.equal(remote.calls.download, downloads + 1);
  assert.equal((await run(b)).downloaded, 1);
  assert.equal(remote.calls.download, downloads + 2);
  await assertPages({ [page]: 'edit one', [spare]: 'edit two' });
});

test('memory sync: a fresh remote root repopulates from both libraries', async () => {
  const { a, b, remote, run, assertPages } = await setup();
  const extra = 'Notes/pages/cccccc.json';
  await b.fs.writeAtomic(extra, contents('B only before reset'));
  remote.files.clear();
  remote.rootId = 'new-root';
  assert.equal((await run(a)).uploaded, 3);
  assert.equal((await run(b)).uploaded, 1);
  await run(a);
  assert.equal((await a.state()).remoteRoot, 'new-root');
  assert.equal((await b.state()).remoteRoot, 'new-root');
  await assertPages({ [page]: 'original', [spare]: 'second page', [extra]: 'B only before reset' });
});
