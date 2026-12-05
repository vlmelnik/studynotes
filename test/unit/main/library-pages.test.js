'use strict';
const assert = require('node:assert');
const testLibrary = require('./library-fixture');

testLibrary('cleanupPages keeps page files newer than notebook.json (just arrived from the other PC)', async ({ lib, fs, writeAt }) => {
  await fs.writeAtomic('N/notebook.json', '{"id":"n","title":"N","pages":[{"id":"aaaaaa","kind":"paper","w":10,"h":10}]}');
  await fs.writeAtomic('N/pages/aaaaaa.json', '{}');
  await writeAt('N/pages/oldorph.json', '{}', new Date(Date.now() - 60000));
  await writeAt('N/pages/newpage.json', '{}', new Date(Date.now() + 30000)); // newer than notebook.json
  const removed = await lib.cleanupPages('N');
  assert.deepStrictEqual(removed, ['oldorph']);
  assert.ok(await fs.stat('N/pages/newpage.json'));
});

testLibrary('opening/closing a notebook (only the view changes) does not rewrite notebook.json', async ({ lib, fs }) => {
  const rel = await lib.createNotebook('', { title: 'N' });
  const file = rel + '/notebook.json';
  const nb = await lib.readNotebook(rel);
  await lib.writeNotebook(rel, nb);
  const t0 = (await fs.stat(file)).mtimeMs;
  const md0 = await fs.readText(file);
  await new Promise((r) => setTimeout(r, 30));
  nb.view = { page: 3, y: 120, zoom: 1.4 };
  await lib.writeNotebook(rel, { ...nb });
  assert.strictEqual((await fs.stat(file)).mtimeMs, t0);
  assert.strictEqual(await fs.readText(file), md0);
  assert.ok(!JSON.parse(md0).view);
  const back = await lib.readNotebook(rel);
  assert.deepStrictEqual(back.view, { page: 3, y: 120, zoom: 1.4 });
  // a real change is written
  await lib.writeNotebook(rel, { ...back, title: 'N2' });
  assert.strictEqual(JSON.parse(await fs.readText(file)).title, 'N2');
  // file changed by someone else (sync): the cache is not trusted
  const other = JSON.parse(await fs.readText(file));
  other.title = 'From laptop';
  await new Promise((r) => setTimeout(r, 30));
  await fs.writeAtomic(file, JSON.stringify(other));
  await lib.writeNotebook(rel, { ...back, title: 'N2' });
  assert.strictEqual(JSON.parse(await fs.readText(file)).title, 'N2');
});
