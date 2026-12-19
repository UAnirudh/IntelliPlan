'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createReviewEntry } = require('../src/review-entry');

function fixture() {
  const title = {}, detail = {}, opens = [];
  const button = {
    querySelector: selector => selector === '.review-title' ? title : detail,
    addEventListener() {}
  };
  let resolve;
  const response = new Promise(done => { resolve = done; });
  const entry = createReviewEntry(button, { reviews: () => response }, level => opens.push(level));
  return { entry, button, title, detail, opens, resolve };
}

test('button and text update on entry show', () => {
  const {entry, button, title, detail} = fixture();
  entry.show({today: 10, records: [{level: 5, due: 9}, {level: 1, due: 10}]});
  assert.strictEqual(button.hidden, false);
  assert.strictEqual(title.textContent, 'Review parentheses');
  assert.strictEqual(detail.textContent, '2 skills due');
});

test('future or missing results hide and blank text', () => {
  const {entry, button, title, detail} = fixture();
  entry.show({today: 10, records: [{level: 5, due: 15}]});
  assert.strictEqual(button.hidden, true);
  assert.strictEqual(title.textContent, '');
  assert.strictEqual(detail.textContent, '');
});

test('refresh returns pending promise and resolves later', async () => {
  const {entry, button, title, detail, opens, resolve} = fixture();
  const pending = entry.refresh(5);
  resolve({today: 10, records: [{level: 5, due: 9}]});
  await pending;
  assert.strictEqual(button.hidden, false);
  assert.strictEqual(title.textContent, 'Review parentheses');
  assert.strictEqual(detail.textContent, '1 skill due');
});

test('stale refresh ignored when entry show null called while pending', async () => {
  const {entry, button, title, detail, opens, resolve} = fixture();
  entry.refresh(5);
  const pending = entry.refresh(5);
  entry.show(null);
  resolve({today: 10, records: [{level: 5, due: 9}]});
  await pending;
  assert.deepStrictEqual(opens, []);
  assert.strictEqual(button.hidden, true);
  assert.strictEqual(title.textContent, '');
  assert.strictEqual(detail.textContent, '');
});

test('matching opens appended on matching level', async () => {
  const {entry, button, title, detail, opens, resolve} = fixture();
  entry.show({today: 10, records: [{level: 5, due: 9}, {level: 1, due: 10}]});
  const pending = entry.refresh(5);
  resolve({today: 10, records: [{level: 5, due: 9}]});
  await pending;
  assert.deepStrictEqual(opens, [5]);
});

test('mismatch stays closed', async () => {
  const {entry, button, title, detail, opens, resolve} = fixture();
  entry.show({today: 10, records: [{level: 5, due: 9}, {level: 1, due: 10}]});
  const pending = entry.refresh(5);
  resolve({today: 10, records: [{level: 4, due: 9}]});
  await pending;
  assert.strictEqual(opens.length, 0);
});
