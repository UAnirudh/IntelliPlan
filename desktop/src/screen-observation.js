'use strict';

const { BrowserWindow, desktopCapturer, ipcMain, screen, session } = require('electron');
const { readEquation } = require('./screen-ocr');
const makeCircleCoach = require('./screen-circle-coach');
const { setCompact } = require('./screen-layout');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PAGE = path.join(__dirname, 'screen-observation.html');
const PAGE_URL = pathToFileURL(PAGE).href;
const TITLE = 'Plani Screen Monitoring';
const LOCAL_PLANI_PAGES = new Set([PAGE_URL, ...[
  'study-assistant.html', 'study-assistant-bar.html', 'plani-setup.html',
].map(file => pathToFileURL(path.join(__dirname, file)).href)]);
const AUTH_COOKIES = new Set(['session', 'remember_token']);
const CLOUD_ROUTE = '/api/tutor/monitoring-frame';
const MAX_FRAME_BASE64 = 512 * 1024;
const CLOUD_ERRORS = new Map([
  ['feature_unavailable', 'Cloud tutoring is unavailable on this server.'],
  ['sign_in_required', 'Sign in again to ask about your screen.'],
  ['ai_consent_required', 'Your account needs AI personalization and age eligibility to use screen tutoring.'],
  ['school_policy_block', 'Your school settings restrict screen tutoring.'],
  ['provider_restricted', 'Your account policy restricts Groq processing.'],
  ['provider_unavailable', 'Groq processing is unavailable for screen tutoring.'],
]);
const sourceOptions = {
  types: ['window', 'screen'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false,
};

async function availableSources() {
  const timeout = AbortSignal.timeout(4_000);
  const sources = await Promise.race([desktopCapturer.getSources(sourceOptions), new Promise((_, reject) => {
    timeout.addEventListener('abort', () => reject(timeout.reason), { once: true });
  })]);
  const localIds = new Set(BrowserWindow.getAllWindows().filter(window =>
    LOCAL_PLANI_PAGES.has(window.webContents.getURL())).map(window => window.getMediaSourceId()));
  return sources.filter(source => !localIds.has(source.id));
}

function makeScreenObservation({ origin, checkPermission, preference, levelPreference, reviewPreference, currentSession }) {
  let current;

  function stop() {
    if (current && !current.window.isDestroyed()) current.window.destroy();
  }

  function layout(state, compact) {
    return setCompact(state, compact, screen.getDisplayMatching(state.window.getBounds()).workArea);
  }

  function endCapture(state) {
    state.activeSource?.cloud?.controller.abort();
    state.activeSource?.controller.abort();
    state.activeSource = null;
    state.grant = null;
    if (state.expandedSize && !state.window.isDestroyed()) layout(state, false);
  }

  async function cloudRequest(state, capture, signal, body) {
    const target = state.target;
    const secure = target.protocol === 'https:' || (target.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname));
    if (!secure || new URL(origin()).origin !== target.origin) return {};
    const lifecycle = AbortSignal.any([state.signal, capture.controller.signal, signal,
      AbortSignal.timeout(body ? 60_000 : 8_000)]);
    if (lifecycle.aborted) return {};
    try {
      const headers = { Accept: 'application/json', Origin: target.origin };
      if (body) headers['Content-Type'] = 'application/json';
      const response = await session.defaultSession.fetch(new URL(CLOUD_ROUTE, target.origin).href, {
        method: body ? 'POST' : 'GET', credentials: 'include', redirect: 'error',
        headers, cache: 'no-store', signal: lifecycle,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const result = await response.json();
      if (lifecycle.aborted) return {};
      if (!response.ok) return {
        error: CLOUD_ERRORS.get(result?.error) || 'Screen tutoring is temporarily unavailable.',
        localEquation: !body && result?.local_equation === true &&
          ((response.status === 404 && result.error === 'feature_unavailable') ||
           (response.status === 503 && result.error === 'provider_unavailable')),
      };
      return {
        available: result?.available === true && result.provider === 'groq',
        reply: typeof result?.reply === 'string' && result.reply.length <= 6000 ? result.reply.trim() : '',
      };
    } catch {
      return lifecycle.aborted ? {} : { error: 'Could not reach screen tutoring. Try again.' };
    }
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
        endCapture(state);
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
      if (current.expandedSize) {
        layout(current, false);
        current.window.webContents.send('screen-observation:expand');
      }
      current.window.focus();
      return {};
    }
    const lifecycle = new AbortController();
    const target = new URL(origin());
    const host = target.hostname;
    const window = new BrowserWindow({
      title: TITLE, width: 410, height: 470, minWidth: 320, minHeight: 300, frame: false,
      show: false, resizable: true, minimizable: false,
      maximizable: false, fullscreenable: false, alwaysOnTop: true,
      webPreferences: {
        preload: path.join(__dirname, 'screen-observation-preload.js'),
        partition: 'intelliplan-screen-observation', contextIsolation: true, nodeIntegration: false,
        sandbox: true, devTools: false, backgroundThrottling: false,
      },
    });
    const state = { window, target, signal: lifecycle.signal, sources: new Map(), checkedAt: 0 };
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
      endCapture(state);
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
      if (approved) {
        endCapture(state);
        state.activeSource = { id: grant.source.id, controller: new AbortController() };
      }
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
  handler('compact', layout);
  handler('pause', endCapture);
  handler('refresh-permission', async state => ({ allowed: (await refreshPermission(state)).allowed === true }));
  handler('stop', stop);
  function accountPreference(store) {
    return (state, value) => {
      if (new URL(origin()).origin !== state.target.origin || (value !== undefined && !state.window.isFocused())) {
        return { error: 'Reopen the monitor to check your account.' };
      }
      return store(state, value);
    };
  }
  handler('style', accountPreference(preference));
  handler('level', accountPreference(levelPreference));
  handler('reviews', accountPreference(reviewPreference));
  handler('read-equation', async (state, image) => {
    const capture = state.activeSource;
    if (!capture?.equationsAllowed || capture.reading || !state.window.isFocused() || Date.now() - state.checkedAt > 30_000) return '';
    capture.reading = true;
    try {
      const text = await readEquation(image, AbortSignal.any([state.signal, capture.controller.signal]));
      return state.activeSource === capture && makeCircleCoach(text) ? text : '';
    } finally {
      capture.reading = false;
    }
  });
  handler('cloud-status', async state => {
    const capture = state.activeSource;
    if (!capture || !state.window.isVisible()) return {};
    if (!capture.id.startsWith('window:')) return { error: 'Choose a window to use screen tutoring. Display monitoring stays on this device.' };
    const result = await cloudRequest(state, capture, capture.controller.signal);
    if (state.activeSource !== capture) return {};
    capture.equationsAllowed = result.available === true || result.localEquation === true;
    return result;
  });
  handler('cloud-consent', async (state, allowed) => {
    const capture = state.activeSource;
    if (!capture?.id.startsWith('window:') || typeof allowed !== 'boolean') return {};
    capture.cloud?.controller.abort();
    capture.cloud = null;
    if (!allowed || !state.window.isFocused() || !state.window.isVisible()) return {};
    const cloud = { controller: new AbortController(), allowed: false };
    capture.cloud = cloud;
    const result = await cloudRequest(state, capture, cloud.controller.signal);
    if (capture.cloud !== cloud || state.activeSource !== capture || state.signal.aborted) return {};
    cloud.allowed = result.available === true;
    return { allowed: cloud.allowed, error: result.error };
  });
  async function readTopic(state, capture, cloud) {
    const valid = () => cloud?.allowed && !cloud.controller.signal.aborted && !state.signal.aborted &&
      state.activeSource === capture && capture.cloud === cloud && state.window.isFocused() &&
      state.window.isVisible() && new URL(origin()).origin === state.target.origin;
    try {
      if (!valid()) return null;
      const current = await currentSession(cloud.controller.signal);
      const row = current?.session;
      if (!valid() || !Number.isSafeInteger(row?.id) || row.id < 1 ||
          !['running', 'paused'].includes(row.state)) return null;
      const clean = (value, limit) => typeof value === 'string'
        ? value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, limit).replace(/[\uD800-\uDBFF]$/, '') : '';
      const title = clean(row.title, 160);
      const course = clean(row.course, 80);
      if (!title) return null;
      return { id: row.id, text: 'Study topic · ' + [course, title].filter(Boolean).join(' · ') };
    } catch {
      return null;
    }
  }

  handler('study-topic', async state => {
    const capture = state.activeSource;
    const cloud = capture?.cloud;
    if (!cloud?.allowed || cloud.pending || cloud.loadingTopic) return {};
    cloud.loadingTopic = true;
    try {
      cloud.topic = await readTopic(state, capture, cloud);
      return cloud.topic ? { text: cloud.topic.text } : {};
    } finally {
      cloud.loadingTopic = false;
    }
  });

  handler('ask-screen', async (state, input) => {
    const capture = state.activeSource;
    const cloud = capture?.cloud;
    if (!cloud?.allowed || cloud.pending || cloud.loadingTopic || !state.window.isFocused() || !state.window.isVisible()) {
      return { error: 'Enable cloud sharing for this source, then ask about the screen.' };
    }
    const question = typeof input?.question === 'string' && input.question.length <= 4000 ? input.question.trim() : '';
    const image = input?.image;
    if (!question || typeof image !== 'string' || image.length > MAX_FRAME_BASE64 ||
        !/^\/9j\/[A-Za-z0-9+/]+=*$/.test(image)) return { error: 'A current screen frame and question are required.' };
    cloud.pending = true;
    try {
      // Inspect source availability before transmitting any pixels.
      const sources = await availableSources();
      if (cloud.controller.signal.aborted || state.signal.aborted || state.activeSource !== capture) return {};
      if (!sources.some(source => source.id === capture.id)) {
        endCapture(state);
        state.window.webContents.send('screen-observation:ended', 'The selected window or display is unavailable.');
        return {};
      }
      const permission = await cloudRequest(state, capture, cloud.controller.signal);
      if (cloud.controller.signal.aborted || state.activeSource !== capture) return {};
      if (!permission.available) return { error: permission.error || 'Screen tutoring is unavailable for this source.' };
      let message = question;
      if (input.topic) {
        const current = await readTopic(state, capture, cloud);
        if (!current || current.id !== cloud.topic?.id || current.text !== cloud.topic.text || current.text !== input.topic) {
          return { error: 'Cannot verify the study topic. Remove it or choose it again before sending.' };
        }
        message += '\n\n' + current.text;
        if (message.length > 4000) return { error: 'Shorten the question or remove the study topic.' };
      }
      const result = await cloudRequest(state, capture, cloud.controller.signal, {
        question: message, image_b64: image, image_mime: 'image/jpeg', share_frame: true,
      });
      if (cloud.controller.signal.aborted || state.activeSource !== capture) return {};
      if (result.reply) cloud.topic = null;
      return result.reply ? { reply: result.reply } : { error: result.error || 'Screen tutoring did not return a reply.' };
    } finally {
      cloud.pending = false;
    }
  });

  return { open, stop };
}

module.exports = { makeScreenObservation };
