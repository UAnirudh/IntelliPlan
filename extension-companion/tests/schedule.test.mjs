import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudyScheduler } from '../src/study-schedule.ts';

function setup(startResult) {
  const store = new Map();
  let currentTime = 1000000;
  let currentToken = 'token-1';
  const calls = [];
  let serial = 0;
  const alarms = [];
  const opened = [];
  const notices = [];

  const deps = {
    getToken: async () => currentToken,
    command: async (message) => {
      calls.push(message.type);
      if (message.type === 'study.read') {
        return { status: 'ready', session: null };
      }
      return startResult;
    },
    storage: {
      get: async (key) => {
        const obj = {};
        if (store.has(key)) obj[key] = store.get(key);
        return obj;
      },
      set: async (object) => {
        for (const [k, v] of Object.entries(object)) {
          store.set(k, v);
        }
      },
      remove: async (key) => {
        store.delete(key);
      }
    },
    now: () => currentTime,
    uuid: () => String(++serial),
    schedule: async when => { alarms.push(when); },
    notify: async (value) => {
      notices.push(value);
    },
    openResource: async (url) => {
      opened.push(url);
    }
  };

  const scheduler = createStudyScheduler(deps);

  return {
    scheduler, store, alarms, deps,
    setNow: (t) => { currentTime = t; },
    setToken: (t) => { currentToken = t; },
    calls,
    opened,
    notices
  };
}

test('startResult ready: creates, ticks, fires once', async () => {
  const startResult = { status: 'ready', created: true, session: { id: 1 } };
  const { scheduler, setNow, calls, opened } = setup(startResult);

  const now = 1000000;
  const startsAt = now + 60000;
  const resourceUrl = 'https://school.example/courses/1/assignments/4';

  const createResult = await scheduler.command({
    type: 'schedule.create',
    title: 'Test Study',
    minutes: 30,
    startsAt,
    resourceUrl,
    openResource: true
  });

  assert.equal(createResult.status, 'pending');

  setNow(startsAt);
  const firstTick = await scheduler.tick();
  assert.equal(firstTick.status, 'fired');

  const secondTick = await scheduler.tick();
  assert.equal(secondTick.status, 'fired');

  assert.equal(calls.filter(value => value === 'study.start').length, 1);
  assert.deepEqual(opened, [resourceUrl]);
});

test('startResult unavailable: blocks, no open', async () => {
  const startResult = { status: 'unavailable' };
  const { scheduler, setNow, calls, opened } = setup(startResult);

  const now = 1000000;
  const startsAt = now + 60000;
  const resourceUrl = 'https://school.example/courses/1/assignments/4';

  await scheduler.command({
    type: 'schedule.create',
    title: 'Test Study',
    minutes: 30,
    startsAt,
    resourceUrl,
    openResource: true
  });

  setNow(startsAt);
  const firstTick = await scheduler.tick();
  assert.equal(firstTick.status, 'blocked');

  const secondTick = await scheduler.tick();
  assert.equal(secondTick.status, 'blocked');

  assert.equal(calls.filter(value => value === 'study.start').length, 1);
  assert.deepEqual(opened, []);
});

test('token change: blocks, no start', async () => {
  const startResult = { status: 'ready', created: true, session: { id: 1 } };
  const { scheduler, setNow, setToken, calls, opened } = setup(startResult);

  const now = 1000000;
  const startsAt = now + 60000;
  const resourceUrl = 'https://school.example/courses/1/assignments/4';

  await scheduler.command({
    type: 'schedule.create',
    title: 'Test Study',
    minutes: 30,
    startsAt,
    resourceUrl,
    openResource: true
  });

  setToken('token-2');
  setNow(startsAt);
  const tickResult = await scheduler.tick();
  assert.equal(tickResult.status, 'blocked');

  assert.equal(calls.filter(value => value === 'study.start').length, 0);
  assert.deepEqual(opened, []);
});

