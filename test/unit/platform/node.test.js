'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createNodePlatform } = require('../../../src/platform/node');
const { createMemoryPlatform } = require('../../../src/platform/memory');
const contract = require('./contract');

// Each test gets a fresh temp folder as library root, removed afterwards.
async function makePlatform() {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'sn-platform-'));
  return {
    platform: createNodePlatform(root),
    cleanup: () => fs.promises.rm(root, { recursive: true, force: true }),
    root,
  };
}

contract('node', makePlatform);

test('node: files land under the root at the expected place, nothing outside', async () => {
  const { platform, cleanup, root } = await makePlatform();
  try {
    await platform.fs.writeAtomic('Übung/Заметки/note 1.json', 'x');
    assert.strictEqual(fs.readFileSync(path.join(root, 'Übung', 'Заметки', 'note 1.json'), 'utf8'), 'x');
    await assert.rejects(platform.fs.writeAtomic('../escape.txt', 'x'));
    assert.strictEqual(fs.existsSync(path.join(path.dirname(root), 'escape.txt')), false);
  } finally { await cleanup(); }
});

test('node: a missing root folder lists as empty and is created by the first write', async () => {
  const { cleanup, root } = await makePlatform();
  try {
    const p = createNodePlatform(path.join(root, 'not', 'yet'));
    assert.deepStrictEqual(await p.fs.list(''), []);
    assert.strictEqual(await p.fs.stat(''), null);
    await p.fs.writeAtomic('a.json', '{}');
    assert.strictEqual((await p.fs.stat('')).dir, true);
  } finally { await cleanup(); }
});

test('node: a failed write leaves the old file and no temp file', async () => {
  const { platform, cleanup, root } = await makePlatform();
  try {
    await platform.fs.writeAtomic('d/f.json', 'old');
    // Writing a file over a non-empty folder fails at the final rename.
    await platform.fs.mkdirp('d/sub/x');
    await assert.rejects(platform.fs.writeAtomic('d/sub', 'new'));
    assert.deepStrictEqual(fs.readdirSync(path.join(root, 'd')).sort(), ['f.json', 'sub']);
    assert.strictEqual(fs.readFileSync(path.join(root, 'd', 'f.json'), 'utf8'), 'old');
  } finally { await cleanup(); }
});

test('node: atomic write retries transient Windows rename errors', async (t) => {
  const { platform, cleanup } = await makePlatform();
  t.after(cleanup);
  await platform.fs.writeAtomic('note.json', 'old');
  const rename = fs.promises.rename;
  const errors = ['EPERM', 'EBUSY', 'EACCES'];
  const retry = t.mock.method(fs.promises, 'rename', async (from, to) => {
    if (errors.length) throw Object.assign(new Error('temporary lock'), { code: errors.shift() });
    await rename(from, to);
  });
  await platform.fs.writeAtomic('note.json', 'new');
  assert.strictEqual(retry.mock.callCount(), 4);
  assert.strictEqual(await platform.fs.readText('note.json'), 'new');
  assert.deepStrictEqual((await platform.fs.list('')).map((e) => e.name), ['note.json']);
});

test('node: symlinks are not listed (like the existing sync and library code)', { skip: process.platform === 'win32' && 'symlinks need rights on Windows' }, async () => {
  const { platform, cleanup, root } = await makePlatform();
  try {
    await platform.fs.writeAtomic('real.txt', 'x');
    fs.symlinkSync(path.join(root, 'real.txt'), path.join(root, 'link.txt'));
    assert.deepStrictEqual((await platform.fs.list('')).map((e) => e.name), ['real.txt']);
  } finally { await cleanup(); }
});

test('node: importFrom hard-links when asked and copies otherwise, across two roots', async (t) => {
  const a = await makePlatform();
  const b = await makePlatform();
  t.after(() => Promise.all([a.cleanup(), b.cleanup()]));
  assert.strictEqual(b.platform.features.hardLinks, true);
  await a.platform.fs.writeAtomic('nb/source.pdf', 'pdf');
  await b.platform.fs.importFrom(a.platform.fs, 'nb/source.pdf', 'snap/linked.pdf', { link: true });
  await b.platform.fs.importFrom(a.platform.fs, 'nb/source.pdf', 'snap/copied.pdf');
  assert.strictEqual(fs.statSync(path.join(b.root, 'snap', 'linked.pdf')).nlink, 2);
  assert.strictEqual(fs.statSync(path.join(b.root, 'snap', 'copied.pdf')).nlink, 1);
  assert.strictEqual(await b.platform.fs.readText('snap/copied.pdf'), 'pdf');
  await assert.rejects(b.platform.fs.importFrom(a.platform.fs, 'nb/missing.pdf', 'snap/x.pdf', { link: true }), { code: 'ENOENT' });
  await assert.rejects(b.platform.fs.importFrom(a.platform.fs, '../x', 'snap/x.pdf'));
  await assert.rejects(b.platform.fs.importFrom(a.platform.fs, 'nb/source.pdf', '../x.pdf'));
});

