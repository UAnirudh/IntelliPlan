'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { updateReviews, makeReviewStore } = require('../src/equation-review');

test('Initial action at day 100', () => {
  const result = updateReviews(undefined, { level: 2, independent: true }, 100);
  assert.deepStrictEqual(result, [{ level: 2, due: 101, stage: 1 }]);
});

test('Repeated action at day 100', () => {
  const result = updateReviews([{ level: 2, due: 101, stage: 1 }], { level: 2, independent: true }, 100);
  assert.deepStrictEqual(result, [{ level: 2, due: 101, stage: 1 }]);
});

test('Progression sequence', () => {
  assert.deepStrictEqual(updateReviews([{ level: 2, due: 101, stage: 1 }], { level: 2, independent: true }, 101), [{ level: 2, due: 104, stage: 2 }]);
  assert.deepStrictEqual(updateReviews([{ level: 2, due: 104, stage: 2 }], { level: 2, independent: true }, 104), [{ level: 2, due: 111, stage: 3 }]);
  assert.deepStrictEqual(updateReviews([{ level: 2, due: 111, stage: 3 }], { level: 2, independent: true }, 111), [{ level: 2, due: 125, stage: 4 }]);
});

test('Level 3 independent false at 112', () => {
  const result = updateReviews([{ level: 2, due: 125, stage: 4 }], { level: 3, independent: false }, 112);
  assert.deepStrictEqual(result, [{ level: 3, due: 112, stage: 0 }, { level: 2, due: 125, stage: 4 }]);
});

test('Invalid inputs', () => {
  assert.deepStrictEqual(updateReviews(undefined, undefined, 100), []);
  assert.deepStrictEqual(updateReviews(undefined, '', 100), []);
  assert.strictEqual(updateReviews(undefined, { level: 12, independent: true }, 100), null);
  assert.strictEqual(updateReviews(undefined, { level: '2', independent: true }, 100), null);
  assert.strictEqual(updateReviews(undefined, { level: 2, independent: 'true' }, 100), null);
  assert.strictEqual(updateReviews(undefined, { level: 2, independent: true, extra: 1 }, 100), null);
});

test('Sanitization of saved array', () => {
  const saved = [{ level: 1, due: 100, stage: 1, text: 'private' }, null, {}];
  const result = updateReviews(saved, undefined, 100);
  assert.deepStrictEqual(result, [{ level: 1, due: 100, stage: 1 }]);
});

test('reviews require verified account before writes or clearing', async () => {
  let account = 'a'.repeat(64), data = {};
  const store = makeReviewStore({
    getScope: async () => account,
    read: () => data,
    write: next => { data = next; return true; }
  });
  const state = { signal: new AbortController().signal };

  const res1 = await store(state, { level: 1, independent: true });
  assert.ok(res1.error);

  await store(state);

  const res2 = await store(state, { level: 1, independent: true });
  assert.strictEqual(res2.error, undefined);
  assert.strictEqual(data[account][0].stage, 1);

  account = 'b'.repeat(64);
  const res3 = await store(state, '');
  assert.ok(res3.error);
  assert.deepStrictEqual(data, { ['a'.repeat(64)]: res2.records });

  assert.deepStrictEqual((await store(state)).records, []);
  assert.deepStrictEqual(data, { ['a'.repeat(64)]: res2.records });
});

test('eleven review skills survive reload and division advances only once per day', () => {
  let records = [];
  for (let level = 1; level <= 11; level++) {
    records = updateReviews(records, { level, independent: false }, 100);
  }
  const saved = updateReviews(records, undefined, 100);
  assert.deepEqual(saved.map(r => r.level), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  const next = updateReviews(saved, { level: 6, independent: true }, 100);
  assert.deepEqual(next.find(r => r.level === 6), { level: 6, due: 101, stage: 1 });
  assert.deepEqual(updateReviews(next, { level: 6, independent: true }, 100), next);
  assert.deepEqual(updateReviews(next, '', 100), []);
});
