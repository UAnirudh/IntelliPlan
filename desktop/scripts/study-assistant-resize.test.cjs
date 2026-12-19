'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const { runInNewContext } = require('node:vm');

const modulePath = path.join(__dirname, '../src/study-assistant.js');
const loadModule = createRequire(modulePath);
const source = fs.readFileSync(modulePath, 'utf8');

function fixture(options = {}) {
  const handlers = new Map();
  const display = { id: 1, workArea: { x: -1200, y: 30, width: 1200, height: 800 } };
  let window;
  class Window extends EventEmitter {
    constructor({ x, y, width, height }) {
      super();
      this.setBounds({ x, y, width, height });
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        send(channel, payload) { this.emit(channel, payload); },
        session: {
          setPermissionCheckHandler() {}, setPermissionRequestHandler() {},
          setDisplayMediaRequestHandler() {},
        },
      });
      window = this;
    }
    setMenu() {}
    hide() { this.visible = false; }
    isVisible() { return this.visible; }
    setBounds(bounds) { this.bounds = { ...bounds }; }
    getBounds() { return this.bounds; }
    setContentProtection() {}
    isDestroyed() { return false; }
    show() { this.visible = true; }
    focus() { this.focused = true; }
    isFocused() { return this.focused; }
    showInactive() { this.visible = true; }
    async loadFile(file) { this.webContents.mainFrame = { url: pathToFileURL(file).href }; }
  }
  const electron = {
    BrowserWindow: Window,
    session: { defaultSession: { cookies: new EventEmitter(),
      fetch: options.fetch || (async () => Response.json({ clock: null })) } },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    screen: {
      getAllDisplays: () => [display],
      getDisplayNearestPoint: () => display,
      getDisplayMatching: () => display,
      getCursorScreenPoint: () => ({ x: -600, y: 100 }),
    },
  };
  const module = {};
  runInNewContext(source, {
    module, require: name => name === 'electron' ? electron : loadModule(name),
    __dirname: path.dirname(modulePath), AbortController, AbortSignal, URL,
  });
  const assistant = module.exports.makeStudyAssistant({
    origin: () => 'https://fixture.example', userAgent: () => 'Test', ...options,
  });
  assistant.setBar(true);
  const invoke = (name, args, senderFrame = window.webContents.mainFrame) =>
    handlers.get('study-assistant:' + name)({ sender: window.webContents, senderFrame }, args);
  return { assistant, display, invoke, window };
}

test('panel sizing honors work area limits and retains preferred size across compact and layout changes', async () => {
  const { assistant, display, invoke, window } = fixture();
  assert.equal(window.bounds.width, 246);
  assert.ok((await invoke('resize', { dx: 100, dy: 100 })).error, 'bar cannot resize');
  await invoke('expand');
  assert.equal(window.bounds.width, 390);
  assert.ok((await invoke('resize', { dx: 100, dy: 100 }, { url: window.webContents.mainFrame.url })).error);
  assert.ok((await invoke('resize', { dx: Infinity, dy: 0 })).error);
  await invoke('resize', { dx: 125, dy: -1000 });
  assert.equal(window.bounds.width, 515);
  assert.equal(window.bounds.height, 420);
  await invoke('layout', 'expanded');
  assert.equal(window.bounds.height, 420);
  assistant.dismiss();
  assert.equal(window.bounds.width, 246);
  assert.equal(window.bounds.height, 40);
  await invoke('expand');
  assert.equal(window.bounds.width, 515);
  assert.equal(window.bounds.height, 420);

  display.workArea = { x: 90, y: 60, width: 300, height: 350 };
  assistant.reposition();
  assert.deepEqual(window.bounds, { x: 90, y: 60, width: 300, height: 350 });
  display.workArea = { x: -1200, y: 30, width: 1200, height: 800 };
  assistant.reposition();
  assert.deepEqual(window.bounds, { x: -515, y: 60, width: 515, height: 420 });
  await invoke('resize', { reset: true });
  assert.equal(window.bounds.width, 390);
  assert.equal(window.bounds.height, 510);
});

