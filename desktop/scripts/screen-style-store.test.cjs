'use strict';
const scope = 'a'.repeat(64);
const other = 'b'.repeat(64);
const makeState = () => ({ signal: new AbortController().signal });
const { test } = require('node:test');
const assert = require('assert/strict');
const { makeStyleStore, makeLevelStore } = require('../src/screen-style-store');

test('read style', async () => {
  const read = () => ({ [scope]: 'hint' });
  const getScope = () => Promise.resolve(scope);
  const write = () => true;
  const store = makeStyleStore({ getScope, read, write });
  const state = makeState();
  const result = await store(state);
  assert.equal(result.style, 'hint');
});

test('save style', async () => {
  const read = () => ({});
  const getScope = () => Promise.resolve(scope);
  const write = (data) => {
    assert.deepEqual(data, { [scope]: 'simpler' });
    return true;
  };
  const store = makeStyleStore({ getScope, read, write });
  const state = makeState();
  await store(state);
  const result = await store(state, 'simpler');
  assert.equal(result.style, 'simpler');
});

test('update style', async () => {
  const read = () => ({ [scope]: 'hint' });
  const getScope = () => Promise.resolve(scope);
  const write = (data) => {
    assert.deepEqual(data, { [scope]: 'practice' });
    return true;
  };
  const store = makeStyleStore({ getScope, read, write });
  const state = { ...makeState(), styleScope: scope };
  const result = await store(state, 'practice');
  assert.equal(result.style, 'practice');
});

test('forget style', async () => {
  const read = () => ({ [scope]: 'hint' });
  const getScope = () => Promise.resolve(scope);
  const write = (data) => {
    assert.deepEqual(data, {});
    return true;
  };
  const store = makeStyleStore({ getScope, read, write });
  const state = { ...makeState(), styleScope: scope };
  const result = await store(state, '');
  assert.equal(result.style, '');
});

test('account isolation', async () => {
  const read = () => ({ [scope]: 'hint', [other]: 'simpler' });
  const getScope = () => Promise.resolve(scope);
  const write = () => true;
  const store = makeStyleStore({ getScope, read, write });
  const state = makeState();
  const result = await store(state);
  assert.equal(result.style, 'hint');
});

test('switch between read and write', async () => {
  let current = scope;
  let writes = 0;
  const store = makeStyleStore({
    getScope: async () => current, read: () => ({ [scope]: 'hint' }),
    write: () => { writes++; return true; },
  });
  const state = makeState();
  assert.ok((await store(state, 'hint')).error);
  assert.deepEqual(await store(state), { style: 'hint' });
  current = other;
  assert.ok((await store(state, 'practice')).error);
  assert.equal(writes, 0);
  assert.deepEqual(await store(state), { style: '' });
});

test('invalid scope', async () => {
  const read = () => ({});
  const getScope = () => Promise.resolve('invalid');
  const write = () => true;
  const store = makeStyleStore({ getScope, read, write });
  const state = makeState();
  const result = await store(state);
  assert.ok(result.error);
});

test('invalid style value', async () => {
  const read = () => ({});
  const getScope = () => Promise.resolve(scope);
  const write = () => true;
  const store = makeStyleStore({ getScope, read, write });
  const state = makeState();
  await store(state);
  const result = await store(state, 'invalid');
  assert.ok(result.error);
});

test('revoked signal during lookup', async () => {
  const controller = new AbortController();
  let writes = 0;
  const store = makeStyleStore({
    getScope: async () => scope, read: () => ({}),
    write: () => { writes++; return true; },
  });
  const state = { signal: controller.signal };
  await store(state);
  const pending = store(state, 'practice');
  controller.abort();
  assert.ok((await pending).error);
  assert.equal(writes, 0);
});

test('concurrent operations', async () => {
  const read = () => ({ [scope]: 'hint' });
  const getScope = () => Promise.resolve(scope);
  const write = (data) => {
    assert.deepEqual(data, { [scope]: 'practice' });
    return true;
  };
  const store = makeStyleStore({ getScope, read, write });
  const state = makeState();
  const promises = [store(state), store(state, 'practice')];
  const results = await Promise.all(promises);
  assert.equal(results[0].style, 'hint');
  assert.ok(results[1].error);
});

test('write failure', async () => {
  const read = () => ({});
  const getScope = () => Promise.resolve(scope);
  const write = () => false;
  const store = makeStyleStore({ getScope, read, write });
  const state = makeState();
  await store(state);
  const result = await store(state, 'hint');
  assert.ok(result.error);
});

test('save integer 3 and verify data preservation', async () => {
  let data = { [other]: 2 };
  const account = scope;
  const store = makeLevelStore({
    getScope: async () => account,
    read: () => data,
    write: next => { data = next; return true; }
  });
  const state = makeState();

  assert.deepEqual(await store(state), { level: '' });

  await store(state, 3);
  assert.deepEqual(await store(state), { level: 3 });
  for (const level of [4, 5, 6]) {
    await store(state, level);
    assert.deepEqual(await store(state), { level });
  }

  await store(state, '');
  assert.deepEqual(await store(state), { level: '' });
  assert.deepEqual(data, { [other]: 2 });
});

test('invalid types and scope mismatch', async () => {
  let data = { [other]: 2 };
  let account = scope;
  const store = makeLevelStore({
    getScope: async () => account,
    read: () => data,
    write: next => { data = next; return true; }
  });
  const state = makeState();

  data[scope] = '2';
  assert.deepEqual(await store(state), { level: '' });
  for (const invalid of ['2', '4', '5', null, 7, 0]) assert.ok((await store(state, invalid)).error);
  account = other;
  assert.ok((await store(state, 3)).error);
  assert.deepEqual(data, { [other]: 2, [scope]: '2' });
});
