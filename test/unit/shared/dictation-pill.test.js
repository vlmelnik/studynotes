'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { HOLD_MS, timerText, meter, dictateAction, createHoldTracker, createSendLatch } = require('../../../src/shared/dictation-pill');

test('the timer is m:ss', () => {
  assert.strictEqual(timerText(0), '0:00');
  assert.strictEqual(timerText(999), '0:00');
  assert.strictEqual(timerText(1000), '0:01');
  assert.strictEqual(timerText(65_400), '1:05');
  assert.strictEqual(timerText(300_000), '5:00');
  assert.strictEqual(timerText(-5), '0:00');
  assert.strictEqual(timerText(NaN), '0:00');
});

test('the meter keeps the level between 0 and 1', () => {
  assert.strictEqual(meter(0), 0);
  assert.ok(Math.abs(meter(0.05) - 0.6) < 1e-9);
  assert.strictEqual(meter(5), 1);
  assert.strictEqual(meter(undefined), 0);
});

test('the dictation key: where the caret is wins; selected objects still duplicate', () => {
  const dup = { duplicateKey: true };
  assert.strictEqual(dictateAction({ ...dup, target: 'chat', selected: true }), 'chat');
  assert.strictEqual(dictateAction({ ...dup, target: 'note', selected: true, chatVisible: true }), 'note');
  assert.strictEqual(dictateAction({ ...dup, selected: true, chatVisible: true }), 'duplicate');
  assert.strictEqual(dictateAction({ ...dup, chatVisible: true }), 'chat');
  assert.strictEqual(dictateAction({ ...dup }), 'none');
  // another key than the duplicate one: nothing to duplicate, so the chat gets it
  assert.strictEqual(dictateAction({ selected: true, chatVisible: true }), 'chat');
  assert.strictEqual(dictateAction({ selected: true }), 'none');
});

test('tap starts, the next tap stops', () => {
  const k = createHoldTracker();
  assert.strictEqual(k.press(0, false), 'start');
  assert.strictEqual(k.release(120), null, 'a quick release leaves it recording');
  assert.strictEqual(k.press(5000, true), 'stop');
  assert.strictEqual(k.release(5090), null, 'the release after the stopping press does nothing');
  assert.strictEqual(k.press(9000, false), 'start');
});

test('hold records while the key is down', () => {
  const k = createHoldTracker();
  assert.strictEqual(k.press(0, false), 'start');
  assert.strictEqual(k.release(HOLD_MS - 1), null);
  assert.strictEqual(k.press(1000, true), 'stop');
  k.release(1100);
  assert.strictEqual(k.press(2000, false), 'start');
  assert.strictEqual(k.release(2000 + HOLD_MS), 'stop');
  assert.strictEqual(k.release(3000), null, 'a second release has nothing to end');
});

test('key repeat does not retrigger', () => {
  const k = createHoldTracker();
  assert.strictEqual(k.press(0, false), 'start');
  for (let t = 500; t < 3000; t += 30) assert.strictEqual(k.press(t, true), null);
  assert.strictEqual(k.release(3000), 'stop');
});

test('losing the focus while the key is down ends a recording this press began', () => {
  const k = createHoldTracker();
  assert.strictEqual(k.blur(), null, 'nothing is down');
  k.press(0, false);
  assert.strictEqual(k.blur(), 'stop');
  assert.strictEqual(k.release(900), null);
  // a stopping press does not stop again
  k.press(1000, true);
  assert.strictEqual(k.blur(), null);
});

test('Send while recording sends once, after the text is in', () => {
  const s = createSendLatch();
  assert.strictEqual(s.ask(), true);
  assert.strictEqual(s.ask(), false, 'a second Enter or click is ignored');
  assert.strictEqual(s.settle(true), true);
  assert.strictEqual(s.settle(true), false, 'only once');
});

test('Send while recording sends nothing when there is nothing to send or the user cancels', () => {
  const s = createSendLatch();
  s.ask();
  assert.strictEqual(s.settle(false), false, 'no text and an empty box');
  s.ask();
  s.cancel();
  assert.strictEqual(s.settle(true), false, 'cancelled meanwhile');
  assert.strictEqual(s.settle(true), false, 'not asked');
  assert.strictEqual(s.ask(), true, 'it can be asked again later');
});
