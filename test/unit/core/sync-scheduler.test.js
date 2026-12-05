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
