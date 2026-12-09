'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { makeReminderWorker } = require('../src/reminder-worker');

test('background reminder worker is isolated, retries, and requires a handshake', async () => {
  const windows = [];
  const timers = new Map();
  let nextTimer = 0;
  class Window extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.dead = false;
      this.loads = [];
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: fn => { this.openHandler = fn; } });
      windows.push(this);
    }
    isDestroyed() { return this.dead; }
    loadURL(url, options) { this.loads.push({ url, options }); return Promise.resolve(); }
    destroy() { this.dead = true; this.emit('closed'); }
  }
  const worker = makeReminderWorker({ BrowserWindow: Window, origin: () => 'https://example.test',
    userAgent: () => 'Synthetic', preloadPath: 'fixture',
    setTimer: (fn, delay) => { const id = ++nextTimer; timers.set(id, { fn, delay }); return id; },
    clearTimer: id => timers.delete(id) });
  worker.start();
  const win = windows[0];
  assert.equal(win.options.show, false);
  assert.equal(win.options.skipTaskbar, true);
  assert.equal(win.options.webPreferences.sandbox, true);
  assert.equal(win.options.webPreferences.contextIsolation, true);
  assert.equal(win.options.webPreferences.nodeIntegration, false);
  assert.equal(win.loads[0].url, 'https://example.test/static/desktop-reminders.html');
  assert.equal(win.loads[0].options.userAgent, 'Synthetic');
  assert.deepEqual(win.openHandler(), { action: 'deny' });
  assert.equal(worker.isReady(), false);
  assert.equal(worker.markReady({}), false);
  assert.equal(timers.size, 1);
  const retry = [...timers.values()][0];
  assert.equal(retry.delay, 60_000);
  retry.fn();
  assert.equal(win.loads.length, 2);
  assert.equal(worker.markReady(win.webContents), true);
  assert.equal(worker.isReady(), true);
  assert.equal(timers.size, 0);
  worker.reload();
  assert.equal(worker.isReady(), false);
  assert.equal(win.loads.length, 3);
  worker.destroy();
  assert.equal(timers.size, 0);
  assert.equal(worker.owns(win.webContents), false);
});
