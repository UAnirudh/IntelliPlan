'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');
const test = require('node:test');
const { makePlaniSetup } = require('../src/plani-setup');

function fixture({ stored = false, canPersist = true } = {}) {
  const windows = [];
  const handlers = new Map();
  const calls = [];
  const visited = [];
  let startup = { supported: true, configured: false, active: false };
  let origin = 'https://planner.example';
  let respond = () => Response.json({ status: 'ok', has_password: true });
  const settings = {};
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {},
        setWindowOpenHandler: handler => { this.popup = handler; },
        session: {
          setPermissionCheckHandler: handler => { this.permissionCheck = handler; },
          setPermissionRequestHandler: handler => { this.permissionRequest = handler; },
        },
      });
      windows.push(this);
    }
    setMenu() {}
    show() {}
    focus() {}
    isMinimized() { return false; }
    isDestroyed() { return this.destroyed === true; }
    close() { this.destroy(); }
    destroy() { this.destroyed = true; this.emit('closed'); }
    async loadFile(file) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
  }

  const setup = makePlaniSetup({
    BrowserWindow,
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    origin: () => origin,
    fetch: (url, options) => {
      calls.push({ url, options });
      return respond();
    },
    readSetting: key => key === 'planiDesktopSetupSeen' ? stored : settings[key],
    writeSetting: (key, value) => {
      if (canPersist) {
        if (key === 'planiDesktopSetupSeen') stored = value;
        else settings[key] = value;
      }
      return canPersist;
    },
    getStartup: () => startup,
    setStartup: enabled => (startup = { supported: true, configured: enabled, active: enabled }),
    openPath: value => visited.push(value),
  });
  function invoke(action, value, event) {
    const { webContents } = windows.at(-1);
    return handlers.get('plani-setup:' + action)(
      event || { sender: webContents, senderFrame: webContents.mainFrame }, value);
  }
  return {
    setup, windows, calls, visited, invoke,
    setResponse: response => { respond = response; },
    setOrigin: value => { origin = value; },
  };
}

test('first-run completion persists without enabling startup and setup can reopen later', () => {
  const { setup, windows, invoke } = fixture();
  setup.showFirstRun();
  setup.showFirstRun();
  assert.equal(windows.length, 1);
  assert.deepEqual(invoke('finish'), {});
  assert.equal(windows[0].destroyed, true);
  setup.showFirstRun();
  assert.equal(windows.length, 1);
  setup.show();
  assert.equal(windows.length, 2);
});

test('completion failure keeps setup open so the student can retry', () => {
  const { setup, windows, invoke } = fixture({ canPersist: false });
  setup.showFirstRun();
  assert.equal(invoke('finish').error, 'Could not save setup. Try again.');
  assert.equal(windows[0].isDestroyed(), false);
});

test('scheduled preferences require the cookie session proof, kept out of the renderer', async () => {
  const { setup, invoke, calls, setResponse, setOrigin } = fixture();
  setup.show();
  assert.ok((await invoke('set-scheduled-preference', 'auto')).error);
  assert.equal(calls.length, 0);
  const proof = 'b'.repeat(64);
  const data = { mode: 'ask', available: true, timezone: 'America/Los_Angeles', proof };
  setResponse(() => Response.json(data));
  assert.deepEqual(await invoke('scheduled-preference'), {
    mode: data.mode, timezone: data.timezone, available: data.available,
  });
  assert.ok((await invoke('set-scheduled-preference', 'invalid')).error);
  setResponse(() => Response.json({ ...data, mode: 'auto' }));
  assert.equal((await invoke('set-scheduled-preference', 'auto')).mode, 'auto');
  assert.equal(calls.at(-1).options.method, 'POST');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { mode: 'auto', proof });
  assert.equal(calls.at(-1).options.credentials, 'include');
  setOrigin('https://other.example');
  assert.ok((await invoke('set-scheduled-preference', 'ask')).error);
  assert.equal(calls.length, 2);
});

test('study offers default to Off and an account change cannot inherit or save another account’s choice', async () => {
  const { setup, invoke, calls, setResponse } = fixture();
  setup.show();
  const data = { available: true, manual_start: true, scope: 'a'.repeat(64) };
  setResponse(() => Response.json(data));
  assert.deepEqual(await invoke('proactive-preference'), { mode: 'off', manualStart: true, prepareCanvas: false, prepareShared: false });
  assert.deepEqual(await invoke('set-proactive-preference', 'gentle'), { mode: 'gentle', manualStart: true, prepareCanvas: false, prepareShared: false });
  assert.ok(calls.every(call => !call.options.method && !call.options.body));
  setResponse(() => Response.json({ ...data, scope: 'b'.repeat(64) }));
  assert.match((await invoke('set-proactive-preference', 'active')).error, /account changed/);
  assert.equal((await invoke('proactive-preference')).mode, 'off');
  setResponse(() => Response.json(data));
  assert.equal((await invoke('proactive-preference')).mode, 'gentle');
});

