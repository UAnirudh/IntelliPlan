const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeCanvasPreparation } = require('../src/canvas-preparation');

test('Canvas preparation blocks concurrent reads and stays closed after success', () => {
  const guard = makeCanvasPreparation();
  assert.equal(guard.canStart(), true);
  const finish = guard.begin();
  assert.equal(guard.begin(), null);
  finish();
  finish(true);
  assert.equal(guard.canStart(), false);
});

test('a transient failure allows just one more Canvas lookup', () => {
  const guard = makeCanvasPreparation();
  const first = guard.begin();
  first(true);
  const second = guard.begin();
  first();
  assert.equal(guard.begin(), null);
  second(true);
  assert.equal(guard.canStart(), false);
});

test('stale completion cannot reopen the next session or spend its retry', () => {
  const guard = makeCanvasPreparation();
  const old = guard.begin();
  guard.reset();
  const fresh = guard.begin();
  old(true);
  assert.equal(guard.begin(), null);
  fresh(true);
  assert.equal(guard.canStart(), true);
});
