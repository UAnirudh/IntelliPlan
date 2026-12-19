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
