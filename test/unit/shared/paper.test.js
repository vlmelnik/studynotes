'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { paperGeometry, PAPERS } = require('../../../src/shared/paper');

test('every paper template produces finite geometry', () => {
  for (const [k] of PAPERS) {
    const g = paperGeometry(k, 595, 842);
    for (const l of g.lines) assert.ok(l.slice(0, 4).every(Number.isFinite), k);
    for (const d of g.dots) assert.ok(d.slice(0, 2).every(Number.isFinite), k);
  }
  assert.ok(paperGeometry('board', 0, 0, [-100, -100, 100, 100]).dots.length > 0);
});

test('exportDark: the pages the PDF export draws on dark paper', () => {
  const { exportDark } = require('../../../src/shared/paper');
  assert.equal(exportDark({ kind: 'paper', pc: 'dark' }), true);
  assert.equal(exportDark({ pc: 'dark' }), true);
  assert.equal(exportDark({ kind: 'paper', pc: 'cream' }), false);
  assert.equal(exportDark({ kind: 'paper' }), false);
  assert.equal(exportDark({ kind: 'pdf', pc: 'dark' }), false);
  assert.equal(exportDark({ kind: 'board', pc: 'dark' }), false);
  assert.equal(exportDark(null), false);
});

test('cellInk: the colour a table cell is drawn in (screen, PDF text and formula pictures agree)', () => {
  const { cellInk, tableInk } = require('../../../src/shared/paper');
  // light paper: the table's colour, black by default; the cell's own colour wins
  assert.equal(tableInk(undefined, false), '#1c1c1e');
  assert.equal(tableInk('#336699', false), '#336699');
  assert.equal(cellInk({}, {}, false), '#1c1c1e');
  assert.equal(cellInk({}, { c: '#336699' }, false), '#336699');
  assert.equal(cellInk({ c: '#d62828' }, { c: '#336699' }, false), '#d62828');
  assert.equal(cellInk({ c: '#000000' }, {}, false), '#000000');
  // dark paper: black text turns light, other colours stay
  assert.equal(tableInk(undefined, true), '#e6e7ea');
  assert.equal(tableInk('#1c1c1e', true), '#e6e7ea');
  assert.equal(cellInk({}, {}, true), '#e6e7ea');
  assert.equal(cellInk({}, { c: '#336699' }, true), '#e6e7ea'); // (a dark blue is dark)
  assert.equal(cellInk({}, { c: '#ffd166' }, true), '#ffd166');
  assert.equal(cellInk({ c: '#000000' }, {}, true), '#e6e7ea');
  assert.equal(cellInk({ c: '#ff8080' }, { c: '#ffd166' }, true), '#ff8080');
});