test('account status uses the desktop cookie session and returns only its verified state', async () => {
  const { setup, invoke, calls, setResponse } = fixture();
  setup.show();
  assert.deepEqual(await invoke('status'), {
    account: 'signed-in', startup: { supported: true, configured: false, active: false },
  });
  assert.equal(calls[0].url, 'https://planner.example/api/auth/password/status');
  assert.equal(calls[0].options.credentials, 'include');
  assert.equal(calls[0].options.redirect, 'error');
  setResponse(() => Response.json({ status: 'error', message: 'Sign in first.' }, { status: 401 }));
  assert.equal((await invoke('status')).account, 'signed-out');
  setResponse(() => new Response('<html>Unauthorized</html>', { status: 401 }));
  assert.equal((await invoke('status')).account, 'unavailable');
  setResponse(() => { throw new Error('Offline'); });
  assert.equal((await invoke('status')).account, 'unavailable');
});

test('account status discards responses for the old target or a closed setup window', async () => {
  const { setup, invoke, calls, setResponse, setOrigin } = fixture();
  setup.show();
  let complete;
  setResponse(() => new Promise(resolve => { complete = resolve; }));
  const pending = invoke('status');
  setOrigin('https://new.example');
  complete(Response.json({ status: 'ok', has_password: true }));
  assert.equal((await pending).account, 'unavailable');
  const closing = invoke('status');
  setup.close();
  assert.equal(calls.at(-1).options.signal.aborted, true);
  complete(Response.json({ status: 'ok', has_password: true }));
  assert.equal((await closing).account, 'unavailable');
});

test('setup IPC rejects foreign frames and paths, and enables startup only on an explicit boolean', () => {
  const { setup, windows, invoke, visited } = fixture();
  setup.show();
  const [window] = windows;
  const { webContents } = window;
  assert.equal(window.options.webPreferences.sandbox, true);
  assert.equal(window.options.webPreferences.contextIsolation, true);
  assert.equal(window.options.webPreferences.nodeIntegration, false);
  assert.equal(window.permissionCheck(), false);
  assert.deepEqual(window.popup(), { action: 'deny' });
  assert.ok(invoke('startup', true, { sender: {}, senderFrame: webContents.mainFrame }).error);
  assert.ok(invoke('startup', true, { sender: webContents, senderFrame: { ...webContents.mainFrame } }).error);
  assert.ok(invoke('startup', 'true').error);
  assert.ok(invoke('open', 'https://other.example').error);
  assert.ok(invoke('open', 'constructor').error);
  assert.deepEqual(invoke('open', 'signIn'), {});
  assert.deepEqual(invoke('open', 'learningNotes'), {});
  assert.deepEqual(visited, ['/login', '/settings/learning-notes']);
  assert.equal(invoke('startup', true).startup.active, true);
  assert.equal(invoke('startup', false).startup.active, false);
});

test('preparing Canvas requires verified automatic starts and is scoped to the account', async () => {
  const { setup, invoke, setResponse } = fixture();
  setup.show();
  const data = { available: true, manual_start: true, scope: 'a'.repeat(64) };
  setResponse(() => Response.json(data));
  await invoke('proactive-preference');
  assert.ok((await invoke('prepare-canvas', true)).error);
  assert.equal((await invoke('prepare-shared', true)).prepareShared, true);
  data.manual_start = false;
  assert.equal((await invoke('prepare-canvas', true)).prepareCanvas, true);
  assert.equal((await invoke('set-proactive-preference', 'gentle')).prepareCanvas, true);
  data.scope = 'b'.repeat(64);
  assert.match((await invoke('prepare-canvas', true)).error, /account changed/);
  assert.equal((await invoke('proactive-preference')).prepareCanvas, false);
  assert.equal((await invoke('proactive-preference')).prepareShared, false);
  data.scope = 'a'.repeat(64);
  assert.equal((await invoke('proactive-preference')).prepareCanvas, true);
  assert.equal((await invoke('prepare-canvas', false)).prepareCanvas, false);
});
