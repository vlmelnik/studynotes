'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { PDFDocument } = require('pdf-lib');
const { sanitizeName } = require('../../../src/main/library');
const { searchLibrary } = require('../../../src/main/search');
const testLibrary = require('./library-fixture');

test('sanitizeName strips illegal Windows characters', () => {
  assert.strictEqual(sanitizeName('a/b:c*?'), 'a b c');
  assert.strictEqual(sanitizeName('CON'), '_CON');
  assert.strictEqual(sanitizeName('name. '), 'name');
  assert.strictEqual(sanitizeName(''), 'Untitled');
  assert.strictEqual(sanitizeName('.trash'), 'trash');
  assert.strictEqual(sanitizeName('...'), 'Untitled');
});

testLibrary('dot-prefixed folder and notebook names sanitize folder paths while preserving notebook titles', async ({ lib }) => {
  // Creating and renaming notebooks with leading dots keeps the user's title and sanitizes the directory name.
  const nb = await lib.createNotebook('', { title: '.NET' });
  assert.strictEqual(nb, 'NET');
  assert.strictEqual((await lib.readNotebook(nb)).title, '.NET');
  const renamedNb = await lib.rename(nb, '.NET 9');
  assert.strictEqual(renamedNb, 'NET 9');
  assert.strictEqual((await lib.readNotebook(renamedNb)).title, '.NET 9');

  // Folders with leading dots sanitize to visible names (e.g. ".trash" -> "trash").
  const f1 = await lib.createFolder('', '.trash');
  assert.strictEqual(f1, 'trash');
  const f2 = await lib.createFolder('', ' .spaced');
  assert.strictEqual(f2, 'spaced');
  const f2Renamed = await lib.rename(f2, '.trash');
  assert.strictEqual(f2Renamed, 'trash (2)');
  const f2Hidden = await lib.rename(f2Renamed, '.hidden');
  assert.strictEqual(f2Hidden, 'hidden');

  const root = await lib.listFolder('');
  assert.deepStrictEqual(root.folders.map((x) => x.name), ['hidden', 'trash']);
  assert.deepStrictEqual(root.notebooks.map((x) => ({ path: x.path, title: x.title })), [{ path: 'NET 9', title: '.NET 9' }]);
});

testLibrary('folders and notebooks', async ({ lib }) => {
  const f = await lib.createFolder('', 'Semester 1');
  const f2 = await lib.createFolder('', 'Semester 1');
  assert.strictEqual(f, 'Semester 1');
  assert.strictEqual(f2, 'Semester 1 (2)');
  const nb = await lib.createNotebook(f, { title: 'Halbleiter', paper: 'grid' });
  assert.strictEqual(nb, 'Semester 1/Halbleiter');
  const list = await lib.listFolder(f);
  assert.strictEqual(list.notebooks.length, 1);
  assert.strictEqual(list.notebooks[0].pageCount, 1);
  const root = await lib.listFolder('');
  assert.deepStrictEqual(root.folders.map((x) => x.name), ['Semester 1', 'Semester 1 (2)']);
  assert.strictEqual(root.notebooks.length, 0);

  // notebooks can't be created inside notebooks
  await assert.rejects(lib.createNotebook(nb, { title: 'x' }));
});

testLibrary('page data round trip, empty pages delete file, cleanup', async ({ lib, fs, pagePath, writeAt }) => {
  const nbRel = await lib.createNotebook('', { title: 'N' });
  const nb = await lib.readNotebook(nbRel);
  const id = nb.pages[0].id;
  const data = { strokes: [{ id: 's1', t: 'pen', c: '#000000', s: 2, p: [1, 2, 0.5, 3, 4, 0.5] }], texts: [] };
  await lib.writePage(nbRel, id, data);
  assert.deepStrictEqual(await lib.readPage(nbRel, id), { ...data, items: [] });
  assert.deepStrictEqual(await lib.listPageFiles(nbRel), [id]);
  await lib.writePage(nbRel, id, { strokes: [], texts: [] });
  assert.deepStrictEqual(await lib.listPageFiles(nbRel), []);

  await lib.writePage(nbRel, 'orphan1x', data);
  await lib.writePage(nbRel, id, data);
  // sync-conflict copies are never listed nor deleted
  const conflict1 = nbRel + '/pages/' + id + ' (1).json';
  const conflict2 = nbRel + '/pages/' + id + '-LAPTOP.json';
  await fs.writeAtomic(conflict1, '{}');
  await fs.writeAtomic(conflict2, '{}');
  // an orphan only counts once it is older than notebook.json (newer files may be arriving from sync)
  const old = new Date(Date.now() - 60000);
  await writeAt(pagePath(nbRel, 'orphan1x'), JSON.stringify(data), old);
  assert.deepStrictEqual(await lib.cleanupPages(nbRel), ['orphan1x']);
  assert.ok(await fs.stat(conflict1));
  assert.ok(await fs.stat(conflict2));
  assert.deepStrictEqual(await lib.listPageFiles(nbRel), [id]);
  assert.throws(() => pagePath(nbRel, '../evil'));
});

