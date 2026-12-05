'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { FONTS, fontFile, addUserFonts, userFontId } = require('../../../src/shared/fonts');

test('own fonts: added with a stable id, used on screen and in the export, replaced on refresh', () => {
  const ids = addUserFonts(['Lecture Sans.ttf', 'bad/../x.ttf', 'notes.otf', 'readme.txt']);
  assert.strictEqual(ids.length, 2);
  const id = userFontId('Lecture Sans.ttf');
  assert.strictEqual(id, ids[0]);
  assert.strictEqual(userFontId('lecture sans.TTF'.replace('.TTF', '.ttf')), id, 'the same file name gives the same id');
  assert.deepStrictEqual({ label: FONTS[id].label, kind: FONTS[id].kind }, { label: 'Lecture Sans', kind: 'user' });
  // one file: bold / italic are synthesised in the export
  assert.deepStrictEqual(fontFile(id, true, false), { file: 'user:Lecture Sans.ttf', synthBold: true, synthItalic: false, subset: false });
  addUserFonts(['notes.otf']);
  assert.strictEqual(FONTS[id], undefined, 'a removed font is gone');
  assert.ok(FONTS[userFontId('notes.otf')]);
  addUserFonts([]);
});
