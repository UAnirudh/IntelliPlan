'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { OFFER_ROUTE, OFFER_SETTING, MODES, setStudyOfferMode } = require('./study-offers');

const PAGE_PATH = path.join(__dirname, 'plani-setup.html');
const PAGE_URL = pathToFileURL(PAGE_PATH).href;
const SETTINGS_KEY = 'planiDesktopSetupSeen';
const DESTINATIONS = Object.freeze({
  signIn: '/login',
  focus: '/settings#focusShieldCard',
  data: '/settings#privacyCard',
  learningNotes: '/settings/learning-notes',
  privacy: '/legal#p-third',
  providers: '/settings/ai',
  tutor: '/tutor',
});

async function accountStatus(origin, fetch, signal) {
  try {
    const target = new URL(origin());
    if (!['http:', 'https:'].includes(target.protocol)) return 'unavailable';
    const response = await fetch(new URL('/api/auth/password/status', target).href, {
      credentials: 'include',
      redirect: 'error',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    });
    const data = await response.json();
    if (signal.aborted || new URL(origin()).origin !== target.origin) return 'unavailable';
    if (response.status === 401 && data?.status === 'error') return 'signed-out';
    if (response.ok && data?.status === 'ok' && typeof data.has_password === 'boolean') return 'signed-in';
  } catch {
    // A transport or server failure cannot establish whether a session exists.
  }
  return 'unavailable';
}

