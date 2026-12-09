'use strict';

// A small same-origin page owns reminder polling without the full app window.
function makeReminderWorker({ BrowserWindow, origin, userAgent, preloadPath,
  setTimer = setTimeout, clearTimer = clearTimeout }) {
  let window = null;
  let ready = false;
  let stopped = false;
  let timer = null;

  function target() {
    const base = new URL(origin());
    if (!['https:', 'http:'].includes(base.protocol)) throw new Error('Invalid origin');
    return new URL('/static/desktop-reminders.html', base.origin).href;
  }

  function schedule() {
    clearTimer(timer);
    if (!stopped && !ready) timer = setTimer(load, 60_000);
  }

  function load() {
    if (stopped || !window || window.isDestroyed()) return;
    ready = false;
    schedule();
    try {
      Promise.resolve(window.loadURL(target(), { userAgent: userAgent() })).catch(() => {});
    } catch { /* the watchdog retries */ }
  }

  function start() {
    if (window && !window.isDestroyed()) return;
    stopped = false;
    window = new BrowserWindow({
      show: false, skipTaskbar: true,
      webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false,
        sandbox: true, backgroundThrottling: false },
    });
    const current = window;
    current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    current.webContents.on('will-frame-navigate', event => event.preventDefault());
    current.webContents.on('will-redirect', event => event.preventDefault());
    current.webContents.on('render-process-gone', () => { if (!current.isDestroyed()) current.destroy(); });
    current.once('closed', () => {
      if (window !== current) return;
      window = null;
      ready = false;
      clearTimer(timer);
      if (!stopped) timer = setTimer(start, 60_000);
    });
    load();
  }

  function owns(contents) {
    return Boolean(window && !window.isDestroyed() && window.webContents === contents);
  }

  return {
    start, owns, target,
    isReady: () => ready && Boolean(window && !window.isDestroyed()),
    markReady(contents) {
      if (!owns(contents)) return false;
      ready = true;
      clearTimer(timer);
      return true;
    },
    reload: load,
    destroy() {
      stopped = true;
      ready = false;
      clearTimer(timer);
      if (window && !window.isDestroyed()) window.destroy();
    },
  };
}

module.exports = { makeReminderWorker };
