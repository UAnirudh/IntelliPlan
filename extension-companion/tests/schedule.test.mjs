import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudyScheduler } from '../src/study-schedule.ts';

function setup(startResult) {
  const store = new Map();
  let currentTime = 1000000;
  let currentToken = 'token-1';
  const calls = [];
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
    uuid: () => 'one',
    schedule: async () => {},
    notify: async (value) => {
      notices.push(value);
    },
    openResource: async (url) => {
      opened.push(url);
    }
  };

  const scheduler = createStudyScheduler(deps);

  return {
    scheduler,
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