function makePlaniSetup({ BrowserWindow, ipcMain, origin, fetch, readSetting, writeSetting,
  getStartup, setStartup, openPath, onProactiveChange = () => {} }) {
  let current;

  function close() {
    current?.window.close();
  }

  function show() {
    if (current && !current.window.isDestroyed()) {
      if (current.window.isMinimized()) current.window.restore();
      current.window.show();
      current.window.focus();
      return;
    }
    const window = new BrowserWindow({
      title: 'Plani setup', width: 670, height: 740, minWidth: 350, minHeight: 420,
      show: false, backgroundColor: '#fafbfa', autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'plani-setup-preload.js'),
        partition: 'intelliplan-plani-setup',
        contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: false,
      },
    });
    const lifecycle = new AbortController();
    current = { window, lifecycle };
    window.setMenu(null);
    const contents = window.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-frame-navigate', event => event.preventDefault());
    contents.on('will-redirect', event => event.preventDefault());
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.session.setPermissionCheckHandler(() => false);
    contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    contents.once('render-process-gone', () => { if (!window.isDestroyed()) window.destroy(); });
    window.once('closed', () => { lifecycle.abort(); current = undefined; });
    window.once('ready-to-show', () => window.show());
    window.loadFile(PAGE_PATH).catch(() => { if (!window.isDestroyed()) window.destroy(); });
  }

  function handle(action, handler) {
    ipcMain.handle('plani-setup:' + action, (event, value) => {
      const state = current;
      if (!state || state.window.isDestroyed() || event.sender !== state.window.webContents ||
          event.senderFrame !== event.sender.mainFrame || event.senderFrame?.url !== PAGE_URL) {
        return { error: 'Plani setup is unavailable.' };
      }
      return handler(state, value);
    });
  }

  handle('status', async state => ({
    startup: getStartup(),
    account: await accountStatus(origin, fetch, state.lifecycle.signal),
  }));
  handle('startup', (_state, enabled) => {
    if (typeof enabled !== 'boolean') return { error: 'Choose whether Plani starts at sign-in.' };
    return { startup: setStartup(enabled) };
  });
  async function scheduledPreference(state, mode) {
    const error = { error: 'Could not verify the scheduled start setting.' };
    try {
      const target = new URL(origin());
      if (!['http:', 'https:'].includes(target.protocol)) return error;
      const signal = state.lifecycle.signal;
      let options = {};
      if (mode !== undefined) {
        if (!['ask', 'auto'].includes(mode) || state.scheduledGrant?.origin !== target.origin) return error;
        options = { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode, proof: state.scheduledGrant.proof }) };
      }
      state.scheduledGrant = undefined;
      const response = await fetch(new URL('/api/active/scheduled-start/preference', target).href, {
        credentials: 'include', redirect: 'error', cache: 'no-store', ...options,
        headers: { Accept: 'application/json', ...options.headers },
        signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
      });
      const data = await response.json();
      if (signal.aborted || new URL(origin()).origin !== target.origin) return error;
      if (response.status === 409) return { error: 'Your account changed. Check the setting again.' };
      if (!response.ok || !['ask', 'auto'].includes(data?.mode) || typeof data.available !== 'boolean' ||
          !/^[a-f0-9]{64}$/.test(data.proof)) return error;
      state.scheduledGrant = { origin: target.origin, proof: data.proof };
      return { mode: data.mode, available: data.available,
        timezone: typeof data.timezone === 'string' ? data.timezone.slice(0, 64) : null };
    } catch {
      return error;
    }
  }
  handle('scheduled-preference', state => scheduledPreference(state));
  handle('set-scheduled-preference', (state, mode) => {
    if (!['ask', 'auto'].includes(mode)) return { error: 'Choose a scheduled study start option.' };
    return scheduledPreference(state, mode);
  });
  async function proactivePreference(state, mode, prepareCanvas, shared = false) {
    const target = new URL(origin()).origin;
    const error = { error: 'Could not verify the study offer setting.' };
    const previous = state.proactiveScope;
    const signal = state.lifecycle.signal;
    try {
      const response = await fetch(new URL(OFFER_ROUTE, target).href, {
        credentials: 'include', redirect: 'error', cache: 'no-store', headers: { Accept: 'application/json' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
      });
      const data = await response.json();
      if (signal.aborted || new URL(origin()).origin !== target) return error;
      if (response.status === 401) return { error: 'Sign in to manage study offers.' };
      if (!response.ok) return error;
      if (data.available !== true || !/^[a-f0-9]{64}$/.test(data.scope) || typeof data.manual_start !== 'boolean') {
        state.proactiveScope = undefined;
        return { error: 'Study offers require an eligible account and a saved time zone.' };
      }
      const read = () => readSetting(OFFER_SETTING)?.[target];
      state.proactiveScope = { target, scope: data.scope };
      if (mode !== undefined || prepareCanvas !== undefined) {
        if (previous?.target !== target || previous.scope !== data.scope) {
          return { error: 'Your account changed. Check the study offer setting again.' };
        }
        const write = record => writeSetting(OFFER_SETTING, { ...readSetting(OFFER_SETTING), [target]: record });
        if (prepareCanvas !== undefined) {
          if (!shared && prepareCanvas && data.manual_start) return { error: 'Enable automatic starts first.' };
          const setting = read();
          const current = setting?.scope === data.scope ? setting : { scope: data.scope, mode: 'off' };
          if (!write({ ...current, [shared ? 'prepareShared' : 'prepareCanvas']: prepareCanvas })) return { error: 'Could not save Canvas matching.' };
        } else {
          if (!setStudyOfferMode(read, write, data.scope, mode)) return { error: 'Could not save the study offer setting.' };
          onProactiveChange();
        }
      }
      const setting = read();
      return { mode: setting?.scope === data.scope && MODES.has(setting.mode) ? setting.mode : 'off',
        prepareShared: setting?.scope === data.scope && setting.prepareShared === true,
        manualStart: data.manual_start, prepareCanvas: setting?.scope === data.scope && setting.prepareCanvas === true };
    } catch {
      return error;
    }
  }
  handle('prepare-shared', (state, enabled) => {
    if (typeof enabled !== 'boolean') return { error: 'Choose whether to match browser sessions.' };
    return proactivePreference(state, undefined, enabled, true);
  });
  handle('prepare-canvas', (state, enabled) => {
    if (typeof enabled !== 'boolean') return { error: 'Choose whether to match Canvas assignments.' };
    return proactivePreference(state, undefined, enabled);
  });
  handle('proactive-preference', state => proactivePreference(state));
  handle('set-proactive-preference', (state, mode) => {
    if (!MODES.has(mode)) return { error: 'Choose Off, Gentle, or Active.' };
    return proactivePreference(state, mode);
  });
  handle('open', (_state, name) => {
    if (typeof name !== 'string' || !Object.hasOwn(DESTINATIONS, name)) {
      return { error: 'That page is unavailable.' };
    }
    openPath(DESTINATIONS[name]);
    return {};
  });
  handle('finish', () => {
    if (!writeSetting(SETTINGS_KEY, true)) return { error: 'Could not save setup. Try again.' };
    close();
    return {};
  });

  return {
    show,
    showFirstRun() {
      if (readSetting(SETTINGS_KEY) !== true) show();
    },
    close,
  };
}

module.exports = { makePlaniSetup };
