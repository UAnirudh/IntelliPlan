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
  const reminderActions = [];
  const setupActions = [];
  const scheduledActions = [];
  const timeouts = [];
  const cookies = new EventEmitter();
  const notificationActions = [];
  const handlers = new Map();
  const workerContents = { mainFrame: { url: 'https://intelliplan.tech/static/desktop-reminders.html' } };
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
        mainFrame: { url: '' },
      });
      windows.push(this);
    }

    isDestroyed() { return false; }
    loadURL(url) {
      this.url = url;
      this.webContents.mainFrame.url = url;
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
    setContextMenu(menu) { this.menu = menu; }
  }
  class Notification {
    static isSupported() { return true; }
    constructor(payload) { this.payload = payload; }
    on() {}
    show() { notificationActions.push(this.payload); }
  }

  const electron = {
    app, BrowserWindow: Window, Tray, Notification,
    nativeImage: { createFromPath: () => ({ resize() { return this; }, setTemplateImage() {} }) },
    Menu: { buildFromTemplate: items => items, setApplicationMenu() {} },
    globalShortcut: { register() {}, isRegistered: () => false },
    ipcMain: { handle(name, handler) { handlers.set(name, handler); } }, screen: new EventEmitter(),
    powerMonitor: Object.assign(new EventEmitter(), { getSystemIdleState: () => options.idleState }),
    session: { defaultSession: { cookies, setPermissionRequestHandler() {} } },
  };
  runInNewContext(mainCode, {
    require(name) {
      if (name === 'electron') return electron;
      if (name === 'node:fs') return { ...fs, readFileSync: () => JSON.stringify(options),
        existsSync: options.noTray ? () => false : fs.existsSync };
      if (name === './updater') return { status: () => ({}), start() {} };
      if (name === './reminder-worker') return { makeReminderWorker: () => ({
        start: () => reminderActions.push('start'), reload: () => reminderActions.push('reload'),
        destroy: () => reminderActions.push('destroy'), isReady: () => true,
        owns: contents => contents === workerContents,
        target: () => 'https://intelliplan.tech/static/desktop-reminders.html',
        markReady: () => true,
      }) };
      if (name === './study-assistant') return { makeStudyAssistant: () => ({
        setBar: value => barPreferences.push(value),
        checkScheduled: () => scheduledActions.push('check'),
        cancelScheduled: () => scheduledActions.push('cancel'),
        reposition() {}, suspend() {}, restoreBar() {},
      }) };
      if (name === './plani-setup') return { makePlaniSetup: () => ({
        showFirstRun: () => setupActions.push('first-run'), show: () => setupActions.push('show'),
        close: () => setupActions.push('close'),
      }) };
      return require(name.startsWith('.') ? path.resolve(path.dirname(mainPath), name) : name);
    },
    __dirname: path.dirname(mainPath),
    process: { argv: ['electron', '.', ...args], env: {}, platform: 'win32', on() {} },
    console, URL,
    setTimeout(callback) { timeouts.push(callback); }, clearTimeout() {}, setInterval() {},
  });
  await Promise.resolve();
  return { windows, trays, barPreferences, reminderActions, setupActions, notificationActions, handlers,
    workerContents, scheduledActions, timeouts, cookies, powerMonitor: electron.powerMonitor };
}

test('background login starts reminder polling without opening the main window', async () => {
  const { windows, trays, barPreferences, reminderActions, setupActions } =
    await boot(['--intelliplan-background'], { studyBar: false });
  assert.equal(trays.length, 1);
  assert.equal(windows.length, 0);
  assert.deepEqual(reminderActions, ['start']);
  assert.deepEqual(barPreferences, [false]);
  assert.deepEqual(setupActions, []);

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

test('background study polling runs without a window and pauses on screen lock', async () => {
  const { windows, scheduledActions, timeouts, powerMonitor } =
    await boot(['--intelliplan-background'], { studyBar: false, idleState: 'active' });
  assert.equal(windows.length, 0);
  await timeouts[0]();
  assert.deepEqual(scheduledActions, ['check']);
  powerMonitor.emit('lock-screen');
  await timeouts[0]();
  assert.deepEqual(scheduledActions, ['check']);
  powerMonitor.emit('unlock-screen');
  await timeouts[0]();
  assert.deepEqual(scheduledActions, ['check', 'check']);

  const idle = await boot(['--intelliplan-background'], { idleState: 'idle' });
  await idle.timeouts[0]();
  assert.deepEqual(idle.scheduledActions, []);
});

test('only a real change to the current auth cookie cancels scheduled clock ownership', async () => {
  const { scheduledActions, timeouts, cookies } =
    await boot(['--intelliplan-background'], { studyBar: false, idleState: 'active' });
  const auth = { name: 'session', domain: 'intelliplan.tech', hostOnly: true };
  const change = (cause, removed, cookie = auth) => cookies.emit('changed', {}, cookie, cause, removed);
  await timeouts[0]();
  change('overwrite', true);
  change('inserted-no-change-overwrite', false);
  change('overwrite', true);
  change('inserted-no-value-change-overwrite', false);
  change('inserted', false, { ...auth, name: 'theme' });
  change('explicit', true, { ...auth, domain: 'unrelated.test' });
  assert.deepEqual(scheduledActions, ['check']);

  change('overwrite', true);
  change('inserted', false);
  assert.deepEqual(scheduledActions, ['check', 'cancel']);
  await timeouts[0]();
  change('explicit', true);
  assert.deepEqual(scheduledActions, ['check', 'cancel', 'check', 'cancel']);
  await timeouts[0]();
  change('expired-overwrite', true, { ...auth, name: 'remember_token' });
  assert.deepEqual(scheduledActions, ['check', 'cancel', 'check', 'cancel', 'check', 'cancel']);
});

test('normal startup offers the Study Bar and first-run setup, with tray re-entry', async () => {
  const { windows, trays, barPreferences, setupActions } = await boot([]);
  assert.equal(windows.length, 1);
  assert.equal(windows[0].visible, true);
  assert.deepEqual(barPreferences, [true]);
  assert.deepEqual(setupActions, ['first-run']);
  trays[0].menu.find(item => item.label === 'Plani setup…').click();
  assert.deepEqual(setupActions, ['first-run', 'show']);
});

test('without a tray the app does not leave an invisible reminder worker running', async () => {
  const { windows, trays, reminderActions } = await boot(['--intelliplan-background'], { noTray: true, studyBar: false });
  assert.equal(trays.length, 0);
  assert.equal(windows.length, 1);
  assert.equal(windows[0].visible, true);
  assert.deepEqual(reminderActions, []);
});

test('only trusted app and worker frames can notify, and simultaneous polls do not duplicate', async () => {
  const { windows, handlers, workerContents, notificationActions } = await boot([]);
  const main = windows[0].webContents;
  const mainEvent = { sender: main, senderFrame: main.mainFrame };
  const workerEvent = { sender: workerContents, senderFrame: workerContents.mainFrame };
  const notify = handlers.get('notify');
  const payload = { id: 7, title: 'Synthetic reminder', body: 'Study', url: '/active' };
  assert.equal(notify({ sender: {}, senderFrame: {} }, payload), false);
  assert.equal(handlers.get('app:reminder-worker-active')(mainEvent), true);
  assert.equal(handlers.get('app:reminder-worker-ready')(workerEvent), true);
  assert.equal(notify(mainEvent, payload), true);
  assert.equal(notify(workerEvent, payload), true);
  assert.equal(notificationActions.length, 1);
  assert.equal(notify(workerEvent, { ...payload, id: 8 }), true);
  assert.equal(notificationActions.length, 2);
});
