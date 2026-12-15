'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {groupCanvasAssignments: group} = require('../src/study-assistant-matches');

const base = {course:'Math',title:'Matrices',dueDate:'2026-12-01'};
const other = {...base,dueDate:'2026-12-08'};
const session = {kind:'running',course:' math ',title:'Matrices (part 2 of 3)'};
const exact = {...base,title:session.title};

test('group with single match and part extraction', () => {
  const result = group([base], session);
  assert.strictEqual(result.match, base);
  assert.strictEqual(result.part, 'Part 2 of 3');
});

test('group with exact match and no part', () => {
  const result = group([base, exact], session);
  assert.strictEqual(result.match, exact);
  assert.strictEqual(result.part, '');
});

test('group with multiple identical matches returns null', () => {
  const result = group([base, exact, {...exact}], session);
  assert.strictEqual(result.match, null);
});

test('group with ambiguous matches returns null', () => {
  const result = group([base, other], session);
  assert.strictEqual(result.match, null);
});

test('group with matching due date returns match', () => {
  const inputs = Object.freeze([base, other]);
  const result = group(inputs, {...session, dueDate: other.dueDate});
  assert.strictEqual(result.match, other);
  assert.strictEqual(result.matches[0], other);
  assert.deepStrictEqual(inputs, [base, other]);
});

test('group with empty due date returns null', () => {
  const result = group([base, {...other, dueDate: ''}], {...session, dueDate: base.dueDate});
  assert.strictEqual(result.match, null);
});

test('group with wrong course returns null', () => {
  const result = group([{...base, course: 'Physics'}], session);
  assert.strictEqual(result.match, null);
});

test('group with invalid part index returns null', () => {
  const result = group([base], {...session, title: 'Matrices (part 10 of 3)'});
  assert.strictEqual(result.match, null);
});

test('group with signIn or error returns null', () => {
  for (const flags of [{ kind: 'error' }, { signIn: true }, { error: 'Retry' }]) {
    assert.equal(group([base], { ...session, ...flags }).match, null);
  }
});

test('invalid, identical and adjacent dates never resolve duplicates', () => {
  for (const dueDate of ['2026-02-30', base.dueDate, '2026-12-02', '2026-11-30']) {
    assert.equal(group([base, { ...other, dueDate }], { ...session, dueDate: base.dueDate }).match, null);
  }
});
