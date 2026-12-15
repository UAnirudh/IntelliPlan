'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');

const modulePath = path.join(__dirname, '../src/study-assistant.js');
const source = fs.readFileSync(modulePath, 'utf8');
const loadModule = createRequire(modulePath);
const running = { id: 102, state: 'running', planned_minutes: 30, title: 'Synthetic planned session' };

function fixture() {
  const calls = [];
  const timers = new Set();
  let next;
  let notified = 0;
  let dismissed = 0;
  let click;
  let current = running;
  const electron = {
    ipcMain: { handle() {} },
    session: { defaultSession: { async fetch(url, options) {
      const endpoint = new URL(url).pathname;
      calls.push({ endpoint, options });
      return endpoint.endsWith('/current') ? Response.json({ session: current }) : next();
    } } },
  };
  const module = {};
  runInNewContext(source, {
    module, require: name => name === 'electron' ? electron : loadModule(name),
    __dirname: path.dirname(modulePath), URL, AbortController, AbortSignal, performance,
    setInterval(callback) { timers.add(callback); return callback; },
    clearInterval(callback) { timers.delete(callback); },
  });
  const assistant = module.exports.makeStudyAssistant({
    origin: () => 'https://fixture.example',
    userAgent: () => 'Synthetic',
    onScheduledStart(open) {
      click = open;
      notified++;
      return () => { dismissed++; };
    },
  });
  return { assistant, calls, timers, notified: () => notified,
    dismissed: () => dismissed, clickNotice: () => click(),
    setResult: callback => { next = callback; }, setCurrent: value => { current = value; } };
}

test('one background scheduled request owns a confirmed timer and sends one notice', async () => {
  const { assistant, calls, timers, notified, setResult } = fixture();
  let respond;
  setResult(() => new Promise(resolve => { respond = resolve; }));
  const primary = assistant.checkScheduled();
  await assistant.checkScheduled();
  assert.equal(calls.length, 1);
  respond(Response.json({ started: true, session: running }));
  await primary;
  assert.equal(calls.length, 2);
  assert.equal(notified(), 1);
  assert.equal(timers.size, 1);
  await assistant.checkScheduled();
  assert.equal(calls.length, 2);
  assistant.cancelScheduled();
  assert.equal(timers.size, 0);
});

test('a canceled or offline request never starts a local timer, and reconnect can try again', async () => {
  const { assistant, calls, timers, notified, setResult, setCurrent } = fixture();
  let respond;
  setResult(() => new Promise(resolve => { respond = resolve; }));
  const pending = assistant.checkScheduled();
  assistant.cancelScheduled();
  assert.equal(calls[0].options.signal.aborted, true);
  respond(Response.json({ started: true, session: running }));
  await pending;
  assert.equal(calls.length, 1);
  assert.equal(timers.size, 0);
  setResult(() => { throw new Error('Offline'); });
  await assistant.checkScheduled();
  assert.equal(notified(), 0);

  setResult(() => Response.json({ started: true, session: running }));
  setCurrent({ ...running, id: 103 });
  await assistant.checkScheduled();
  assert.equal(timers.size, 0);
  assert.equal(notified(), 0);
  setCurrent(running);
  await assistant.checkScheduled();
  assert.equal(notified(), 1);
  assert.equal(timers.size, 1);
});

test('scheduled notices recheck session identity and are dismissed once on lock', async () => {
  const { assistant, calls, setCurrent, setResult, dismissed, clickNotice } = fixture();
  setResult(() => Response.json({ started: true, session: running }));
  await assistant.checkScheduled();
  setCurrent({ ...running, id: 103 });
  await clickNotice();
  assert.equal(calls.length, 3);
  assistant.suspend();
  assert.equal(dismissed(), 1);
  await clickNotice();
  assert.equal(calls.length, 3);
});