testLibrary('rejects paths outside the library and the root itself', async ({ lib }) => {
  await assert.rejects(lib.listFolder('../outside'));
  await assert.rejects(lib.listFolder('a/../../outside'));
  assert.ok(lib.isRoot('.') && lib.isRoot('a/..') && lib.isRoot(''));
  await assert.rejects(lib.remove('.'));
  await assert.rejects(lib.rename('a/..', 'x'));
  await assert.rejects(lib.move('.', 'a'));
  await assert.doesNotReject(lib.listFolder('a/b'));
});

testLibrary('rename, move, duplicate', async ({ lib }) => {
  const a = await lib.createFolder('', 'A');
  const b = await lib.createFolder('', 'B');
  const nbRel = await lib.createNotebook(a, { title: 'Notes' });
  const renamed = await lib.rename(nbRel, 'Better Notes');
  assert.strictEqual(renamed, 'A/Better Notes');
  assert.strictEqual((await lib.readNotebook(renamed)).title, 'Better Notes');
  const moved = await lib.move(renamed, b);
  assert.strictEqual(moved, 'B/Better Notes');
  await assert.rejects(lib.move(a, a));
  const dup = await lib.duplicateNotebook(moved);
  assert.strictEqual(dup, 'B/Better Notes copy');
  assert.notStrictEqual((await lib.readNotebook(dup)).id, (await lib.readNotebook(moved)).id);
  const all = await lib.listAllFolders();
  assert.deepStrictEqual(all.map((f) => f.path), ['', 'A', 'B']);
  const caseOnly = await lib.rename(moved, 'Better notes');
  assert.strictEqual(caseOnly, 'B/Better notes');
  assert.strictEqual((await lib.readNotebook(caseOnly)).title, 'Better notes');
  assert.deepStrictEqual((await lib.listFolder(b)).notebooks.map((n) => n.path).sort(), [dup, caseOnly]);
});

testLibrary('import pdf + library search', async ({ lib, fs, pdfSource }) => {
  const doc = await PDFDocument.create();
  doc.addPage([300, 400]);
  const pdf = await doc.save();
  const src = await pdfSource('document.pdf', pdf);
  const rel = await lib.importPdf('', src, 'Skript Halbleiter');
  const nb = await lib.readNotebook(rel);
  assert.strictEqual(nb.hasPdf, true);
  assert.strictEqual(nb.needsInit, true);
  assert.strictEqual(nb.sources.main.name, 'document.pdf');
  assert.deepStrictEqual(await fs.readFile(rel + '/source.pdf'), pdf);
  nb.needsInit = false;
  nb.pages = [{ id: 'pg1abcdef', kind: 'pdf', pdfPage: 1, w: 300, h: 400 }];
  await lib.writeNotebook(rel, nb);
  await lib.writeText(rel, { pages: { 1: 'Die Bandlücke von Silizium beträgt 1,12 eV.' } });
  await lib.writePage(rel, 'pg1abcdef', { strokes: [], texts: [{ id: 't', x: 0, y: 0, w: 100, fs: 12, c: '#000000', text: 'Prüfung am Freitag' }] });

  let res = await searchLibrary(lib, 'bandlucke');
  assert.strictEqual(res.length, 1);
  assert.strictEqual(res[0].hits[0].source, 'pdf');
  res = await searchLibrary(lib, 'PRÜFUNG');
  assert.strictEqual(res[0].hits[0].source, 'note');
  res = await searchLibrary(lib, 'skript');
  assert.ok(res[0].titleMatch);
  res = await searchLibrary(lib, 'nothing-here');
  assert.strictEqual(res.length, 0);
});