test('panel text size is validated, can be restored in a fresh assistant, and is isolated from the bar', async () => {
  let saved = 'corrupt-setting';
  let writable = true;
  let writes = 0;
  const preferences = {
    readTextSize: () => saved,
    writeTextSize(value) {
      if (!writable) return false;
      saved = value;
      writes++;
      return true;
    },
  };
  const { invoke } = fixture(preferences);
  assert.ok((await invoke('text-size', 'large')).error, 'compact bar cannot change text size');
  await invoke('expand');
  assert.equal((await invoke('text-size')).textSize, 'default');
  assert.ok((await invoke('text-size', { value: 'large' })).error);
  assert.ok((await invoke('text-size', '400px')).error);
  assert.equal(writes, 0);
  assert.equal((await invoke('text-size', 'extra-large')).textSize, 'extra-large');
  const fresh = fixture(preferences);
  await fresh.invoke('expand');
  assert.equal((await fresh.invoke('text-size')).textSize, 'extra-large');
  writable = false;
  assert.match((await fresh.invoke('text-size', 'default')).error, /Could not save/);
  assert.equal((await fresh.invoke('text-size')).textSize, 'extra-large');
});

test('panel expansion near the screen edge keeps the whole window visible', async () => {
  const { invoke, window } = fixture();
  await invoke('expand');
  window.setBounds({ x: -400, y: 300, width: 390, height: 510 });
  await invoke('resize', { dx: 2000, dy: 2000 });
  assert.deepEqual(window.bounds, { x: -1200, y: 30, width: 1200, height: 800 });
  window.focused = false;
  assert.ok((await invoke('resize', { dx: -25, dy: -25 })).error);
});

test('bar opens only supported quick tools and receives an empty clock on return', async () => {
  const { assistant, invoke, window } = fixture();
  const tools = [], clocks = [];
  window.webContents.on('study-assistant:quick-tool', tool => tools.push(tool));
  window.webContents.on('study-assistant:bar-clock', clock => clocks.push(clock));
  await Promise.resolve();
  for (const tool of ['voice', 'screen', 'record', { tool: 'voice' }]) {
    await invoke('expand', tool);
    assistant.dismiss();
    await Promise.resolve();
  }
  assert.deepEqual(tools, ['voice', 'screen']);
  assert.deepEqual(clocks, [null, null, null, null, null]);
});

test('a shared clock response cannot survive sign-out or expose course details', async () => {
  let resolve;
  const { assistant, window } = fixture({ fetch: () => new Promise(done => { resolve = done; }) });
  const clocks = [];
  window.webContents.on('study-assistant:bar-clock', clock => clocks.push(clock));
  await Promise.resolve();
  assistant.cancelScheduled();
  resolve(Response.json({ clock: { state: 'running', seconds: 50, title: 'Private' } }));
  await new Promise(done => setImmediate(done));
  assert.ok(clocks.every(clock => clock === null));
});

test('compact clock strips all extra fields and rejects invalid times', async () => {
  for (const seconds of [45, -1, '123', 5.5]) {
    const { window } = fixture({ fetch: async () => Response.json({
      clock: { state: 'paused', seconds, id: 23, title: 'Private' },
    }) });
    const clocks = [];
    window.webContents.on('study-assistant:bar-clock', clock => clocks.push(clock));
    await new Promise(done => setImmediate(done));
    assert.equal(clocks.length, 2);
    assert.deepEqual(clocks[1] && { ...clocks[1] },
      seconds === 45 ? { state: 'paused', seconds: 45, shared: true } : null);
  }
});

