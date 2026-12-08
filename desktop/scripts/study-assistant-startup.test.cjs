'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { runInNewContext } = require('node:vm');

const mainPath = path.join(__dirname, '../src/main.js');
const mainCode = fs.readFileSync(mainPath, 'utf8');

async function boot(args, options = {}) {
  const windows = [];
  const trays = [];
  const barPreferences = [];
  const app = Object.assign(new EventEmitter(), {
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    isDefaultProtocolClient: () => true,
    getPath: () => __dirname,
    getName: () => 'IntelliPlan',
    getVersion: () => '1.0.1',
  });
  class Window extends EventEmitter {
    constructor() {
      super();
      this.visible = false;
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        session: { setPermissionRequestHandler() {} },
      });
      windows.push(this);
    }

    isDestroyed() { return false; }
    loadURL(url) {
      this.url = url;
      this.emit('ready-to-show');
    }

    show() { this.visible = true; }
  }
  class Tray extends EventEmitter {
    constructor() {
      super();
      trays.push(this);
    }

    setToolTip() {}
    setContextMenu() {}
  }

  const electron = {
    app, BrowserWindow: Window, Tray,
    nativeImage: { createFromPath: () => ({ resize() { return this; }, setTemplateImage() {} }) },
    Menu: { buildFromTemplate: items => items, setApplicationMenu() {} },
    globalShortcut: { register() {}, isRegistered: () => false },
    ipcMain: { handle() {} }, screen: new EventEmitter(), powerMonitor: new EventEmitter(),
  };
  runInNewContext(mainCode, {
    require(name) {
      if (name === 'electron') return electron;
      if (name === 'node:fs') return { ...fs, readFileSync: () => JSON.stringify(options) };
      if (name === './updater') return { status: () => ({}), start() {} };
      if (name === './study-assistant') return { makeStudyAssistant: () => ({
        setBar: value => barPreferences.push(value),
        reposition() {}, suspend() {}, restoreBar() {},
      }) };
      return require(name.startsWith('.') ? path.resolve(path.dirname(mainPath), name) : name);
    },
    __dirname: path.dirname(mainPath),
    process: { argv: ['electron', '.', ...args], env: {}, platform: 'win32', on() {} },
    console, URL,
    setTimeout() {}, clearTimeout() {}, setInterval() {},
  });
  await Promise.resolve();
  return { windows, trays, barPreferences };
}

test('background login keeps the tray without a web renderer when the Study Bar is hidden', async () => {
  const { windows, trays, barPreferences } = await boot(['--intelliplan-background'], { studyBar: false });
  assert.equal(trays.length, 1);
  assert.equal(windows.length, 0);
  assert.deepEqual(barPreferences, [false]);

  trays[0].emit('click');
  assert.equal(windows.length, 1);
  assert.equal(windows[0].visible, true);
  assert.equal(windows[0].url, 'https://intelliplan.tech');
});

test('background login can show the Study Bar without opening the main web app', async () => {
  const { windows, trays, barPreferences } = await boot(['--intelliplan-background']);
  assert.equal(trays.length, 1);
  assert.equal(windows.length, 0);
  assert.deepEqual(barPreferences, [true]);
});

test('normal startup shows the full app and offers the Study Bar by default', async () => {
  const { windows, barPreferences } = await boot([]);
  assert.equal(windows.length, 1);
  assert.equal(windows[0].visible, true);
  assert.deepEqual(barPreferences, [true]);
});
