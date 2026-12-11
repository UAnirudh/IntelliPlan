'use strict';

const { BrowserWindow, desktopCapturer, ipcMain, session } = require('electron');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PAGE = path.join(__dirname, 'screen-observation.html');
const PAGE_URL = pathToFileURL(PAGE).href;
const TITLE = 'Plani Screen Monitoring';
const AUTH_COOKIES = new Set(['session', 'remember_token']);
const sourceOptions = {
  types: ['window', 'screen'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false,
};

function availableSources() {
  const timeout = AbortSignal.timeout(4_000);
  return Promise.race([desktopCapturer.getSources(sourceOptions), new Promise((_, reject) => {
    timeout.addEventListener('abort', () => reject(timeout.reason), { once: true });
  })]);
}

function makeScreenObservation({ origin, checkPermission }) {
  let current;

  function stop() {
    if (current && !current.window.isDestroyed()) current.window.destroy();
  }

  function handler(name, action) {
    ipcMain.handle('screen-observation:' + name, async (event, input) => {
      const state = current;
      if (!state || state.window.isDestroyed() || event.sender !== state.window.webContents ||
          event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== PAGE_URL) {
        return { error: 'Screen monitoring is unavailable.' };
      }
      try {
        return await action(state, input);
      } catch {
        return { error: 'Screen monitoring could not complete that request.' };
      }
    });
  }

  async function refreshPermission(state) {
    if (state.check) return state.check;
    state.check = checkPermission(state.signal).then(result => {
      if (result.allowed === true) state.checkedAt = Date.now();
      else state.checkedAt = 0;
      return result;
    }).finally(() => { state.check = null; });
    return state.check;
  }

  async function watch(state) {
    if (state.watching || !state.activeSource || state.signal.aborted) return;
    state.watching = true;
    const activeSource = state.activeSource;
    try {
      const sources = await availableSources();
      if (state.activeSource !== activeSource || state.signal.aborted) return;
      if (!sources.some(source => source.id === activeSource.id)) {
        state.activeSource = null;
        state.window.webContents.send('screen-observation:ended', 'The selected window or display is unavailable.');
        return;
      }
      if (Date.now() - state.checkedAt > 20_000 &&
          (await refreshPermission(state)).allowed !== true && !state.signal.aborted) stop();
    } catch {
      if (!state.signal.aborted) stop();
    } finally {
      state.watching = false;
    }
  }

  function open() {
    if (process.platform !== 'win32') return { error: 'Screen monitoring is available on Windows.' };
    if (current && !current.window.isDestroyed()) {
      current.window.focus();
      return {};
    }
    const lifecycle = new AbortController();
    const host = new URL(origin()).hostname;
    const window = new BrowserWindow({
      title: TITLE, width: 385, height: 360, show: false, resizable: false, minimizable: false,
      maximizable: false, fullscreenable: false, alwaysOnTop: true,
      webPreferences: {
        preload: path.join(__dirname, 'screen-observation-preload.js'),
        partition: 'intelliplan-screen-observation', contextIsolation: true, nodeIntegration: false,
        sandbox: true, devTools: false, backgroundThrottling: false,
      },
    });
    const state = { window, signal: lifecycle.signal, sources: new Map(), checkedAt: 0 };
    const closeWindow = () => { if (current === state) stop(); };
    const contents = window.webContents;
    current = state;
    window.setMenu(null);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-frame-navigate', event => event.preventDefault());
    contents.on('will-redirect', event => event.preventDefault());
    contents.once('render-process-gone', closeWindow);
    window.once('hide', closeWindow);
    window.once('minimize', closeWindow);
    const authCookies = session.defaultSession.cookies;
    const onCookieChange = (_event, cookie) => {
      const domain = cookie.domain?.replace(/^\./, '');
      if (domain && (host === domain || host.endsWith('.' + domain)) && AUTH_COOKIES.has(cookie.name)) stop();
    };
    authCookies.on('changed', onCookieChange);
    const timer = setInterval(() => void watch(state), 3_000);
    window.once('closed', () => {
      lifecycle.abort();
      clearInterval(timer);
      authCookies.removeListener('changed', onCookieChange);
      if (current === state) current = null;
    });
    const captureSession = contents.session;
    captureSession.setPermissionCheckHandler(() => false);
    captureSession.setPermissionRequestHandler((wc, permission, callback, details) => {
      const display = permission === 'display-capture' ||
        (permission === 'media' && details.mediaTypes?.length === 0);
      callback(Boolean(display && wc === contents && details.isMainFrame &&
        details.requestingUrl === PAGE_URL && window.isVisible() && window.isFocused() &&
        state.grant && Date.now() < state.grant.expires));
    });
    captureSession.setDisplayMediaRequestHandler((request, callback) => {
      const grant = state.grant;
      state.grant = null;
      const approved = grant && Date.now() < grant.expires && request.frame === contents.mainFrame &&
        request.frame.url === PAGE_URL && request.userGesture && request.videoRequested &&
        !request.audioRequested && window.isVisible() && window.isFocused();
      state.activeSource = approved ? { id: grant.source.id } : null;
      callback(approved ? { video: grant.source } : {});
    });
    window.loadFile(PAGE).then(() => {
      if (!state.signal.aborted) window.show();
    }).catch(closeWindow);
    return {};
  }

  handler('sources', async state => {
    const permission = await refreshPermission(state);
    if (state.signal.aborted || permission.allowed !== true) {
      return { error: permission.error || 'Screen monitoring is unavailable for this account.' };
    }
    const sources = await availableSources();
    if (state.signal.aborted) return {};
    state.sources.clear();
    return { sources: sources.filter(source => source.name !== TITLE &&
      source.name !== 'IntelliPlan Study Assistant').map(source => {
      const token = randomUUID();
      state.sources.set(token, source);
      return { token, name: source.name.slice(0, 180), display: source.id.startsWith('screen:') };
    }) };
  });
  handler('choose', (state, token) => {
    const source = state.sources.get(token);
    if (!source || state.activeSource || !state.window.isFocused() || Date.now() - state.checkedAt > 30_000) {
      return { allowed: false };
    }
    state.grant = { source, expires: Date.now() + 5_000 };
    return { allowed: true };
  });
  handler('pause', state => {
    state.grant = null;
    state.activeSource = null;
  });
  handler('refresh-permission', async state => ({ allowed: (await refreshPermission(state)).allowed === true }));
  handler('stop', stop);

  return { open, stop };
}

module.exports = { makeScreenObservation };
