import assert from 'node:assert/strict';
import test from 'node:test';
import { sessionAssignment, canvasAssignmentUrl, createAccountService, readAssignments, TOKEN_KEY } from '../src/account.ts';

export function fakeStorage() {
  const saved = {};
  return {
    saved,
    async get(key) { return { [key]: saved[key] }; },
    async set(data) { Object.assign(saved, data); },
    async remove(key) { delete saved[key]; },
  };
}

test('only HTTPS server-issued Canvas routes with numeric IDs are opened', () => {
  const valid = 'https://school.example/courses/123/assignments/456';
  assert.equal(canvasAssignmentUrl(valid), valid);
  for (const value of [
    'javascript:alert(1)', 'http://school.example/courses/123/assignments/456',
    'https://a:b@school.example/courses/123/assignments/456', valid + '?redirect=x',
    'https://school.example:8443/courses/123/assignments/456', valid + '#section',
    'https://school.example/courses/my-course/assignments/456',
  ]) assert.equal(canvasAssignmentUrl(value), undefined);

  const assignments = readAssignments({
    today: [{ source: 'canvas', id: 456, title: ' Ch. 4 ', assignment_url: valid, due_date: '2026-12-07' }],
    overdue: [{ source: 'manual', id: 1, title: 'Review notes', assignment_url: valid }],
    upcoming: [],
  });
  assert.equal(assignments[0].url, valid);
  assert.equal(assignments[0].title, 'Ch. 4');
  assert.equal(assignments[1].url, undefined);
});

test('password sign-in uses one dedicated token, then revokes locally and remotely', async () => {
  const storage = fakeStorage();
  const seen = [];
  const service = createAccountService(storage, async (url, init) => {
    seen.push([new URL(url).pathname, init]);
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    if (url.endsWith('/login')) {
      assert.deepEqual(JSON.parse(init.body), { email: 'learner@example.test', password: 'synthetic' });
      return Response.json({ status: 'ok', token: 'fake-token' });
    }
    assert.equal(init.headers['X-Extension-Token'], 'fake-token');
    if (url.endsWith('/tasks')) return Response.json({ today: [], overdue: [], upcoming: [] });
    assert.equal(storage.saved[TOKEN_KEY], undefined);
    return Response.json({ status: 'ok' });
  });
  const signedIn = await service.connect('learner@example.test', 'synthetic');
  assert.deepEqual(signedIn, { status: 'connected', assignments: [] });
  assert.deepEqual(storage.saved, { [TOKEN_KEY]: 'fake-token' });
  assert.deepEqual(await service.disconnect(), { status: 'disconnected' });
  assert.deepEqual(seen.map(([path]) => path), ['/extension/login', '/extension/tasks', '/extension/logout']);
});

test('only one unambiguous Canvas assignment can accompany a synced session', () => {
  const course = 'Biology';
  const card = { taskId: 'Ab4', course, url: 'https://school.example/courses/1/assignments/4' };
  const session = { taskId: 'Ab4', course: ' biology ' };
  assert.equal(sessionAssignment(session, [card]), card);
  assert.equal(sessionAssignment(session, [card, { ...card, course: 'Art' }]), card);
  assert.equal(sessionAssignment(session, [card, card]), undefined);
  assert.equal(sessionAssignment(session, [{ ...card, url: 'https://school.example/login' }]), undefined);
  for (const other of [null, {}, { taskId: 'ab4' }, { ...session, course: 'Art' }]) {
    assert.equal(sessionAssignment(other, [card]), undefined);
  }
});

test('a desktop assignment outside the visible six can still be resumed', () => {
  const rows = Array.from({ length: 8 }, (_, id) => ({
    id, title: 'Read chapter ' + id, course: 'History', source: 'canvas',
    assignment_url: 'https://school.example/courses/3/assignments/' + id,
  }));
  const assignments = readAssignments({ today: rows, overdue: [], upcoming: [] });
  assert.equal(sessionAssignment({ taskId: '7' }, assignments)?.url, rows[7].assignment_url);
});