test('study bar limits progress to managed clocks and clears the goal at release', () => {
  const elements = new Map();
  function getElementById(id) {
    if (!elements.has(id)) elements.set(id, {
      dataset: {}, addEventListener() {}, querySelector: () => ({}),
      toggleAttribute(name, value) { this[name] = value; },
      setAttribute(name, value) { this[name] = value; },
    });
    return elements.get(id);
  }
  let render;
  const studyAssistant = {
    onBarClock(listener) { render = listener; },
    onStudyOffer() {},
    studyOfferStatus: async () => ({ visible: false }),
  };
  runInNewContext(fs.readFileSync(path.join(__dirname, '../src/study-assistant-bar-renderer.js'), 'utf8'), {
    window: { studyAssistant, addEventListener() {} },
    document: { getElementById }, performance,
    setTimeout() {}, clearTimeout() {}, clearInterval() {}, setInterval() {},
  });
  const clock = { control: 'test', state: 'paused', minutes: 10, seconds: 300 };
  const button = getElementById('bar-toggle');
  const arc = getElementById('progress-bar');
  for (const [seconds, expected] of [[300, '5m left'], [539, '2m left'], [540, '1m left'], [541, '59s left'], [599, '1s left'], [600, 'Goal met'], [605, 'Goal met']]) {
    render({ ...clock, state: 'running', seconds });
    assert.equal(getElementById('clock-caption').textContent, expected);
  }

  render(clock);
  assert.equal(getElementById('clock-caption').textContent, 'Paused');

  render({ ...clock, shared: true, state: 'running' });
  assert.equal(getElementById('clock-caption').textContent, 'Saved');

  render(null);
  assert.equal(getElementById('clock-caption').textContent, '');

  render(clock);
  assert.equal(arc['stroke-dashoffset'], '50');
  assert.match(getElementById('expand').title, /5 min left/);
  for (const seconds of [600, 660]) {
    render({ ...clock, seconds });
    assert.equal(arc['stroke-dashoffset'], '0');
    assert.equal(button['data-complete'], true);
    assert.match(getElementById('expand')['aria-label'], /Goal reached/);
    assert.equal(button['aria-label'], 'Resume timer');
  }
  for (const next of [null, { ...clock, shared: true }, { ...clock, minutes: 301 }, { ...clock, minutes: 0 }]) {
    render(next);
    assert.equal(button['data-complete'], false);
    assert.equal(getElementById('timer-progress').hidden, true);
  }
});

test('shared snapshots expire and cannot clear a later desktop clock', () => {
  const timers = new Set();
  const label = {};
  const button = { dataset: {}, addEventListener() {}, toggleAttribute() {}, setAttribute() {},
    querySelector: () => label };
  let render;
  const studyAssistant = {
    onBarClock(listener) { render = listener; },
    onStudyOffer() {},
    studyOfferStatus: async () => ({ visible: false }),
  };
  runInNewContext(fs.readFileSync(path.join(__dirname, '../src/study-assistant-bar-renderer.js'), 'utf8'), {
    window: { studyAssistant, addEventListener() {} },
    document: { getElementById: () => button }, performance,
    setTimeout(callback, delay) {
      assert.equal(delay, 80000);
      timers.add(callback);
      return callback;
    },
    clearTimeout: callback => timers.delete(callback),
    clearInterval() {},
    setInterval() { assert.fail('shared and paused clocks must not tick'); },
  });
  render({ state: 'running', seconds: 81, shared: true });
  assert.equal(label.textContent, '01:21');
  [...timers][0]();
  assert.equal(label.textContent, 'Plani');
  render({ state: 'paused', seconds: 91, shared: true });
  assert.equal(timers.size, 1);
  render({ state: 'paused', seconds: 100 });
  assert.equal(label.textContent, '01:40');
  assert.equal(timers.size, 0);
});

test('crop temporarily enlarges the panel and restores the preferred bounds', async () => {
  const { window, invoke, display } = fixture();
  const { workArea } = display;
  await invoke('expand');
  await invoke('resize', { dx: 10, dy: 10 });
  const before = window.getBounds();

  await invoke('layout', 'crop');
  const croppedBounds = window.getBounds();
  assert.ok(croppedBounds.width > before.width || croppedBounds.height > before.height, 'Cropped bounds should be bigger');

  // Verify within workArea
  assert.ok(croppedBounds.x >= workArea.x, 'Cropped window x should be within workArea');
  assert.ok(croppedBounds.y >= workArea.y, 'Cropped window y should be within workArea');
  assert.ok(croppedBounds.x + croppedBounds.width <= workArea.x + workArea.width, 'Cropped window width should be within workArea');
  assert.ok(croppedBounds.y + croppedBounds.height <= workArea.y + workArea.height, 'Cropped window height should be within workArea');

  await invoke('layout', 'crop');
  assert.deepEqual(window.getBounds(), croppedBounds);
  const resizeResult = await invoke('resize', { dx: 100, dy: 100 });
  assert.ok(resizeResult.error, 'Resize while cropping should return error object');

  await invoke('layout', 'expanded');
  assert.deepEqual(window.getBounds(), before, 'Expanded layout should restore original bounds exactly');
});
