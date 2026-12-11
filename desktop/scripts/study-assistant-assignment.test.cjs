'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const { runInNewContext } = require('node:vm');

const assistantPath = path.join(__dirname, '../src/study-assistant.js');
const loadModule = createRequire(assistantPath);
const source = readFileSync(assistantPath, 'utf8');
const listing = {
  assignment_selection: 'synthetic-scope',
  assignments: [{ id: '8', course_id: '4', title: 'Synthetic geometry' }],
};

function overlay() {
  const cookies = new EventEmitter();
  const handlers = new Map();
  let window;
  let pending;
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
    isDestroyed() { return this.destroyed; }
    isFocused() { return true; }
    show() {}
    focus() {}
    destroy() { this.destroyed = true; this.emit('closed'); }
    async loadFile(file) { this.webContents.mainFrame = { url: pathToFileURL(file).href }; }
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
    session: { defaultSession: { cookies, async fetch(url, options) {
      // Hold the body to simulate stale data landing even after cancellation.
      const { promise, resolve } = Promise.withResolvers();
      pending = { url, signal: options.signal, resolve };
      return { ok: true, json: () => promise };
    } } },
  };
  const module = {};
  runInNewContext(source, {
    module, require: name => name === 'electron' ? electron : loadModule(name),
    __dirname: path.dirname(assistantPath), URL, AbortController, AbortSignal,
  });
  const assistant = module.exports.makeStudyAssistant({
    origin: () => 'https://app.example.test', userAgent: () => 'Synthetic',
  });
  assistant.toggle();
  const invoke = (name, data) => handlers.get('study-assistant:' + name)({
    sender: window.webContents, senderFrame: window.webContents.mainFrame,
  }, data);
  const change = (cause, removed, cookie = {}) => cookies.emit('changed', {}, {
    domain: '.example.test', name: 'session', ...cookie,
  }, cause, removed);
  return { invoke, change, cookies, assistant, currentRequest: () => pending };
}

test('logout cancels a delayed Canvas list and releases its session watcher', async () => {
  const { invoke, change, cookies, currentRequest } = overlay();
  const result = invoke('list-assignments');
  const request = currentRequest();
  assert.equal(new URL(request.url).pathname, '/api/tutor/assignments');

  change('inserted', false, { domain: '.unrelated.test' });
  change('inserted', false, { name: 'theme' });
  change('overwrite', true);
  change('inserted-no-value-change-overwrite', false);
  assert.equal(request.signal.aborted, false);
  change('explicit', true);
  assert.equal(request.signal.aborted, true);
  assert.equal(cookies.listenerCount('changed'), 0);

  request.resolve(listing);
  const completed = await result;
  assert.equal(completed.cancelled, true);
  assert.equal(completed.assignments, undefined);
});

test('a replacement signed-in cookie cancels a delayed assignment reply', async () => {
  const { invoke, change, assistant, currentRequest } = overlay();
  const listed = invoke('list-assignments');
  currentRequest().resolve(listing);
  const [{ selection }] = (await listed).assignments;
  assert.equal((await invoke('choose-assignment', selection)).assignment.title, 'Synthetic geometry');

  const result = invoke('ask', { question: 'How do I start?', assignment: selection });
  const request = currentRequest();
  assert.equal(new URL(request.url).pathname, '/api/tutor');
  change('overwrite', true);
  change('inserted', false);
  assert.equal(request.signal.aborted, true);

  // Open and sign in again before the old operation's late response arrives.
  assistant.toggle();
  request.resolve({ reply: 'Old synthetic reply', conversation_id: 22 });
  const completed = await result;
  assert.equal(completed.cancelled, true);
  assert.equal(completed.reply, undefined);
  assert.match((await invoke('choose-assignment', selection)).error, /choose an assignment again/);
});