test('node: list leaves out unreadable files, or rejects with strict', async (t) => {
  const { platform, cleanup } = await makePlatform();
  t.after(cleanup);
  await platform.fs.writeAtomic('d/ok.json', '{}');
  await platform.fs.writeAtomic('d/locked.json', '{}');
  const stat = fs.promises.stat;
  t.mock.method(fs.promises, 'stat', async (p, ...rest) => {
    if (String(p).endsWith('locked.json')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return stat(p, ...rest);
  });
  assert.deepStrictEqual((await platform.fs.list('d')).map((e) => e.name), ['ok.json']);
  await assert.rejects(platform.fs.list('d', { strict: true }), { code: 'EBUSY' });
});

test('node: importFrom replaces via temp file so hard-link siblings are never corrupted', async (t) => {
  const a = await makePlatform();
  const b = await makePlatform();
  const mem = createMemoryPlatform();
  t.after(() => Promise.all([a.cleanup(), b.cleanup()]));

  await a.platform.fs.writeAtomic('v1.pdf', 'version-1');
  await a.platform.fs.writeAtomic('v2.pdf', 'version-2');
  await mem.fs.writeAtomic('v3.pdf', 'version-3');

  // Hard-link v1 into b, so a/v1.pdf and b/snap/out.pdf share one inode.
  await b.platform.fs.importFrom(a.platform.fs, 'v1.pdf', 'snap/out.pdf', { link: true });
  assert.strictEqual(fs.statSync(path.join(b.root, 'snap', 'out.pdf')).nlink, 2);

  // Overwriting with copy must not modify the hard-link sibling (a/v1.pdf).
  await b.platform.fs.importFrom(a.platform.fs, 'v2.pdf', 'snap/out.pdf', { link: false });
  assert.strictEqual(await b.platform.fs.readText('snap/out.pdf'), 'version-2');
  assert.strictEqual(await a.platform.fs.readText('v1.pdf'), 'version-1');

  // Link again, then overwrite with link: true to a different source.
  await b.platform.fs.importFrom(a.platform.fs, 'v1.pdf', 'snap/out.pdf', { link: true });
  await b.platform.fs.importFrom(a.platform.fs, 'v2.pdf', 'snap/out.pdf', { link: true });
  assert.strictEqual(await b.platform.fs.readText('snap/out.pdf'), 'version-2');
  assert.strictEqual(await a.platform.fs.readText('v1.pdf'), 'version-1');
  assert.strictEqual(fs.statSync(path.join(b.root, 'snap', 'out.pdf')).nlink, 2);

  // Re-linking to the same inode must leave no orphan temp files.
  await b.platform.fs.importFrom(a.platform.fs, 'v2.pdf', 'snap/out.pdf', { link: true });
  assert.strictEqual(await b.platform.fs.readText('snap/out.pdf'), 'version-2');
  assert.deepStrictEqual((await b.platform.fs.list('snap')).map((e) => e.name), ['out.pdf']);

  // Overwriting from a non-Node source (memory) must also keep hard-link siblings intact.
  await b.platform.fs.importFrom(mem.fs, 'v3.pdf', 'snap/out.pdf');
  assert.strictEqual(await b.platform.fs.readText('snap/out.pdf'), 'version-3');
  assert.strictEqual(await a.platform.fs.readText('v2.pdf'), 'version-2');
  assert.deepStrictEqual((await b.platform.fs.list('snap')).map((e) => e.name), ['out.pdf']);
});

test('node: importFrom accepts a long valid filename', async (t) => {
  const { platform, root, cleanup } = await makePlatform();
  t.after(cleanup);
  const name = 'a'.repeat(240) + '.png';
  await fs.promises.writeFile(path.join(root, name), 'image');
  await platform.fs.importFrom(platform.fs, name, 'snap/' + name);
  assert.strictEqual(await platform.fs.readText('snap/' + name), 'image');
  assert.deepStrictEqual((await platform.fs.list('snap')).map((file) => file.name), [name]);
});

test('node: moving a known sibling directory preserves an existing target', async (t) => {
  const { platform, cleanup } = await makePlatform();
  t.after(cleanup);
  await platform.fs.writeAtomic('from/notebook.json', 'data');
  await platform.fs.mkdir('existing');
  await assert.rejects(platform.fs.rename('from', 'existing', { directory: true }), { code: 'EISDIR' });
  assert.deepStrictEqual(await platform.fs.list('existing'), []);
  await platform.fs.rename('from', 'saved', { directory: true });
  assert.strictEqual(await platform.fs.readText('saved/notebook.json'), 'data');
});

test('node: archive abort closes its active input stream', async (t) => {
  const { platform, root, cleanup } = await makePlatform();
  t.after(cleanup);
  const source = path.join(root, 'large.pdf');
  await fs.promises.writeFile(source, Buffer.alloc(1024 * 1024));
  const zip = platform.zip.create(path.join(root, 'backup.studynotes'));
  let stream;
  const opened = new Promise((resolve) => {
    const read = fs.createReadStream;
    t.mock.method(fs, 'createReadStream', (...args) => {
      const input = read(...args);
      if (args[0] === source) {
        stream = input;
        input.once('open', () => { input.pause(); resolve(); });
      }
      return input;
    });
  });
  await zip.addFile('large.pdf', 'library/large.pdf', { compress: false });
  await opened;
  try {
    await zip.abort();
    assert.strictEqual(stream.closed, true);
  } finally { stream.destroy(); }
});

test('node: temporary archive and import removal retry locks and report a persistent leftover', async (t) => {
  const { platform, root, cleanup } = await makePlatform();
  t.after(cleanup);
  const target = path.join(root, 'backup.studynotes');
  const rm = fs.promises.rm;
  let failures = 2;
  let counts = 0;
  const lock = t.mock.method(fs.promises, 'rm', async (p, opts) => {
    if (p === target + '.part' || /[\\/]\.studynotes-import-0123456789abcdef$/.test(p)) {
      counts++;
      if (failures-- > 0) throw Object.assign(new Error('busy'), { code: counts % 2 ? 'EBUSY' : 'EPERM' });
    }
    return rm(p, opts);
  });
  try {
    const zip = platform.zip.create(target);
    const errors = [];
    try { await zip.abort(); } catch (err) { errors.push(err); }
    assert.deepStrictEqual(errors, []);
    assert.strictEqual(counts, 3);

    const stage = '.studynotes-import-0123456789abcdef';
    await platform.fs.mkdir(stage);
    failures = 2;
    counts = 0;
    await platform.fs.remove(stage, { retry: true });
    assert.strictEqual(await platform.fs.stat(stage), null);
    assert.strictEqual(counts, 3);

    failures = Infinity;
    await assert.rejects(platform.zip.create(target).abort(), /backup\.studynotes\.part/);
  } finally { lock.mock.restore(); }
});

test('node: zip finish uses renameRetry and cleans up .part on failure; abort cleans up .part', async (t) => {
  const { platform, cleanup, root } = await makePlatform();
  t.after(cleanup);
  await platform.fs.writeAtomic('nb/notebook.json', '{"title":"T"}');

  // 1. finish() retries transient EBUSY on rename
  const target1 = path.join(root, '..', 'retry-' + path.basename(root) + '.studynotes');
  t.after(() => fs.promises.rm(target1, { force: true }));
  t.after(() => fs.promises.rm(target1 + '.part', { force: true }));
  const origRename = fs.promises.rename;
  let transient = 2;
  const renameMock = t.mock.method(fs.promises, 'rename', async (from, to) => {
    if (String(to) === target1 && transient > 0) {
      transient--;
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    }
    return origRename(from, to);
  });
  const z1 = platform.zip.create(target1);
  await z1.addFile('nb/notebook.json', 'library/nb/notebook.json');
  const res = await z1.finish();
  assert.ok(res.bytes > 0);
  assert.ok(renameMock.mock.callCount() >= 3);
  assert.ok(fs.existsSync(target1));
  assert.ok(!fs.existsSync(target1 + '.part'));
  renameMock.mock.restore();

  // 2. finish() removes .part when rename fails permanently
  const target2 = path.join(root, '..', 'fail-' + path.basename(root) + '.studynotes');
  t.after(() => fs.promises.rm(target2, { force: true }));
  t.after(() => fs.promises.rm(target2 + '.part', { force: true }));
  const failMock = t.mock.method(fs.promises, 'rename', async () => {
    throw Object.assign(new Error('invalid'), { code: 'EXDEV' });
  });
  const z2 = platform.zip.create(target2);
  await z2.addFile('nb/notebook.json', 'library/nb/notebook.json');
  await assert.rejects(z2.finish(), { code: 'EXDEV' });
  assert.ok(!fs.existsSync(target2 + '.part'), '.part must be removed on finish failure');
  failMock.mock.restore();

  // 3. abort() closes the stream and removes .part without unhandled rejections
  const target3 = path.join(root, '..', 'abort-' + path.basename(root) + '.studynotes');
  t.after(() => fs.promises.rm(target3 + '.part', { force: true }));
  const z3 = platform.zip.create(target3);
  assert.strictEqual(typeof z3.abort, 'function');
  await z3.addFile('nb/notebook.json', 'library/nb/notebook.json');
  await z3.abort();
  assert.ok(!fs.existsSync(target3 + '.part'), '.part must be removed on abort');

  // 4. early stream error (missing parent dir) does not trigger unhandledRejection
  let unhandled = null;
  const onUnhandled = (err) => { unhandled = err; };
  process.on('unhandledRejection', onUnhandled);
  try {
    const z4 = platform.zip.create(path.join(root, 'no-such-dir', 'nested', 'bad.studynotes'));
    await new Promise((r) => setTimeout(r, 50));
    await z4.abort();
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(unhandled, null, 'early stream error must not cause unhandledRejection');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('node: zip handles source file disappearing after addFile without uncaught error and cleans up .part', async (t) => {
  const { platform, cleanup, root } = await makePlatform();
  t.after(cleanup);
  const target = path.join(root, '..', 'missing-src-' + path.basename(root) + '.studynotes');
  t.after(() => fs.promises.rm(target, { force: true }));
  t.after(() => fs.promises.rm(target + '.part', { force: true }));

  const z = platform.zip.create(target);
  const file = path.join(root, 'vanish.json');
  await fs.promises.writeFile(file, '{}');
  const stat = fs.promises.stat;
  t.mock.method(fs.promises, 'stat', async (p, ...args) => {
    const result = await stat(p, ...args);
    if (p === file) await fs.promises.unlink(file);
    return result;
  });
  await z.addFile('vanish.json', 'library/vanish.json');
  await assert.rejects(z.finish(), { code: 'ENOENT' });
  assert.strictEqual(fs.existsSync(target), false);
  assert.strictEqual(fs.existsSync(target + '.part'), false, '.part must be removed after ZipFile error');
});

test('node: strict list rejects ENOENT when directory or entry disappears during walk', async (t) => {
  const { platform, cleanup } = await makePlatform();
  t.after(cleanup);
  await assert.rejects(platform.fs.list('missing-dir', { strict: true }), { code: 'ENOENT' });

  await platform.fs.writeAtomic('d/vanish.json', '{}');
  const origStat = fs.promises.stat;
  t.mock.method(fs.promises, 'stat', async (p, ...rest) => {
    if (String(p).endsWith('vanish.json')) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
    return origStat(p, ...rest);
  });
  assert.deepStrictEqual(await platform.fs.list('d'), []);
  await assert.rejects(platform.fs.list('d', { strict: true }), { code: 'ENOENT' });
});

test('node: moving a directory never replaces an existing file', async (t) => {
  const { platform, cleanup } = await makePlatform();
  t.after(cleanup);
  await platform.fs.writeAtomic('from/notebook.json', 'data');
  await platform.fs.writeAtomic('taken', 'keep me');
  await assert.rejects(platform.fs.rename('from', 'taken', { directory: true }));
  assert.strictEqual(await platform.fs.readText('taken'), 'keep me');
  assert.strictEqual(await platform.fs.readText('from/notebook.json'), 'data');
});

test('node: a zip failure keeps its own error when the .part cannot be removed', async (t) => {
  const { platform, cleanup, root } = await makePlatform();
  t.after(cleanup);
  await platform.fs.writeAtomic('nb/notebook.json', '{"title":"T"}');
  const target = path.join(root, '..', 'locked-' + path.basename(root) + '.studynotes');
  t.after(() => fs.promises.rm(target, { force: true }));
  t.after(() => fs.promises.rm(target + '.part', { force: true }));
  const rename = t.mock.method(fs.promises, 'rename', async () => { throw Object.assign(new Error('cross-device'), { code: 'EXDEV' }); });
  const origRm = fs.promises.rm;
  const rm = t.mock.method(fs.promises, 'rm', async (p, o) => {
    if (String(p).endsWith('.part')) throw Object.assign(new Error('rm-locked'), { code: 'EBUSY' });
    return origRm(p, o);
  });
  const zip = platform.zip.create(target);
  await zip.addFile('nb/notebook.json', 'library/nb/notebook.json');
  const err = await zip.finish().then(() => null, (e) => e);
  rename.mock.restore();
  rm.mock.restore();
  assert.ok(err, 'finish must fail');
  assert.strictEqual(err.code, 'EXDEV');
  assert.match(err.message, /cross-device/);
  assert.match(err.message, /rm-locked/);
});
