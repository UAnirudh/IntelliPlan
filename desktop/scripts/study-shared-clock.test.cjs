'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sharedClockSnapshot } = require('../src/study-clock');

test('sharedClockSnapshot validates compact and full objects', () => {
  const validCompact = { state: 'running', seconds: 0 };
  const validFull = {
    state: 'paused',
    active_seconds: 5,
    id: 1,
    title: 'Test',
    course: 'CS101',
    control: 'manual',
    pause_count: 2
  };

  const expectedCompact = { state: 'running', seconds: 0, shared: true };
  const expectedFull = { state: 'paused', seconds: 5, shared: true };

  assert.deepEqual(sharedClockSnapshot(validCompact), expectedCompact);
  assert.deepEqual(sharedClockSnapshot(validFull), expectedFull);
});

test('sharedClockSnapshot rejects malformed data', () => {
  const invalidInputs = [
    null,
    undefined,
    [],
    { state: 'running', seconds: null, active_seconds: 3 },
    { state: 'completed', seconds: 10 },
    { state: 'running', seconds: -1 },
    { state: 'running', seconds: 10.5 },
    { state: 'running', seconds: NaN },
    { state: 'running' }, // missing seconds
    { seconds: 10 },       // missing state
    { state: 'running', seconds: '10' }
  ];

  invalidInputs.forEach(input => {
    assert.equal(sharedClockSnapshot(input), null);
  });
});

test('sharedClockSnapshot validates non-negative safe integers', () => {
  const maxSafe = Number.MAX_SAFE_INTEGER;
  const valid = { state: 'running', seconds: maxSafe };
  const invalid = { state: 'running', seconds: maxSafe + 1 };

  assert.deepEqual(sharedClockSnapshot(valid), { state: 'running', seconds: maxSafe, shared: true });
  assert.equal(sharedClockSnapshot(invalid), null);
});
