'use strict';
// Notebooks written by this version must not be damaged by 1.8.0, the last
// public release (AGENTS.md: data compatibility). test/fixtures/v1.8.0 holds
// 1.8.0's pure reading code (git show v1.8.0:src/shared/…), unchanged.
// Every new marker must degrade there: formula → its $…$ text, heading → its
// text, own font → the default font, new stroke / box fields → kept untouched.
const test = require('node:test');
const assert = require('node:assert');
const old = {
  format: require('../../fixtures/v1.8.0/format'),
  rich: require('../../fixtures/v1.8.0/richtext'),
  fonts: require('../../fixtures/v1.8.0/fonts'),
};
const now = require('../../../src/shared/format');

// a page as this version writes it, with every marker added since 1.8.0
const page = () => ({
  strokes: [{ id: 's1', t: 'pen', c: '#000', s: 2, sp: 1, p: [10, 10, 0.4, 20, 12, 0.6, 30, 15, 0.5] }],
  texts: [
    { id: 't1', x: 10, y: 10, w: 300, fs: 15, ff: 'u-1abc2', text: 'Power $P_1 = UI$ here',
      html: '<div>Power <span data-x="rich-paste:math" data-v="P_1 = UI">$P_1 = UI$</span> here</div>' },
    { id: 't2', x: 10, y: 60, w: 300, fs: 15, text: 'Tenses', html: '<div><span data-heading="1" data-fs="24"><b>Tenses</b></span></div>' },
    { id: 't3', x: 10, y: 120, w: 300, fs: 15, text: 'Tenses ........ 3', contents: 'c1', contentsLink: { pageId: 'p3', textId: 't2' } },
  ],
  items: [],
});

test('1.8.0 keeps every field of a page written now (nothing dropped on load or save)', () => {
  const written = JSON.parse(JSON.stringify(page()));
  const read = old.format.migratePage(JSON.parse(JSON.stringify(written)));
  assert.deepStrictEqual(read, written);
});

test('1.8.0 reads the text of new markers: formula as $…$, heading as its words', () => {
  const text = (html) => old.rich.parseRich(html).map((para) => para.map((run) => run.t).join('')).join(' ');
  const [t1, t2] = page().texts;
  assert.match(text(t1.html), /Power \$P_1 = UI\$ here/);
  assert.match(text(t2.html), /Tenses/);
});

test('1.8.0 shows an own font as its default font (the file is not there)', () => {
  const f = old.fonts.fontFile('u-1abc2', false, false);
  assert.strictEqual(f.file, old.fonts.fontFile(old.fonts.DEFAULT_FONT, false, false).file);
});

test('the notebook format version is still the one 1.8.0 knows (no "made by a newer version" warning)', () => {
  // If this fails, NOTEBOOK_VERSION was raised: add a migration AND decide what 1.8.0 users see.
  assert.strictEqual(now.NOTEBOOK_VERSION, old.format.NOTEBOOK_VERSION);
  const nb = old.format.migrateNotebook({ version: now.NOTEBOOK_VERSION, kind: 'notebook', pages: [] });
  assert.strictEqual(nb.newerVersion, undefined);
});
