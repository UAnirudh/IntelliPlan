'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {readSharedAssignments} = require('../src/shared-materials');

describe('readSharedAssignments', () => {
  const target = { sessionId: 431, title: 'Practice', course: 'Geometry', dueDate: '' };

  it('returns exact assignments on success', async () => {
    const allowed = () => true;
    const readCurrent = async () => ({ session: { id: 431, state: 'running', title: 'Practice', course: 'Geometry' } });
    const readAssignments = async () => ({ assignments: ['synthetic'] });

    const result = await readSharedAssignments(target, allowed, readCurrent, readAssignments);
    assert.deepStrictEqual(result, { assignments: ['synthetic'] });
  });

  for (const change of [{ id: 432 }, { title: 'Quiz' }, { course: 'Physics' },
    { due_date: '2026-12-12' }, { state: 'paused' }]) {
    it('drops stale matches on changed ' + Object.keys(change)[0], async () => {
      const events = [];
      const session = { id: 431, state: 'running', title: 'Practice', course: 'Geometry' };
      const readCurrent = async () => {
        events.push('current');
        return { session: { ...session } };
      };
      const readAssignments = async () => {
        events.push('assignments');
        Object.assign(session, change);
        return { assignments: ['synthetic'] };
      };
      const result = await readSharedAssignments(target, () => true, readCurrent, readAssignments);
      assert.deepStrictEqual(events, ['current', 'assignments', 'current']);
      assert.deepStrictEqual(result, { cancelled: true });
    });
  }

  it('stops before Canvas if paused or invalid', async () => {
    let calls = 0;
    for (const id of [431, 0, 2 ** 54]) {
      const result = await readSharedAssignments({ ...target, sessionId: id }, () => true,
        async () => ({ session: { id, state: id === 431 ? 'paused' : 'running', title: 'Practice', course: 'Geometry' } }),
        () => { calls++; });
      assert.deepStrictEqual(result, { cancelled: true });
    }
    assert.equal(calls, 0);
  });

  it('drops results on focus loss or a failed read', async () => {
    for (const fail of [true, false]) {
      let focused = true;
      const result = await readSharedAssignments(target, () => focused,
        async () => ({ session: { id: 431, state: 'running', title: 'Practice', course: 'Geometry' } }),
        async () => {
          if (fail) throw new Error('offline');
          focused = false;
          return { assignments: ['synthetic'] };
        });
      assert.deepStrictEqual(result, { cancelled: true });
    }
  });
});

it('shared lookups are bounded by account, session and retry status', () => {
  const scope = '0123456789abcdef0123456789abcdef'.repeat(2);
  const id = 100;
  const prep = require('../src/shared-materials').makeSharedPreparation();
  const start1 = prep.begin(scope, id);
  assert.notStrictEqual(start1, null, 'Should start valid pair');
  assert.strictEqual(prep.begin('invalid', id), null, 'Invalid scope');
  const start2 = prep.begin(scope, id);
  assert.strictEqual(start2, null, 'Should return null if busy');
  assert.strictEqual(prep.begin(scope, id), null, 'Should be busy');
  start1(true);
  const retry = prep.begin(scope, id);
  start1(false);
  assert.equal(prep.canStart(scope, id), false);
  retry(true);
  assert.equal(prep.begin(scope, id), null);
  const other = prep.begin('f'.repeat(64), id);
  other(false);
  assert.equal(prep.begin('f'.repeat(64), id), null);
  assert.equal(prep.begin(scope, -1), null);
  assert.equal(prep.canStart(scope, id + 1), true);
});
