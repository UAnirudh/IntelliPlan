import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudyReturn } from '../src/return-study.ts';

test('Concurrent calls coalesce to single execution', async () => {
  let callCount = 0;
  const mockTabs = {
    query: async () => { callCount++; return []; },
    update: async () => {},
    create: async () => {}
  };
  const fn = createStudyReturn(mockTabs);
  await Promise.all([fn(), fn(), fn()]);
  assert.strictEqual(callCount, 1);
});

test('Fallback to create if query fails', async () => {
  let created = false;
  const mockTabs = {
    query: async () => { throw new Error('Fail'); },
    update: async () => {},
    create: async () => { created = true; }
  };
  await createStudyReturn(mockTabs)();
  assert.strictEqual(created, true);
});

test('Activate existing inactive tab', async () => {
  let updated = false;
  const mockTabs = {
    query: async () => [{ id: 1, url: 'https://intelliplan.tech/active', active: false, incognito: false }],
    update: async (id, updates) => {
      if (id === 1 && updates.active) updated = true;
    },
    create: async () => {}
  };
  await createStudyReturn(mockTabs)();
  assert.strictEqual(updated, true);
});

test('Do nothing if tab is already active', async () => {
  let updated = false;
  const mockTabs = {
    query: async () => [{ id: 1, url: 'https://intelliplan.tech/active', active: true, incognito: false }],
    update: async () => { updated = true; },
    create: async () => {}
  };
  await createStudyReturn(mockTabs)();
  assert.strictEqual(updated, false);
});

test('Create new tab if no eligible tab found', async () => {
    let created = false;
    const mockTabs = {
      query: async () => [],
      update: async () => {},
      create: async () => { created = true; }
    };
    await createStudyReturn(mockTabs)();
    assert.strictEqual(created, true);
  });

test('skip private, navigated, missing and lookalike tabs', async () => {
  const url = 'https://intelliplan.tech/active';
  const tab = { id: 1, url, incognito: false };
  const created = [];
  await createStudyReturn({
    query: async () => [{ ...tab, pendingUrl: url + '/other' }, { ...tab, incognito: true },
      { ...tab, id: -1 }, { ...tab, url: url + '?other' }],
    update: async () => assert.fail('unexpected activation'),
    create: async options => created.push(options)
  })();
  assert.deepEqual(created, [{ url }]);
});