testLibrary('import a notebook copy from outside the library', async ({ lib, fs, notebookSource }) => {
  const files = {
    'notebook.json': JSON.stringify({ id: 'original', title: 'Original', pages: [{ id: 'abcdef' }] }),
    'pages/abcdef.json': '{"strokes":[1]}',
    'source.pdf': '%PDF-1.4 fixture',
  };
  const source = await notebookSource(files);
  const parent = await lib.createFolder('', 'Restored');
  const rel = await lib.importNotebookCopy(source, parent, 'Recovered');
  assert.strictEqual(rel, 'Restored/Recovered');
  const copy = await lib.readNotebook(rel);
  assert.notStrictEqual(copy.id, 'original');
  assert.strictEqual(copy.title, 'Recovered');
  assert.strictEqual(await fs.readText(rel + '/pages/abcdef.json'), files['pages/abcdef.json']);
  assert.strictEqual(await fs.readText(rel + '/source.pdf'), files['source.pdf']);
});

testLibrary('failed notebook import removes its partial copy', async ({ lib, fs, notebookSource }) => {
  const source = await notebookSource({ 'pages/abcdef.json': '{}' });
  await assert.rejects(lib.importNotebookCopy(source, '', 'Incomplete'), { code: 'ENOENT' });
  assert.strictEqual(await fs.stat('Incomplete'), null);
});

testLibrary('a failed case-only rename restores the original directory', async ({ lib, fs }) => {
  const rel = await lib.createNotebook('', { title: 'Notebook' });
  const rename = fs.rename;
  fs.rename = async (from, to) => {
    if (to === 'notebook') throw new Error('injected rename failure');
    await rename(from, to);
  };
  await assert.rejects(lib.rename(rel, 'notebook'), /injected rename failure/);
  assert.deepStrictEqual((await fs.list('')).map((e) => e.name), ['Notebook']);
  assert.strictEqual((await lib.readNotebook(rel)).title, 'Notebook');
});

test('search folding keeps indices aligned with the original text', () => {
  const { fold, searchNotebook } = require('../../../src/main/search');
  for (const s of ['Bandlücke Übung', 'ÄÖÜ ß café', 'Привет МИР', 'ﬁx']) assert.strictEqual(fold(s).length, s.length, s);
  const nb = { pages: [{ id: 'a', kind: 'pdf', pdfPage: 1 }] };
  const hits = searchNotebook(nb, { pages: { 1: 'Die   Bandlücke von\nSilizium' } }, {}, 'bandlucke');
  const sn = hits[0].snippet;
  const i = fold(sn).indexOf('bandlucke');
  assert.strictEqual(sn.slice(i, i + 9), 'Bandlücke');
});

test('search: a word made editable from the scan is found once (the old text under the patch is not a second hit)', () => {
  const { searchNotebook } = require('../../../src/main/search');
  const nb = { pages: [{ id: 'a', kind: 'pdf', pdfPage: 1 }, { id: 'b', kind: 'pdf', pdfPage: 2 }, { id: 'c', kind: 'pdf', pdfPage: 3 }] };
  const idx = { pages: { 1: 'Der Mieter zahlt die Kaution', 2: 'Kaution in Raten', 3: 'Die Kaution steht unten' } };
  const pages = {
    a: { texts: [{ text: 'Der Mieter zahlt die Kaution', sc: 1 }], items: [{ type: 'img', scan: 1 }] }, // made editable
    c: { texts: [{ text: 'Kaution prüfen' }], items: [{ type: 'img', scan: 1 }] }, // a typed note beside a small patch
    b: { texts: [{ text: 'Kaution nicht vergessen' }], items: [] }, // a normal note on a PDF page
  };
  const hits = searchNotebook(nb, idx, pages, 'kaution');
  assert.deepStrictEqual(hits.map((h) => `${h.pageId}:${h.source}`), ['a:note', 'b:pdf', 'b:note', 'c:pdf', 'c:note']);
});
