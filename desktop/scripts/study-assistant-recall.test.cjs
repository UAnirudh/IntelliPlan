const { test } = require('node:test');
const assert = require('node:assert/strict');

const { relatedNotes, makeReviewRound } = require('../src/study-assistant-recall.js');

test('relatedNotes matches exact title first', () => {
  const items = [
    { title: 'Algebra Basics', course: 'Algebra' },
    { title: 'Geometry review', course: 'Geometry' },
    { title: 'Trigonometry', course: 'Algebra' }
  ];
  const plan = { kind: 'next', title: 'Geometry review', course: 'Algebra' };

  const result = relatedNotes(items, plan);
  assert.deepEqual(result, [items[1], items[0]]);
});

test('relatedNotes matches title tokens case insensitively', () => {
  const items = [
    { title: 'ＡＬＧＥＢＲＡ BASICS', course: 'Algebra' },
    { title: 'geometry review', course: 'Geometry' }
  ];
  const plan = { kind: 'next', title: 'Algebra Basics', course: 'Algebra' };

  const result = relatedNotes(items, plan);
  assert.deepEqual(result, [items[0]]);
});

test('relatedNotes falls back to course matching when no title match', () => {
  const items = [
    { title: 'Calculus I', course: 'Math' },
    { title: 'Algebra II', course: 'Algebra' }
  ];
  const plan = { kind: 'next', title: 'Geometry review', course: 'Algebra' };

  const result = relatedNotes(items, plan);
  assert.equal(result[0].course, 'Algebra');
});

test('makeReviewRound includes all items when no matches start', () => {
  const items = [
    { title: 'Algebra Basics', course: 'Algebra' },
    { title: 'Geometry review', course: 'Geometry' }
  ];
  const matches = [];

  const round = makeReviewRound(items, matches);
  assert.equal(round.total, 2);
  assert.equal(round.remaining, 2);
  assert.equal(round.omitted, 0);
});

test('ignore generic titles, numbers, substrings, error and signed out plans', () => {
  const items = [{ title: 'Homework review 2026' }, { title: 'Algebraic proofs' }];
  const plan = { kind: 'running', title: '2026 review', course: 'Algebra' };
  assert.deepEqual(relatedNotes(items, plan), []);
  const matching = [{title: 'Algebra', get text() { throw Error('must not read answers'); }}];
  assert.deepEqual(relatedNotes(matching, plan), matching);
  for (const context of [null, { ...plan, kind: 'done' }, { ...plan, error: 'offline' }, { ...plan, signIn: true }]) {
    assert.deepEqual(relatedNotes(matching, context), []);
  }
});

test('repeat missed cards and append omitted cards once without resetting progress', () => {
  const items = [{title: 'Other'}, {title: 'Geometry'}, {title: 'Algebra'}];
  const round = makeReviewRound(items, items.slice(1));
  assert.equal(round.total, 2);
  assert.equal(round.omitted, 1);
  round.grade(true);
  assert.equal(round.current(), items[2]);
  round.grade(false);
  assert.equal(round.current(), items[1]);
  round.grade(true);
  assert.equal(round.retries, 1);
  round.grade(false);
  assert.equal(round.current(), null);
  round.includeAll();
  round.includeAll();
  assert.equal(round.total, 3);
  assert.equal(round.omitted, 0);
  assert.equal(round.remaining, 1);
  assert.equal(round.current(), items[0]);
});
