const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeIndependentCheck } = require('../src/study-assistant-recall');

describe('makeIndependentCheck', () => {
  const cards = [
    { selection: 'A' },
    { selection: 'B' },
    { selection: 'B' },
    { selection: 'C' },
    { selection: 'D' },
    { selection: 'E' },
    { selection: 'F' }
  ];

  test('Ranking and Cap (Max 3)', () => {
    const grades = new Map([['A', true], ['B', true], ['C', true], ['D', true]]);
    const firstChecks = new Map([['A', false], ['B', false], ['C', false], ['D', false]]);
    const hinted = new Set(['D']);
    const checked = new Set();

    const assistant = makeIndependentCheck(cards, grades, firstChecks, hinted, checked);

    assert.strictEqual(assistant.current().selection, 'D');
    assistant.mark(true);
    assert.strictEqual(assistant.current().selection, 'A');
    assistant.mark(true);
    assert.strictEqual(assistant.current().selection, 'B');
    assistant.mark(true);
    assert.strictEqual(assistant.current(), null);
    assert.strictEqual(assistant.total, 3);
    assert.strictEqual(assistant.recalled, 3);
  });

  test('Ignore Ungraded Cards', () => {
    const grades = new Map([['A', true]]); // Only A is graded
    const firstChecks = new Map([['A', false]]);
    const hinted = new Set(['B']); // B is hinted but not graded
    const checked = new Set();

    const assistant = makeIndependentCheck(cards, grades, firstChecks, hinted, checked);

    assert.strictEqual(assistant.current().selection, 'A');
  });

  test('Duplicates and Checked Set', () => {
    const grades = new Map([['A', true], ['B', true]]);
    const firstChecks = new Map([['A', false], ['B', false]]);
    const hinted = new Set(['A']);
    const checked = new Set(['A']); // A is already checked

    const assistant = makeIndependentCheck(cards, grades, firstChecks, hinted, checked);

    assert.strictEqual(assistant.current().selection, 'B');
    assistant.mark(true);
    assert.strictEqual(assistant.current(), null);
    assert.ok(checked.has('B'));
  });

  test('State Persistence (Total, Remaining, Recalled)', () => {
    const grades = new Map([['A', true], ['B', true]]);
    const firstChecks = new Map([['A', false], ['B', false]]);
    const hinted = new Set();
    const checked = new Set();

    const assistant = makeIndependentCheck(cards, grades, firstChecks, hinted, checked);

    assert.strictEqual(assistant.total, 2);
    assert.strictEqual(assistant.remaining, 2);

    assistant.mark(true);
    assert.strictEqual(assistant.total, 2);
    assert.strictEqual(assistant.remaining, 1);
    assert.strictEqual(assistant.recalled, 1);
  });

  test('No Double Marking or Grade Mutation', () => {
    const grades = new Map([['A', true]]);
    const firstChecks = new Map([['A', false]]);
    const hinted = new Set();
    const checked = new Set();

    const assistant = makeIndependentCheck(cards, grades, firstChecks, hinted, checked);

    assistant.mark(true);
    assert.strictEqual(assistant.current(), null);

    assistant.mark(true);
    assert.strictEqual(assistant.recalled, 1);

    assert.strictEqual(grades.get('A'), true);
  });

  test('Return null when none available', () => {
    const grades = new Map(); // No graded cards
    const firstChecks = new Map();
    const hinted = new Set();
    const checked = new Set();

    const assistant = makeIndependentCheck(cards, grades, firstChecks, hinted, checked);
    assert.equal(assistant, null);
    grades.set('A', false);
    assert.equal(makeIndependentCheck(cards, grades, firstChecks, hinted, checked), null);
    firstChecks.set('A', false);
    assert.equal(makeIndependentCheck(cards, grades, firstChecks, hinted, checked).current().selection, 'A');
  });
});
