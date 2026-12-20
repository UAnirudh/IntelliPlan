const assert = require('node:assert/strict');
const { test } = require('node:test');
const { makeBrowserPairDialog, makePairService } = require('../src/browser-pair');

test('concurrent opens and retries keep one comparison code', async () => {
  let checks = 0, starts = 0;
  const messages = [];
  const service = {
    status: async () => ++checks < 3 ? null : { pairId: 'id', label: 'School' },
    start: async () => { starts++; return { comparison: '012345' }; },
  };
  const dialog = {
    showMessageBox: async ({ message }) => {
      messages.push(message);
      return { response: messages.length > 3 ? 1 : 0 };
    },
  };
  const open = makeBrowserPairDialog({ dialog, service });
  await Promise.all([open(), open()]);
  assert.equal(starts, 1);
  assert.equal(messages.length, 3);
  assert.match(messages[0], /012345/);
  assert.equal(messages[0], messages[1]);
  assert.match(messages[2], /School/);
});

test('a network failure preserves registration and never initiates a new pair', async () => {
  const calls = [], messages = [];
  const service = makePairService({
    load: async () => 's'.repeat(43),
    save: async () => calls.push('save'),
    post: async action => { calls.push(action); throw new Error('private'); },
  });
  const dialog = { showMessageBox: async options => messages.push(options) };
  await makeBrowserPairDialog({ dialog, service })();
  assert.deepEqual(calls, ['status']);
  assert.equal(messages.length, 1);
  assert.doesNotMatch(JSON.stringify(messages), /private/);
});

test('invalid comparison responses are discarded before secure storage', async () => {
  const saved = [];
  const service = makePairService({
    load: async () => null,
    save: async value => saved.push(value),
    post: async () => ({ registration: 'x'.repeat(43), comparison: 'invalid' }),
  });
  await assert.rejects(service.start());
  assert.deepEqual(saved, []);
});
