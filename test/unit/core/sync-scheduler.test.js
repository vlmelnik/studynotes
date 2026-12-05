'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SyncScheduler } = require('../../../src/core/sync-scheduler');

test('a sync requested during a failed pass runs next with the latest options', async () => {
  const scheduler = new SyncScheduler();
  const calls = [];
  let rejectFirst;
  scheduler._sync = async (opts) => {
    calls.push(opts);
    if (calls.length === 1) await new Promise((resolve, reject) => { rejectFirst = reject; });
    return opts;
  };
  const first = scheduler.sync({ publish: true });
  const queued = scheduler.sync({ publish: true });
  assert.equal(scheduler.sync({ publish: false }), queued);
  assert.equal(scheduler.running, first);
  assert.deepEqual(calls, [{ publish: true }]);
  rejectFirst(new Error('offline'));
  await assert.rejects(first, /offline/);
  assert.deepEqual(await queued, { publish: false });
  assert.deepEqual(calls, [{ publish: true }, { publish: false }]);
  assert.equal(scheduler.running, null);
});

test('a sync requested as a pass finishes joins the queued pass', async () => {
  const scheduler = new SyncScheduler();
  const calls = [];
  let finishFirst;
  const pending = new Promise((resolve) => { finishFirst = resolve; });
  scheduler._sync = (opts) => {
    calls.push(opts);
    return calls.length === 1 ? pending : Promise.resolve(opts);
  };
  const first = scheduler.sync({ publish: true });
  const queued = scheduler.sync({ publish: true });
  const duringHandoff = pending.then(() => {
    assert.equal(scheduler.sync({ publish: false }), queued);
  });
  finishFirst();
  await duringHandoff;
  await first;
  assert.deepEqual(await queued, { publish: false });
  assert.deepEqual(calls, [{ publish: true }, { publish: false }]);
  assert.equal(scheduler.running, null);
});

const intervalMs = 15 * 60 * 1000;

test('automatic sync starts after five seconds and repeats every fifteen minutes', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const scheduler = new SyncScheduler();
  const tick = t.mock.fn();
  scheduler.startTimer(tick);
  t.mock.timers.tick(4999);
  assert.equal(tick.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(tick.mock.callCount(), 1);
  t.mock.timers.tick(intervalMs - 5000);
  assert.equal(tick.mock.callCount(), 2);
});

test('restarting automatic sync replaces both timers', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const scheduler = new SyncScheduler();
  const oldTick = t.mock.fn();
  const newTick = t.mock.fn();
  scheduler.startTimer(oldTick);
  t.mock.timers.tick(1000);
  scheduler.startTimer(newTick);
  t.mock.timers.tick(intervalMs);
  assert.equal(oldTick.mock.callCount(), 0);
  assert.equal(newTick.mock.callCount(), 2);
});

test('stopping automatic sync clears both timers and their handles', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const scheduler = new SyncScheduler();
  const tick = t.mock.fn();
  scheduler.startTimer(tick);
  scheduler.stopTimer();
  t.mock.timers.tick(intervalMs);
  assert.equal(tick.mock.callCount(), 0);
  assert.equal(scheduler.timer, null);
  assert.equal(scheduler._first, null);
});
