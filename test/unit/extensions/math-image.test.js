'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', '..', '..', 'src', 'extensions', 'rich-paste', 'math-image.js')).href);

test('formulaBox: height from the struts, width from the bases, baseline from the marker, in page units', async () => {
  const { formulaBox } = await load();
  // rendered at 4 px per page unit; two bases (KaTeX splits a formula at relations)
  const scale = 4;
  const box = formulaBox({
    struts: [{ left: 10, right: 10, top: 20, bottom: 60 }, { left: 50, right: 50, top: 30, bottom: 64 }],
    bases: [{ left: 10, right: 48, top: 0, bottom: 90 }, { left: 48, right: 90, top: 0, bottom: 90 }],
    baseline: 52, scale, pad: 0.5,
  });
  // pad 0.5 page units = 2 px on every side
  assert.deepEqual(box.px, { left: 8, top: 18, width: 84, height: 48 });
  assert.equal(box.width, 21);
  assert.equal(box.height, 12);
  assert.equal(box.baseline, (52 - 18) / 4);
  assert.equal(box.pad, 0.5);
});

test('formulaBox rounds the picture up to whole pixels and keeps the baseline inside it', async () => {
  const { formulaBox } = await load();
  const box = formulaBox({
    struts: [{ left: 0, right: 0, top: 0.3, bottom: 10.1 }],
    bases: [{ left: 0.2, right: 15.5, top: 0, bottom: 20 }],
    baseline: 8, scale: 2, pad: 0,
  });
  assert.equal(box.px.width, 16);
  assert.equal(box.px.height, 10);
  assert.equal(box.width, 8);
  assert.equal(box.height, 5);
  assert.ok(box.baseline > 0 && box.baseline < box.height);
});
