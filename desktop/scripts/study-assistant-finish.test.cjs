'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');

const assistantPath = path.join(__dirname, '../src/study-assistant.js');
const loadModule = createRequire(assistantPath);
const source = fs.readFileSync(assistantPath, 'utf8');

async function finishWith(action, finishResult) {
  const next = { title: 'Synthetic geometry', task_id: 'task', planned_minutes: 25 };
  const runningSession = { ...next, id: 92, state: 'running' };
  const handlers = new Map();
  const posts = [];
  let active = null;
  let window;
  class Window extends EventEmitter {
    constructor() {
      super();
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        session: {
          setPermissionCheckHandler() {}, setPermissionRequestHandler() {},
          setDisplayMediaRequestHandler() {},
        },
      });
      window = this;
    }

    setMenu() {}
    hide() {}
    setBounds() {}
    setContentProtection() {}
    isDestroyed() { return false; }
    show() {}
    focus() {}
    async loadFile(file) { this.webContents.mainFrame = { url: loadModule('node:url').pathToFileURL(file).href }; }
  }

  const display = { id: 1, workArea: { x: 0, y: 0, width: 1200, height: 800 } };
  const electron = {
    BrowserWindow: Window,
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    screen: {
      getAllDisplays: () => [display],
      getDisplayNearestPoint: () => display,
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    },
    session: { defaultSession: { async fetch(url, options) {
      let data;
      switch (new URL(url).pathname) {
        case '/api/active/current': data = { session: active, supports_atomic_start: true }; break;
        case '/api/active/next': data = { next }; break;
        case '/api/active/start': active = runningSession; data = { session: active }; break;
        case '/api/active/92/finish': posts.push(JSON.parse(options.body)); data = finishResult; break;
        default: assert.fail('Unexpected request ' + url);
      }
      return { ok: true, json: async () => data };
    } } },
  };
  const module = {};
  runInNewContext(source, {
    module, require: name => name === 'electron' ? electron : loadModule(name),
    __dirname: path.dirname(assistantPath), URL, AbortController, AbortSignal, performance,
    setInterval() {}, clearInterval() {},
  });
  const assistant = module.exports.makeStudyAssistant({
    origin: () => 'https://example.test', userAgent: () => 'Synthetic',
  });
  assistant.toggle();
  const invoke = (name, data) => handlers.get('study-assistant:' + name)({
    sender: window.webContents, senderFrame: window.webContents.mainFrame,
  }, data);
  assert.equal((await invoke('plan')).canStart, true);
  assert.equal((await invoke('start-study')).view.managed, true);
  const result = await invoke('update-study', action);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].completed, action === 'complete');
  return { result, managed: assistant.hasManagedSession() };
}

test('overlay reports that completion saved but the plan update failed', async () => {
  const { result, managed } = await finishWith('complete', {
    session: { id: 92, state: 'completed' }, plan_update: 'unavailable',
  });
  assert.equal(result.outcome, 'completed');
  assert.equal(result.finished, true);
  assert.equal(result.refresh, true);
  assert.match(result.notice, /plan could not be updated/);
  assert.equal(managed, false);
});

test('overlay reports the actual outcome when a concurrent finish won', async () => {
  const { result, managed } = await finishWith('complete', { session: { id: 92, state: 'abandoned' } });
  assert.equal(result.outcome, 'abandoned');
  assert.match(result.notice, /without completion/);
  assert.equal(managed, false);
});

test('overlay refreshes after an unconfirmed response without reporting success', async () => {
  for (const session of [{ id: 92, state: 'running' }, { id: 93, state: 'completed' }, null]) {
    const { result, managed } = await finishWith('complete', { session });
    assert.equal(result.finished, undefined);
    assert.equal(result.refresh, true);
    assert.match(result.error, /could not confirm/);
    assert.equal(managed, true);
  }
});
