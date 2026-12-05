'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { notText } = require('../../../src/shared/ink-junk');

const line = (pts) => ({ p: pts.flatMap(([x, y]) => [x, y, 0.5]) });
const zigzag = line([[0, 100], [300, 0], [20, 110], [320, 10], [40, 120], [340, 20], [60, 130]]);
const box = line([[0, 0], [200, 0], [200, 200], [0, 200], [2, 4]]);
const word = line([[0, 50], [10, 20], [20, 50], [30, 20], [40, 50], [60, 30], [80, 50]]);

test('live ink: a scribble that comes back as loose letters and dots is not text', () => {
  assert.strictEqual(notText([zigzag], 'a . ly d e m'), true);
  assert.strictEqual(notText([zigzag], 'a . ly d e'), true);
  assert.strictEqual(notText([zigzag], 'l l i l'), true);
});

test('live ink: a box or circle read as one sign is not text; a shape from draw-and-hold never', () => {
  assert.strictEqual(notText([box], 'D'), true);
  assert.strictEqual(notText([box], '口'), true);
  assert.strictEqual(notText([{ ...box, sh: 1 }], 'Box'), true);
  assert.strictEqual(notText([zigzag], ''), true);
});

test('live ink: real words stay text, also short ones and Russian one-letter words', () => {
  assert.strictEqual(notText([word], 'hello my friend'), false);
  assert.strictEqual(notText([word], 'Ich hasse dich'), false);
  assert.strictEqual(notText([word], 'я и ты'), false);
  assert.strictEqual(notText([word], 'U = R · I'), false);
  assert.strictEqual(notText([word], 'a'), false);
  assert.strictEqual(notText([word, word], 'o'), false);
});
