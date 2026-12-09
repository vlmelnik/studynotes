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

test('formulaBox grows the margin by the real ink overhang, the layout box does not change', async () => {
  const { formulaBox } = await load();
  const args = { struts: [{ left: 0, right: 0, top: 0, bottom: 40 }], bases: [{ left: 0, right: 80, top: 0, bottom: 40 }], baseline: 30, scale: 4 };
  const plain = formulaBox(args);
  assert.equal(plain.pad, 0.5);
  // ink 6 px (1.5 units) beyond the right edge, 2 px above the top: the margin follows the worst side
  const over = formulaBox({ ...args, ink: { left: 1, right: 86, top: -2, bottom: 38 } });
  assert.equal(over.pad, 0.5 + 6 / 4);
  const p = over.pad * 4;
  assert.equal(over.px.left, -p);
  assert.equal(over.px.top, -p);
  assert.ok(over.px.left + over.px.width >= 86 + 2, 'the ink keeps a clear margin on the right');
  assert.equal(over.width - 2 * over.pad, plain.width - 2 * plain.pad, 'the layout size does not depend on the margin');
  assert.equal(over.height - 2 * over.pad, plain.height - 2 * plain.pad);
  assert.ok(Math.abs(over.baseline - over.pad - (plain.baseline - plain.pad)) < 1e-9, 'the baseline keeps its place relative to the layout box');
  // ink inside the layout box changes nothing
  assert.deepEqual(formulaBox({ ...args, ink: { left: 3, right: 70, top: 4, bottom: 36 } }), plain);
});
