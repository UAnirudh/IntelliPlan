'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../../static/js/ip-desktop-feed.js'), 'utf8');

function setup(bridge) {
  const storage = new Map([['ip_desktopInstallId', 'synthetic-install']]);
  const notifications = [];
  const requests = [];
  const window = { intelliplan: { isDesktop: true, notify: item => notifications.push(item), ...bridge } };
  const localStorage = { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) };
  const fetch = async url => {
    requests.push(url);
    return { ok: true, json: async () => ({ notifications: [{ id: 42, title: 'Synthetic reminder', body: 'Study', url: '/active' }] }) };
  };
  vm.runInNewContext(source, { window, localStorage, fetch, setTimeout() {}, setInterval() {}, console, Promise, Set });
  return { poll: window.IPDesktopFeed.poll, notifications, requests, storage };
}

test('a ready background worker suppresses the page poller', async () => {
  const fixture = setup({ backgroundReminders: async () => true });
  await fixture.poll();
  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.notifications.length, 0);
});

test('the worker polls the same install and suppresses repeated reminders', async () => {
  let ready = 0;
  const fixture = setup({ isReminderWorker: true, reminderWorkerReady: async () => { ready++; } });
  await fixture.poll();
  await fixture.poll();
  assert.equal(ready, 1);
  assert.equal(fixture.requests.length, 2);
  assert.match(fixture.requests[0], /install=synthetic-install/);
  assert.equal(fixture.notifications.length, 1);
  assert.equal(fixture.notifications[0].id, 42);
});

test('a failed or unavailable worker keeps the existing page fallback', async () => {
  for (const bridge of [{}, { backgroundReminders: async () => false },
    { backgroundReminders: async () => { throw new Error('unavailable'); } }]) {
    const fixture = setup(bridge);
    await fixture.poll();
    assert.equal(fixture.notifications.length, 1);
  }
});