test('late by >300000ms: blocks, no start', async () => {
  const startResult = { status: 'ready', created: true, session: { id: 1 } };
  const { scheduler, setNow, calls, opened } = setup(startResult);

  const now = 1000000;
  const startsAt = now + 60000;
  const resourceUrl = 'https://school.example/courses/1/assignments/4';

  await scheduler.command({
    type: 'schedule.create',
    title: 'Test Study',
    minutes: 30,
    startsAt,
    resourceUrl,
    openResource: true
  });

  setNow(startsAt + 301000);
  const tickResult = await scheduler.tick();
  assert.equal(tickResult.status, 'blocked');

  assert.equal(calls.filter(value => value === 'study.start').length, 0);
  assert.deepEqual(opened, []);
});

test('schedule.edit: updates plan and preserves title/openResource', async () => {
  const startResult = { status: 'ready', created: true, session: { id: 1 } };
  const { scheduler, setNow, calls, opened, alarms } = setup(startResult);

  const resourceUrl = 'https://school.example/courses/1/assignments/4';
  const startsAt = 1100000;

  const original = await scheduler.command({
    type: 'schedule.create',
    title: 'Original Title',
    minutes: 30,
    startsAt,
    assignment: { taskId: '4', course: 'Literature' },
    resourceUrl,
    openResource: true
  });

  // Edit: change minutes and startsAt
  const editResult = await scheduler.command({
    type: 'schedule.edit',
    id: original.id,
    minutes: 60,
    startsAt: 1200000
  });

  assert.equal(editResult.status, 'pending');

  assert.notEqual(original.id, editResult.id);
  assert.deepEqual(editResult, { ...original, id: editResult.id, minutes: 60, startsAt: 1200000 });
  assert.equal('accountFingerprint' in editResult, false);
  assert.equal(alarms.at(-1), 1200000);
  await assert.rejects(scheduler.command({
    type: 'schedule.edit', id: original.id, minutes: 10, startsAt: 1300000,
  }));
  assert.deepEqual(await scheduler.command({ type: 'schedule.clear', id: original.id }), editResult);
  setNow(startsAt);
  assert.equal((await scheduler.tick()).status, 'pending');
  assert.equal(opened.length, 0);
  setNow(1200000);
  assert.equal((await scheduler.tick()).status, 'fired');
  await scheduler.tick();
  assert.deepEqual(opened, [resourceUrl]);
  assert.equal(calls.filter(type => type === 'study.start').length, 1);
});

test('invalid edits, changed accounts and a failed alarm preserve the previous start', async () => {
  const { scheduler, deps, alarms, setToken } = setup();
  const plan = await scheduler.command({ type: 'schedule.create', title: 'Biology', startsAt: 1100000, minutes: 30 });
  const change = { type: 'schedule.edit', id: plan.id, startsAt: 1200000, minutes: 15 };
  for (const minutes of [0, 1.5, NaN, 301]) await assert.rejects(scheduler.command({ ...change, minutes }));
  for (const startsAt of [1000000, Infinity, 3000000000]) await assert.rejects(scheduler.command({ ...change, startsAt }));
  setToken('another');
  await assert.rejects(scheduler.command(change));
  setToken('token-1');
  deps.schedule = async when => {
    alarms.push(when);
    if (when === change.startsAt) throw Error('alarm error');
  };
  await assert.rejects(scheduler.command(change), /alarm error/);
  assert.equal(alarms.at(-1), plan.startsAt);
  assert.deepEqual(await scheduler.command({ type: 'schedule.read' }), plan);
});

test('an edit cannot replay a start that was already submitted or blocked', async () => {
  const { scheduler, store } = setup();
  const plan = await scheduler.command({ type: 'schedule.create', title: 'Art', startsAt: 1100000, minutes: 30 });
  for (const status of ['attempting', 'blocked', 'fired']) {
    store.get('scheduledActiveStudy').status = status;
    await assert.rejects(scheduler.command({ type: 'schedule.edit', id: plan.id, startsAt: 1200000, minutes: 10 }));
    assert.equal(store.get('scheduledActiveStudy').status, status);
  }
});
