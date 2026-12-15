'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTutorStyle } = require('../src/screen-tutor-style');

test('createTutorStyle - two matching records', () => {
  const { record, snapshot } = createTutorStyle();

  record('simpler');
  record('simpler');

  const result = snapshot();
  assert.strictEqual(result.suggestion, 'Use plain words and short steps.');
  assert.strictEqual(result.instruction, '');
});

test('createTutorStyle - mixed invalid keys', () => {
  const { record, snapshot } = createTutorStyle();

  record('invalid-key');
  record('simpler');
  record('__proto__');
  record('hint');
  assert.equal(snapshot().suggestion, '');
  record('simpler');

  const result = snapshot();
  assert.strictEqual(result.suggestion, 'Use plain words and short steps.');
  assert.strictEqual(result.instruction, '');
});

test('createTutorStyle - accept then dismiss', () => {
  const { record, accept, dismiss, snapshot } = createTutorStyle();

  record('simpler');
  record('simpler');
  accept();
  assert.equal(snapshot().instruction, 'Use plain words and short steps.');
  dismiss();
  record('practice');
  record('practice');

  const result = snapshot();
  assert.strictEqual(result.suggestion, '');
  assert.strictEqual(result.instruction, '');
});

test('reset forgets both accepted preferences and counts', () => {
  const { record, accept, reset, snapshot } = createTutorStyle();
  for (const guide of ['practice', 'hint', 'hint']) {
    record(guide);
    assert.equal(snapshot().suggestion, '');
    record(guide);
    assert.ok(snapshot().suggestion);
    accept();
    reset();
    assert.deepEqual(snapshot(), { suggestion: '', instruction: '' });
  }
});
