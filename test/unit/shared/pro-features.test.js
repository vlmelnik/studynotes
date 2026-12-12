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

test('Free vs Pro rows: only what the platform has', () => {
  const { FREE_FEATURES, compareRows } = require('../../../src/shared/pro-features');
  const { desktopCapabilities, webCapabilities, androidCapabilities } = require('../../../src/shared/capabilities');
  const desktop = compareRows({ platform: 'win32', capabilities: desktopCapabilities('win32') });
  assert.deepStrictEqual(desktop.pro.map((f) => f.id), PRO_FEATURES.map((f) => f.id));
  assert.deepStrictEqual(desktop.free, FREE_FEATURES);
  for (const [platform, capabilities] of [['web', webCapabilities()], ['android', androidCapabilities()]]) {
    const rows = compareRows({ platform, capabilities });
    // Only background removal runs there: no AI service, no dictation model, no Claude app.
    assert.deepStrictEqual(rows.pro.map((f) => f.id), ['bgRemove'], platform);
    assert.ok(rows.free.length >= 3 && rows.free.every((f) => !f.cap && !f.desktopOnly), platform);
  }
});

test('free rows are in Russian too and name no Pro feature', () => {
  const { FREE_FEATURES } = require('../../../src/shared/pro-features');
  const pro = new Set(PRO_FEATURES.map((f) => f.name));
  for (const f of FREE_FEATURES) {
    assert.ok(!pro.has(f.name), f.name);
    assert.ok(words[f.name], `RU: ${f.name}`);
  }
});
