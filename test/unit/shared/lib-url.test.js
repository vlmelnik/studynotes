'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { encodeRel, desktopLibUrl, libUrl, setLibUrlResolver } = require('../../../src/shared/lib-url');

// Exact copies of the original inline URL expressions from main across every
// renderer call site so tests lock in byte-for-byte parity on desktop.
const origEncodeRel = (rel) => rel.split('/').map(encodeURIComponent).join('/');
// src/renderer/editor-objects.js: assetUrl(src)
const origEditorAssetUrl = (rel, src) => `sn://lib/${origEncodeRel(rel)}/${src}`;
// src/renderer/editor-objects.js: cross-notebook paste
const origEditorPasteAssetUrl = (rel, src) => `sn://lib/${origEncodeRel(rel)}/${src}`;
// src/renderer/library-view.js: notebook cover image
const origCoverUrl = (rel, cover) => `sn://lib/${origEncodeRel(rel)}/cover.png?v=${cover}`;
// src/renderer/pdfdoc.js: PdfDoc.open
const origPdfUrl = (rel, file) => `sn://lib/${origEncodeRel(rel)}/${file.split('/').map(encodeURIComponent).join('/')}`;
// src/renderer/user-fonts.js: showUserFonts
const origFontUrl = (f) => `sn://lib/.fonts/${encodeURIComponent(f)}`;

test.afterEach(() => {
  setLibUrlResolver(null);
});

test('desktopLibUrl matches every original main call site on plain and tricky inputs', () => {
  const trickyRels = [
    'Physics',
    'Notes with spaces',
    'Semester 1/Physics/Mechanics',
    'Lab #1/50% done',
    'Nested/%61/dir #2/100%',
    'Физика/Конспект #3 (100%)',
    'Folder A/Sub #2/Заметки %1/%61',
  ];

  // 1 & 2. editor-objects.js (assetUrl & cross-notebook paste): must NOT re-encode % in asset path
  const trickyAssets = [
    'assets/a1b2c3.png',
    'assets/%61bc.png',
    'assets/pic #2 50%.png',
    'assets/картинка #1 %61 100%.png',
    'assets/sub dir/img %20 #3.jpg',
  ];
  for (const rel of trickyRels) {
    for (const src of trickyAssets) {
      assert.equal(desktopLibUrl(rel, src, { rawFile: true }), origEditorAssetUrl(rel, src), `assetUrl: ${rel} :: ${src}`);
      assert.equal(desktopLibUrl(rel, src, { rawFile: true }), origEditorPasteAssetUrl(rel, src), `paste: ${rel} :: ${src}`);
    }
  }
  // Explicitly lock in the %61 case: assets/%61bc.png must NOT become assets/%2561bc.png.
  assert.equal(desktopLibUrl('Lab #1/50% done', 'assets/%61bc.png', { rawFile: true }), 'sn://lib/Lab%20%231/50%25%20done/assets/%61bc.png');

  // 3. library-view.js (cover.png?v=...)
  for (const rel of trickyRels) {
    for (const v of [1700000000123, 42]) {
      assert.equal(desktopLibUrl(rel, 'cover.png', { v }), origCoverUrl(rel, v), `cover: ${rel} :: ${v}`);
    }
  }

  // 4. pdfdoc.js (source.pdf & nested sources/*.pdf): DOES encode each segment of file
  const trickyPdfs = [
    'source.pdf',
    'sources/s1.pdf',
    'sources/глава 1 #a 50%.pdf',
    'sources/doc %61 #2 (100%).pdf',
    'sources/nested folder/file % #1.pdf',
  ];
  for (const rel of trickyRels) {
    for (const file of trickyPdfs) {
      assert.equal(desktopLibUrl(rel, file), origPdfUrl(rel, file), `pdf: ${rel} :: ${file}`);
    }
  }

  // 5. user-fonts.js (.fonts/<file>)
  const trickyFonts = [
    'My Font.ttf',
    'Font %61 #1 100%.otf',
    'Шрифт #1 100% %61.ttf',
  ];
  for (const f of trickyFonts) {
    assert.equal(desktopLibUrl('.fonts', f), origFontUrl(f), `font: ${f}`);
  }
});

test('desktopLibUrl handles empty rel and query option cleanly', () => {
  assert.equal(encodeRel('a/b c'), 'a/b%20c');
  assert.equal(desktopLibUrl('', '.fonts/Font #1.ttf'), 'sn://lib/.fonts/Font%20%231.ttf');
  assert.equal(desktopLibUrl('Book', 'cover.png', { query: 'v=99' }), 'sn://lib/Book/cover.png?v=99');
  assert.equal(desktopLibUrl('Book', 'cover.png', { query: '?v=99' }), 'sn://lib/Book/cover.png?v=99');
});

test('libUrl delegates to desktopLibUrl by default and supports a platform hook', () => {
  assert.equal(libUrl('Folder #1/Note', 'source.pdf'), desktopLibUrl('Folder #1/Note', 'source.pdf'));
  assert.equal(libUrl('Folder #1/Note', 'assets/%61bc.png', { rawFile: true }), origEditorAssetUrl('Folder #1/Note', 'assets/%61bc.png'));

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
  assert.equal(libUrl('Folder #1/Note', 'cover.png', { v: 7 }), origCoverUrl('Folder #1/Note', 7));

  assert.throws(() => setLibUrlResolver('not-a-function'), TypeError);
});
