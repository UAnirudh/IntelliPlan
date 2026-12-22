const test = require('node:test');
const assert = require('node:assert/strict');
const watchOwner = require('../src/overlay-owner');

const flush = () => new Promise(res => setImmediate(res));

test('revoke and stale promises', async t => {
  let calls = 0;
  const onChange = (val) => { calls++; };

  const { refresh, stop } = watchOwner({ fetchAccess: async () => ({ status: 204 }), onChange });

  t.after(stop);
  // Test stale/out-of-order: Trigger multiple refreshes
  // The logic must ensure only the latest promise's result triggers onChange
  const p1 = refresh();
  const p2 = refresh();

  await Promise.all([p1, p2]);
  await flush();
  assert.strictEqual(calls, 1, 'Only the latest promise should trigger onChange');

  // Test revoke/stop
  stop();
  await refresh();
  await flush();
  assert.strictEqual(calls, 1, 'No calls after stop');
});


test('late approval cannot reopen a revoked bar', async t => {
  const statuses = [];
  const pending = [];
  const watch = watchOwner({
    fetchAccess: () => new Promise((resolve, reject) => pending.push({resolve, reject})),
    onChange: status => statuses.push(status),
  });
  t.after(watch.stop);
  watch.refresh();
  pending[1].resolve({status: 404});
  await flush();
  pending[0].resolve({status: 204});
  await flush();
  assert.deepEqual(statuses, [false]);
  watch.refresh();
  pending[2].resolve({status: 204});
  await flush();
  watch.refresh();
  pending[3].reject(new Error('offline'));
  await flush();
  assert.deepEqual(statuses, [false, true, false]);
});
