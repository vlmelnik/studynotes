'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { syncLibrary } = require('../../../src/core/sync');
const { createMemoryPlatform } = require('../../../src/platform/memory');
const { FakeRemote } = require('../../fake-sync-remote');

const page = 'Notes/pages/aaaaaa.json';
const spare = 'Notes/pages/bbbbbb.json';
const notebook = 'Notes/notebook.json';
const conflict = ' (Drive conflict 2026-01-02 03-04)';
const contents = (text) => JSON.stringify({ text });
const metadata = (title) => JSON.stringify({ title, pages: [{ id: 'aaaaaa' }, { id: 'bbbbbb' }] });

async function setup({ seed = true, caseInsensitive = false } = {}) {
  const remote = new FakeRemote();
  const device = () => {
    let ms = 0;
    const platform = createMemoryPlatform({ now: () => ++ms });
    const stateFs = createMemoryPlatform().fs;
    const { fs } = platform;
    const sync = (opts = {}) => syncLibrary({
      platform, stateFs, statePath: 'sync.json', remote, caseInsensitive,
      now: () => new Date(2026, 0, 2, 3, 4), ...opts,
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
    await device.fs.writeAtomic(notebook, metadata(title));
    await device.fs.writeAtomic(page, contents(firstPage));
    await device.fs.writeAtomic(spare, contents('second page'));
  };
  if (seed) {
    await create(a, 'Notes', 'original');
    await run(a);
    await run(b);
  }
  const assertPages = async (expected, notebooks = { [notebook]: 'Notes' }) => {
    const readFiles = async (fs, dir = '') => {
      const entries = [];
      for (const entry of await fs.list(dir)) {
        const path = dir ? dir + '/' + entry.name : entry.name;
        if (entry.dir) entries.push(...await readFiles(fs, path));
        else entries.push([path, await fs.readText(path)]);
      }
      return entries;
    };
    const files = Object.fromEntries([
      ...Object.entries(expected).map(([p, text]) => [p, contents(text)]),
      ...Object.entries(notebooks).map(([p, title]) => [p, metadata(title)]),
    ]);
    assert.deepEqual(Object.fromEntries(await readFiles(a.fs)), files, 'all files on device A');
    assert.deepEqual(Object.fromEntries(await readFiles(b.fs)), files, 'all files on device B');
    const remoteFiles = await remote.list();
    assert.equal(remoteFiles.length, Object.keys(files).length, 'remote contains each file exactly once');
    assert.deepEqual(Object.fromEntries(remoteFiles.map((f) => [f.path, remote.files.get(f.id).bytes.toString()])), files);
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
  }, { 'Archive/Renamed/notebook.json': 'Notes' });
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
  }, { [notebook]: 'Notes from B', ['Notes/notebook' + conflict + '.json']: 'Notes from A' });
});

test('memory sync: notebook metadata edits and conflicts converge on both devices', async () => {
  const { a, b, run, assertPages } = await setup();
  const pages = { [page]: 'original', [spare]: 'second page' };
  await b.fs.writeAtomic(notebook, metadata('Edited title'));
  assert.equal((await run(b)).uploaded, 1);
  assert.equal((await run(a)).downloaded, 1);
  await assertPages(pages, { [notebook]: 'Edited title' });

  await a.fs.writeAtomic(notebook, metadata('Title from A'));
  await b.fs.writeAtomic(notebook, metadata('Title from B'));
  await run(a);
  assert.deepEqual((await run(b)).conflicts, [notebook]);
  await run(a);
  await assertPages(pages, { [notebook]: 'Title from B', ['Notes/notebook' + conflict + '.json']: 'Title from A' });
});

test('memory sync: a file deleted from the devices and remote stays gone and is forgotten', async () => {
  const { a, b, remote, run, assertPages } = await setup();
  await a.fs.removeFile(page);
  await b.fs.removeFile(page);
  await remote.remove(remote.byPath(page).id);
  const transfers = remote.transfers();
  for (const device of [a, b, a, b]) {
    await run(device);
    assert.equal(Object.hasOwn((await device.state()).files, page), false);
  }
  assert.equal(remote.transfers(), transfers);
  await assertPages({ [spare]: 'second page' });
});

test('memory sync: a large binary PDF round-trips every byte value', async () => {
  const { a, b, remote, run } = await setup();
  const pdf = 'Notes/source.pdf';
  const bytes = Uint8Array.from({ length: 5 * 64 * 1024 + 17 }, (_, i) => i % 256);
  bytes.set(new TextEncoder().encode('%PDF-1.7\n'));
  await a.fs.writeAtomic(pdf, bytes);
  assert.equal((await run(a)).uploaded, 1);
  assert.equal((await run(b)).downloaded, 1);
  assert.deepEqual(Uint8Array.from(await a.fs.readFile(pdf)), bytes);
  assert.deepEqual(Uint8Array.from(await b.fs.readFile(pdf)), bytes);
  assert.deepEqual(Uint8Array.from(remote.byPath(pdf).bytes), bytes);
});

for (const caseInsensitive of [true, false]) {
  test(`memory sync: a case-only rename converges with caseInsensitive=${caseInsensitive}`, async () => {
    const { a, b, remote, run } = await setup({ caseInsensitive });
    const from = 'Notes/Note.pdf';
    const to = 'Notes/note.pdf';
    const bytes = new TextEncoder().encode('%PDF-1.7\n');
    await a.fs.writeAtomic(from, bytes);
    await run(a);
    await run(b);
    await a.fs.rename(from, to);
    await run(a);
    await run(b);
    const transfers = remote.transfers();
    for (const device of [a, b]) {
      await run(device);
      assert.equal(await device.fs.stat(from), null);
      assert.deepEqual(Uint8Array.from(await device.fs.readFile(to)), bytes);
      const { files } = await device.state();
      assert.equal(Object.hasOwn(files, from), false);
      assert.equal(files[to].id, remote.byPath(to).id);
    }
    const names = (await remote.list()).map((file) => file.path);
    assert.deepEqual(names.filter((name) => name.toLowerCase() === to.toLowerCase()), [to]);
    assert.deepEqual(Uint8Array.from(remote.byPath(to).bytes), bytes);
    assert.equal(remote.transfers(), transfers);
  });
}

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

test('a Google sign-in problem stops the pass at the first file instead of repeating it per file', async () => {
  for (const code of ['AUTH_POPUP_BLOCKED', 'AUTH_CANCELLED', 'AUTH_SIGN_IN_REQUIRED', 'AUTH_REVOKED', 'NOT_SIGNED_IN']) {
    const remote = new FakeRemote();
    const platform = createMemoryPlatform();
    const stateFs = createMemoryPlatform().fs;
    await platform.fs.writeAtomic('A/x.json', '1');
    await platform.fs.writeAtomic('A/y.json', '2');
    let calls = 0;
    remote.upload = async () => { calls++; throw Object.assign(new Error(code), { code }); };
    await assert.rejects(syncLibrary({ platform, stateFs, statePath: 's.json', remote }), { code });
    assert.equal(calls, 1, code);
    assert.ok(await stateFs.stat('s.json'), `${code}: the checkpoint is saved`);
  }
});
