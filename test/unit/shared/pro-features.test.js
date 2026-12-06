'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { PRO_FEATURES, proFeature } = require('../../../src/shared/pro-features');
const { words } = require('../../../src/shared/i18n-ru');

test('Pro features: unique ids, a name and a line each, all in Russian too', () => {
  const ids = PRO_FEATURES.map((f) => f.id);
  assert.deepStrictEqual([...new Set(ids)], ids);
  for (const id of ['ai', 'dictation', 'liveInk', 'editableScans', 'bgRemove']) assert.ok(proFeature(id), id);
  assert.strictEqual(proFeature('ocr'), null);
  assert.strictEqual(proFeature('pen'), null);
  for (const f of PRO_FEATURES) {
    assert.ok(f.name && f.what, f.id);
    assert.ok(words[f.name], `RU: ${f.name}`);
    assert.ok(words[f.what], `RU: ${f.what}`);
  }
});

test('every Pro feature has a distinct icon id', () => {
  const icons = PRO_FEATURES.map((f) => f.icon);
  for (const id of icons) assert.match(id, /^[a-z][a-zA-Z]*$/);
  assert.strictEqual(new Set(icons).size, PRO_FEATURES.length);
});
