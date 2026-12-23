'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createReviewEntry } = require('../src/review-entry');

function fixture(onSelection) {
  const title = {}, detail = {}, opens = [];
  const button = {
    querySelector: selector => selector === '.review-title' ? title : detail,
    addEventListener() {}
  };
  const nextButton = {
    setAttribute(name, value) { this[name] = value; },
    addEventListener(name, handler) { this[name] = handler; }
  };
  let resolve;
  const response = new Promise(done => { resolve = done; });
  const entry = createReviewEntry(button, { reviews: () => response }, level => opens.push(level), nextButton, onSelection);
  return { entry, nextButton, button, title, detail, opens, resolve };
}

test('button and text update on entry show', () => {
  const {entry, button, title, detail} = fixture();
  entry.show({today: 10, records: [{level: 5, due: 9}, {level: 1, due: 10}]});
  assert.strictEqual(button.hidden, false);
  assert.strictEqual(title.textContent, 'Review parentheses');
  assert.strictEqual(detail.textContent, '1 of 2 due');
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

test('next skill cycles through due records and skips future ones', () => {
  const { entry, button, title, detail, nextButton } = fixture();
  entry.show({ today: 10, records: [
    { level: 5, due: 9 },
    { level: 6, due: 10 },
    { level: 2, due: 11 }
  ] });
  assert.strictEqual(button.hidden, false);
  assert.strictEqual(title.textContent, 'Review parentheses');
  assert.equal(nextButton.hidden, false);
  assert.match(nextButton['aria-label'], /division/);
  nextButton.click({ isTrusted: false });
  assert.equal(detail.textContent, '1 of 2 due');
  nextButton.click({ isTrusted: true });
  assert.equal(detail.textContent, '2 of 2 due');
  assert.equal(title.textContent, 'Review division');
  nextButton.click({ isTrusted: true });
  assert.equal(title.textContent, 'Review parentheses');
});

test('the chosen skill opens even when another review is due earlier', async () => {
  const { entry, opens, resolve, nextButton } = fixture();
  entry.show({ today: 10, records: [{ level: 5, due: 9 }, { level: 6, due: 10 }] });

  const pending = entry.refresh(6);
  assert.equal(nextButton.disabled, true);
  resolve({ today: 10, records: [{ level: 5, due: 9 }, { level: 6, due: 10 }] });
  await pending;

  assert.deepEqual(opens, [6]);
  assert.equal(nextButton.disabled, false);
});

test('a review completed elsewhere does not open the remaining skill', async () => {
  const { entry, nextButton, title, opens, resolve } = fixture();
  entry.show({ today: 10, records: [{ level: 5, due: 9 }, { level: 6, due: 10 }] });
  nextButton.click({ isTrusted: true });
  const pending = entry.refresh(6);
  resolve({ today: 10, records: [{ level: 5, due: 9 }, { level: 6, due: 11 }] });
  await pending;
  assert.deepEqual(opens, []);
  assert.equal(title.textContent, 'Review parentheses');
  assert.equal(nextButton.hidden, true);
});

test('offer a planning question only after repeated supported practice', () => {
  const { reflectionQuestion } = require('../src/review-entry');
  assert.equal(reflectionQuestion(null), '');
  for (let level = 1; level <= 11; level++) {
    assert.equal(reflectionQuestion({ level, recent: '00111' }), '');
    assert.equal(reflectionQuestion({ level, recent: '10' }), '');
    assert.match(reflectionQuestion({ level, recent: '100' }), /[?]$/);
  }
});

test('recommendations explain recent practice without overstating the history', () => {
  const { skillReason } = require('../src/review-entry');
  assert.equal(skillReason(null, 40), '');
  assert.equal(skillReason({ due: 41, recent: '00' }, 40), '');
  assert.equal(skillReason({ due: 40, recent: '00' }, 40), 'Guided on 2 of your last 2 practice days');
  assert.equal(skillReason({ due: 39, recent: '11001' }, 40), 'Guided on 2 of your last 3 practice days');
  assert.equal(skillReason({ due: 39, recent: '110' }, 40), 'Due 1 day ago');
  assert.equal(skillReason({ due: 40 }, 40), 'Due today');
  assert.equal(skillReason({ due: 35 }, 40), 'Due 5 days ago');
  assert.equal(skillReason({ due: 9 }, 40), 'Ready to revisit');
});

test('a stale suggestion cannot interrupt the newly selected review', async () => {
  const selections = [];
  const { entry, resolve, opens } = fixture((level, reason) => selections.push([level, reason]));
  entry.show({ today: 10, records: [{ level: 5, due: 10 }] });
  const request = entry.refresh(5, () => assert.fail('stale selection opened'));
  entry.show({ today: 10, records: [{ level: 1, due: 9 }] });
  resolve({ today: 10, records: [{ level: 5, due: 10 }] });
  await request;
  assert.deepEqual(opens, []);
  assert.deepEqual(selections, [[5, 'Due today'], [1, 'Due 1 day ago']]);
});
