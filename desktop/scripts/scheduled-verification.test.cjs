'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyScheduledStart } = require('../src/scheduled-verification');
const good = { session: { id: 42, state: 'running' } };
const offline = { error: 'offline', retryVerification: true };

test('a second failure ends verification', async () => {
  let reads = 0;
  const read = async () => { reads++; return offline; };
  const result = await verifyScheduledStart(42, read, () => true, new AbortController().signal, async () => {});
  assert.equal(result, null);
  assert.equal(reads, 2);
});

test('retry success after offline', async () => {
  let reads = 0;
  let firstCall = true;
  const read = async () => {
    reads++;
    if (firstCall) {
      firstCall = false;
      return offline;
    }
    return good;
  };
  const result = await verifyScheduledStart(42, read, () => true, new AbortController().signal, async () => {});
  assert.equal(result, good.session);
  assert.equal(reads, 2);
});

test('abort while waiting', async () => {
  let reads = 0;
  const read = async () => {
    reads++;
    return offline;
  };
  const controller = new AbortController();
  const result = await verifyScheduledStart(42, read, () => true, controller.signal, async () => {
    controller.abort();
  });
  assert.equal(result, null);
  assert.equal(reads, 1);
});

test('validity becomes false inside read', async () => {
  let reads = 0;
  let isValid = true;
  const read = async () => {
    reads++;
    isValid = false;
    return good;
  };
  const result = await verifyScheduledStart(42, read, () => isValid, new AbortController().signal, async () => {});
  assert.equal(result, null);
  assert.equal(reads, 1);
});
