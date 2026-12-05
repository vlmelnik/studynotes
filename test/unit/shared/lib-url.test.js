'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { encodeRel, desktopLibUrl, libUrl, setLibUrlResolver } = require('../../../src/shared/lib-url');

// Mirror of the previous inline URL builders across src/renderer/*.js so tests
// lock in byte-for-byte parity on desktop.
const legacyEncodeRel = (rel) => rel.split('/').map(encodeURIComponent).join('/');
const legacyPdfUrl = (rel, file) => `sn://lib/${legacyEncodeRel(rel)}/${file.split('/').map(encodeURIComponent).join('/')}`;
const legacyCoverUrl = (rel, v) => `sn://lib/${legacyEncodeRel(rel)}/cover.png?v=${v}`;
const legacyFontUrl = (file) => `sn://lib/.fonts/${encodeURIComponent(file)}`;

test.afterEach(() => {
  setLibUrlResolver(null);
});

test('desktopLibUrl matches previous encoding for plain and nested paths', () => {
  assert.equal(desktopLibUrl('Physics', 'assets/a1b2c3.png'), 'sn://lib/Physics/assets/a1b2c3.png');
  assert.equal(desktopLibUrl('Semester 1/Physics/Mechanics', 'source.pdf'), legacyPdfUrl('Semester 1/Physics/Mechanics', 'source.pdf'));
  assert.equal(desktopLibUrl('Semester 1/Physics/Mechanics', 'sources/s1.pdf'), legacyPdfUrl('Semester 1/Physics/Mechanics', 'sources/s1.pdf'));
  assert.equal(desktopLibUrl('Semester 1/Physics', 'cover.png', { v: 1700000000123 }), legacyCoverUrl('Semester 1/Physics', 1700000000123));
  assert.equal(desktopLibUrl('.fonts', 'My Font.ttf'), legacyFontUrl('My Font.ttf'));
});

test('desktopLibUrl encodes spaces, #, %, Cyrillic letters and nested folders', () => {
  const cases = [
    ['Notes with spaces', 'source.pdf'],
    ['Lab #1/50% done', 'assets/pic #2 100%.png'],
    ['Физика/Конспект #3 (100%)', 'sources/глава 1 #a 50%.pdf'],
    ['Folder A/Sub #2/Заметки %1', 'cover.png'],
  ];
  for (const [rel, file] of cases) {
    assert.equal(desktopLibUrl(rel, file), legacyPdfUrl(rel, file), `${rel} :: ${file}`);
  }
  assert.equal(
    desktopLibUrl('Физика/Конспект #3 (100%)', 'assets/pic #2 50%.png'),
    'sn://lib/%D0%A4%D0%B8%D0%B7%D0%B8%D0%BA%D0%B0/%D0%9A%D0%BE%D0%BD%D1%81%D0%BF%D0%B5%D0%BA%D1%82%20%233%20(100%25)/assets/pic%20%232%2050%25.png'
  );
  assert.equal(
    desktopLibUrl('Физика/Конспект #3', 'cover.png', { v: 42 }),
    legacyCoverUrl('Физика/Конспект #3', 42)
  );
  assert.equal(
    desktopLibUrl('.fonts', 'Шрифт #1 100%.ttf'),
    legacyFontUrl('Шрифт #1 100%.ttf')
  );
});

test('desktopLibUrl handles empty rel and query option cleanly', () => {
  assert.equal(encodeRel('a/b c'), 'a/b%20c');
  assert.equal(desktopLibUrl('', '.fonts/Font #1.ttf'), 'sn://lib/.fonts/Font%20%231.ttf');
  assert.equal(desktopLibUrl('Book', 'cover.png', { query: 'v=99' }), 'sn://lib/Book/cover.png?v=99');
  assert.equal(desktopLibUrl('Book', 'cover.png', { query: '?v=99' }), 'sn://lib/Book/cover.png?v=99');
});

test('libUrl delegates to desktopLibUrl by default and supports a platform hook', () => {
  assert.equal(libUrl('Folder #1/Note', 'source.pdf'), desktopLibUrl('Folder #1/Note', 'source.pdf'));

  const calls = [];
  setLibUrlResolver((rel, file, opts) => {
    calls.push([rel, file, opts]);
    return `blob:https://appassets.androidplatform.net/${encodeRel(rel)}/${encodeRel(file)}`;
  });
  assert.equal(
    libUrl('Folder #1/Note', 'cover.png', { v: 7 }),
    'blob:https://appassets.androidplatform.net/Folder%20%231/Note/cover.png'
  );
  assert.deepEqual(calls, [['Folder #1/Note', 'cover.png', { v: 7 }]]);

  // Resetting restores desktop behaviour.
  setLibUrlResolver(null);
  assert.equal(libUrl('Folder #1/Note', 'cover.png', { v: 7 }), legacyCoverUrl('Folder #1/Note', 7));

  assert.throws(() => setLibUrlResolver('not-a-function'), TypeError);
});
