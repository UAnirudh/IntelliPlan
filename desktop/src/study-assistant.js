'use strict';

const { BrowserWindow, desktopCapturer, ipcMain, screen, session, systemPreferences } = require('electron');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { verifyScheduledStart } = require('./scheduled-verification');
const { nextDayOpening } = require('./next-day-opening');
const { readSharedAssignments, makeSharedPreparation } = require('./shared-materials');
const { makeCanvasPreparation } = require('./canvas-preparation');
const { makeGoalReminder } = require('./study-goal-reminder');
const { sharedClockSnapshot, studyClock, studyCounters, studyTransition } = require('./study-clock');
const { makeScreenObservation } = require('./screen-observation');
const { makeReviewStore } = require('./equation-review');
const { makeStyleStore, makeLevelStore } = require('./screen-style-store');
const { prioritizeOffer, makeStudyOffers, OFFER_ROUTE, SCOPE_HEADER } = require('./study-offers');

const PANEL_TITLE = 'IntelliPlan Study Assistant';
const PAGE_PATH = path.join(__dirname, 'study-assistant.html');
const PAGE_URL = pathToFileURL(PAGE_PATH).href;
const BAR_PATH = path.join(__dirname, 'study-assistant-bar.html');
const BAR_URL = pathToFileURL(BAR_PATH).href;
const ACTIVE_API = '/api/active';
const TIMELINE_MOVE_API = '/api/today/timeline/move';
const HEARTBEAT_MS = 20_000;
const MIN_PANEL_WIDTH = 350;
const MIN_PANEL_HEIGHT = 420;
const DEFAULT_PANEL_WIDTH = 390;
const PANEL_HEIGHTS = { compact: 510, reminder: 420, session: 550, expanded: 620 };
const TEXT_SIZES = new Set(['default', 'large', 'extra-large']);
const AUDIO_LIMIT = 2 * 1024 * 1024;
const IMAGE_LIMIT = 2 * 1024 * 1024;
const AGENDA_LIMIT = 6;
const MATERIALS_API = '/api/tutor/assignment-materials/desktop';
const ASSIGNMENTS_API = '/api/tutor/assignments?desktop=1';
const AUTH_COOKIES = new Set(['session', 'remember_token']);
const agendaTitles = new Map([
  ['class', 'Class'], ['study', 'Study block'], ['break', 'Break'],
  ['busy', 'Busy'], ['commitment', 'Weekly activity'],
]);
const clips = new Map([
  ['audio/webm', 'webm'], ['audio/ogg', 'ogg'], ['audio/mp4', 'mp4'],
]);

function text(value, length) {
  return typeof value === 'string' ? value.slice(0, length) : '';
}

function safeRecentMessages(data) {
  if (!Array.isArray(data?.messages)) return [];
  return data.messages.filter(message =>
    (message?.role === 'user' || message?.role === 'assistant') &&
    typeof message.content === 'string' && message.content.trim() && message.content.length <= 20_000
  ).slice(-16).map(message => ({ role: message.role, content: message.content }));
}

function calendarZone(label) {
  if (typeof label !== 'string' || !label || label.length > 64) return null;
  if (label === 'UTC+00:00') return 'UTC';
  if (/^UTC[+-](?:0\d|1[0-4]):[0-5]\d$/.test(label)) return label;
  try {
    return new Intl.DateTimeFormat('en', { timeZone: label }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

function makeStudyAssistant({
  allowed = () => true, overlayBeta = false,
  origin, userAgent, openActive, openTutor, openNotes, openLogin, openCalendar,
  openPlanner = () => {}, openApp = () => {}, hideBar = () => {},
  readTextSize = () => undefined, writeTextSize = () => false,
  readStyles = () => undefined, writeStyles = () => false,
  readLevels = () => undefined, writeLevels = () => false,
  readReviews = () => undefined, writeReviews = () => false,
  onScheduledStart = () => {}, onStudyGoal = () => {},
  readProactive = () => undefined, writeProactive = () => false,
  canNotifyStudyOffer = () => false, notifyStudyOffer = () => undefined,
}) {
  let panel;
  let barEnabled = false;
  let managed;
  let clockTimer;
  let observation;
  let preferredSize;
  let studyRequestPending = false;
  const activeContext = { lifecycle: new AbortController() };
  let sharedClockRequest;
  let accountGeneration = 0;
  let scheduledRequest;
  let scheduledSessionId;
  const sharedPreparation = makeSharedPreparation();
  const canvasPreparation = makeCanvasPreparation();
  let dismissScheduled;
  const barVisible = () => panel?.mode === 'bar' && !panel.window.isDestroyed() && panel.window.isVisible();
  const goalReminder = makeGoalReminder({
    read: readProactive,
    verifyScope: async () => {
      const target = origin();
      const result = await api(activeContext, OFFER_ROUTE);
      if (origin() === target && result.available === true) return result.scope;
    },
    notify: open => panel?.mode === 'panel' ? undefined : onStudyGoal(open),
    open: async (id, valid) => {
      const target = origin();
      const latest = await api(activeContext, ACTIVE_API + '/current');
      if (!valid() || origin() !== target || managed?.id !== id || !sameClock(latest.session) ||
          managed.state !== 'running' || latest.session.planned_minutes !== managed.minutes ||
          studyClock(latest.session).activeSeconds < managed.minutes * 60) return;
      if (panel?.mode === 'panel') {
        if (!panel.window.isDestroyed()) panel.window.focus();
      } else show('panel', panel?.displayId);
    },
  });
  const proactive = makeStudyOffers({
    read: readProactive, write: writeProactive, barVisible,
    canNotify: canNotifyStudyOffer, notify: notifyStudyOffer,
    fetchOffer: async (scope, signal) => {
      const target = origin();
      const result = await api({ lifecycle: { signal } }, OFFER_ROUTE, { headers: { [SCOPE_HEADER]: scope } });
      return target === origin() ? result : {};
    },
    showInBar: () => {
      if (barVisible()) panel.window.webContents.send('study-assistant:study-offer', proactive.barTiming());
    },
    openReview: (target, fromBar) => {
      if (managed || studyRequestPending) return;
      if (!fromBar) return openActive(false, target);
      if (barVisible()) show('panel', panel.displayId, undefined, target);
    },
  });

  function destroy() {
    if (panel && !panel.window.isDestroyed()) panel.window.destroy();
  }

  function bounds(mode, displayId, anchorX, layout) {
    const display = screen.getAllDisplays().find(item => item.id === displayId) ||
      screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const { workArea } = display;
    const centerX = anchorX ?? workArea.x + workArea.width / 2;
    const compact = mode === 'bar';
    const size = compact ? { width: 278, height: 40 } : panelSize(layout);
    const width = Math.min(size.width, workArea.width);
    const height = Math.min(size.height, workArea.height);
    return {
      x: Math.round(Math.min(workArea.x + workArea.width - width,
        Math.max(workArea.x, centerX - width / 2))),
      y: workArea.y + Math.min(compact ? 5 : 10, workArea.height - height),
      width, height,
    };
  }

  function panelSize(layout) {
    return preferredSize || { width: DEFAULT_PANEL_WIDTH, height: PANEL_HEIGHTS[layout] || PANEL_HEIGHTS.compact };
  }

  function fitPanel(position, size, workArea) {
    const width = Math.min(workArea.width, Math.max(MIN_PANEL_WIDTH, size.width));
    const height = Math.min(workArea.height, Math.max(MIN_PANEL_HEIGHT, size.height));
    return {
      x: Math.max(workArea.x, Math.min(position.x, workArea.x + workArea.width - width)),
      y: Math.max(workArea.y, Math.min(position.y, workArea.y + workArea.height - height)),
      width, height,
    };
  }

  function cropWindowBounds(current, workArea) {
    const available = size => size <= 640 ? size : size - 32;
    const width = Math.min(workArea.width, Math.max(current.width, Math.min(1120, available(workArea.width))));
    const height = Math.min(workArea.height, Math.max(current.height, Math.min(860, available(workArea.height))));
    const x = workArea.x + Math.floor((workArea.width - width) / 2);
    const y = workArea.y + Math.floor((workArea.height - height) / 2);
    return { x, y, width, height };
  }

  function reposition() {
    if (!panel || panel.window.isDestroyed()) return;
    if (panel.mode === 'bar') {
      panel.window.setBounds(bounds('bar', panel.displayId, panel.anchorX, panel.layout));
      return;
    }
    const current = panel.window.getBounds();
    const { workArea } = screen.getDisplayMatching(current);
    panel.window.setBounds(panel.beforeCrop
      ? cropWindowBounds(panel.beforeCrop, workArea)
      : fitPanel(current, panelSize(panel.layout), workArea));
  }

  function dismiss() {
    if (panel?.mode !== 'panel') return;
    if (barEnabled) show('bar', panel.displayId);
    else destroy();
  }

  function restoreBar() {
    if (barEnabled && !panel) show('bar');
  }

  function setBar(enabled) {
    barEnabled = enabled;
    if (!enabled && proactive.showingInBar()) proactive.dismiss();
    if (enabled) restoreBar();
    else if (panel?.mode === 'bar') destroy();
  }

  function toggle() {
    if (panel?.mode === 'panel') {
      if (!panel.window.isFocused()) panel.window.focus();
      else dismiss();
      return;
    }
    show('panel', panel?.displayId);
  }

  function show(mode, displayId = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id, tool, offerTarget = null) {
    if (!allowed()) return;
    if (mode === 'panel' && proactive.showingInBar()) proactive.dismiss();
    const state = panel || create(bounds(mode, displayId));
    cancelSharedClock();
    state.lifecycle?.abort();
    const lifecycle = new AbortController();
    Object.assign(state, { mode, displayId, lifecycle, skillState: null, offerTarget, layout: 'compact', beforeCrop: null, audioUntil: 0, answerPending: false,
      voicePending: false, conversationId: null, stepToken: null, startOffer: null, agendaRequest: null, agendaToday: null,
      agendaReviews: new Map(), calendarIntervals: new Map(), reviewedOffer: null, sources: [],
      selectedSource: null, screenUntil: 0, assignmentLoading: false,
      offerPanel: Boolean(offerTarget), sharedSessionShown: false, deck: null, materialText: null, materialRequest: null,
      assignmentChoices: null, assignment: null });
    const { window } = state;
    window.hide();
    window.setBounds(bounds(mode, displayId, state.anchorX, state.layout));
    // Only the expanded panel can hold private plan, conversation or capture data.
    window.setContentProtection(mode === 'panel');
    window.loadFile(mode === 'bar' ? BAR_PATH : PAGE_PATH).then(() => {
      if (lifecycle.signal.aborted || window.isDestroyed()) return;
      if (mode === 'bar') {
        window.showInactive();
        publishBarClock();
        void refreshSharedClock();
      }
      else {
        window.show();
        window.focus();
        if (tool === 'voice' || tool === 'screen' || tool === 'review') window.webContents.send('study-assistant:quick-tool', tool);
      }
    }).catch(() => { if (!lifecycle.signal.aborted) destroy(); });
  }

  function create(initialBounds) {
    const window = new BrowserWindow({
      title: PANEL_TITLE, ...initialBounds,
      show: false, frame: false, resizable: false, skipTaskbar: true, alwaysOnTop: true,
      useContentSize: true, minWidth: 1, minHeight: 1, thickFrame: false,
      transparent: true, backgroundColor: '#00000000',
      webPreferences: {
        preload: path.join(__dirname, 'study-assistant-preload.js'),
        partition: 'intelliplan-study-assistant',
        contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: false,
      },
    });
    window.setMenu(null);
    const state = { window };
    panel = state;
    window.on('blur', () => { state.audioUntil = 0; });
    window.on('moved', () => {
      if (state.mode !== 'bar' || !window.isVisible()) return;
      const current = window.getBounds();
      const center = { x: Math.round(current.x + current.width / 2), y: current.y + 10 };
      state.displayId = screen.getDisplayNearestPoint(center).id;
      state.anchorX = center.x;
      const snapped = bounds(state.mode, state.displayId, state.anchorX);
      if (current.y !== snapped.y || current.x !== snapped.x) window.setBounds(snapped);
    });
    const contents = window.webContents;
    const cookies = session.defaultSession.cookies;
    const onCookieChange = (_event, cookie, cause, removed) => {
      if (state.mode !== 'panel' || !AUTH_COOKIES.has(cookie?.name)) return;
      if (!(state.offerPanel || state.sharedSessionShown || state.deck || state.assignmentLoading ||
          state.assignmentChoices || state.assignment)) return;
      // Chromium pairs the overwrite removal with an insertion. An insertion
      // reporting the same value is a session refresh, with no account change.
      if ((removed && cause === 'overwrite') || cause === 'inserted-no-change-overwrite' ||
          cause === 'inserted-no-value-change-overwrite') return;
      const domain = cookie.domain?.replace(/^\./, '').toLowerCase();
      const hostname = new URL(origin()).hostname;
      if (domain && (hostname === domain || (!cookie.hostOnly && hostname.endsWith('.' + domain)))) {
        dismiss();
      }
    };
    cookies?.on('changed', onCookieChange);
    window.once('closed', () => {
      state.lifecycle?.abort();
      cookies?.removeListener('changed', onCookieChange);
      panel = null;
    });
    contents.once('render-process-gone', destroy);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-frame-navigate', event => event.preventDefault());
    contents.on('will-redirect', event => event.preventDefault());
    contents.session.setPermissionCheckHandler((wc, permission, _origin, details) =>
      wc === contents && window.isFocused() && permission === 'media' && details.isMainFrame &&
      details.requestingUrl === PAGE_URL && details.mediaType === 'audio' &&
      Date.now() < state.audioUntil);
    contents.session.setPermissionRequestHandler((wc, permission, callback, details) => {
      const isPanel = wc === contents && details.isMainFrame && details.requestingUrl === PAGE_URL;
      // Electron 43 reports display capture as media with an empty device list.
      const displayRequest = permission === 'display-capture' ||
        (permission === 'media' && details.mediaTypes?.length === 0);
      if (displayRequest) {
        callback(isPanel && window.isFocused() && Boolean(state.selectedSource) &&
          Date.now() < state.screenUntil);
        return;
      }
      const allowed = isPanel && window.isFocused() && permission === 'media' && details.mediaTypes?.length === 1 &&
        details.mediaTypes[0] === 'audio' && Date.now() < state.audioUntil;
      if (allowed) state.audioUntil = 0;
      callback(allowed);
    });
    contents.session.setDisplayMediaRequestHandler((request, callback) => {
      const source = Date.now() < state.screenUntil ? state.selectedSource : null;
      state.selectedSource = null;
      state.sources = [];
      const approved = source && request.frame === contents.mainFrame &&
        request.frame.url === PAGE_URL && request.userGesture &&
        request.videoRequested && !request.audioRequested && window.isFocused();
      callback(approved ? { video: source } : {});
    });
    return state;
  }

  function localHandler(name, handler, mode = 'panel') {
    ipcMain.handle('study-assistant:' + name, async (event, payload) => {
      const state = panel;
      const page = mode === 'bar' ? BAR_URL : PAGE_URL;
      if (state?.mode !== mode || state.window.isDestroyed() ||
          event.sender !== state.window.webContents ||
          event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== page) {
        return { error: 'The study assistant is unavailable.' };
      }
      try {
        return await handler(state, payload);
      } catch {
        return { error: 'IntelliPlan could not complete that request. Try again.' };
      }
    });
  }

  async function api(state, pathname, options = {}, timeout = 8_000) {
    try {
      const target = new URL(origin());
      if (target.protocol !== 'https:' && target.protocol !== 'http:') {
        return { error: 'The IntelliPlan server address is unavailable.' };
      }
      const response = await session.defaultSession.fetch(new URL(pathname, target.origin).href, {
        credentials: 'include', redirect: 'error', cache: 'no-store',
        ...options,
        headers: { Accept: 'application/json', 'User-Agent': userAgent(), ...options.headers },
        signal: AbortSignal.any([state.lifecycle.signal, AbortSignal.timeout(timeout)]),
      });
      const data = await response.json().catch(() => null);
      if (response.ok && data && typeof data === 'object' && !Array.isArray(data)) return data;
      if (pathname === MATERIALS_API + '/card' && response.status === 409 && data?.error === 'notes_disabled') {
        return { error: 'Turn on Learning notes before saving cards.', notesDisabled: true };
      }
      if (response.status === 409 && data?.error === 'session_in_progress') {
        return { conflict: data.session };
      }
      if (response.status === 409 && data?.error === 'study_block_changed') {
        return changedStudyBlock();
      }
      if (response.status === 401) return { error: 'Sign in to IntelliPlan and try again.', signIn: true };
      const error = text(data?.message || data?.reply || ([ASSIGNMENTS_API, MATERIALS_API].includes(pathname) ? data?.error : ''), 450);
      const temporary = [408, 500, 502, 503, 504].includes(response.status) && !response.headers.has('retry-after');
      return { error: error || 'IntelliPlan could not complete that request. Try again.',
        ...(pathname === OFFER_ROUTE && temporary && { retryOffer: true }),
        ...(pathname === ACTIVE_API + '/current' && temporary && { retryVerification: true }),
        ...(pathname === ASSIGNMENTS_API && temporary && { retryPreparation: true }),
        ...(pathname === '/api/tutor' && (response.status === 403 || data?.error === 'assignment_selection_changed') && {
          assignmentChanged: true,
        }),
        ...(pathname === TIMELINE_MOVE_API && {
          noOpening: response.status === 422 && data?.error_code === 'no_study_opening',
          unsaved: data?.saved === false, stale: data?.error_code === 'move_review_changed',
        }) };
    } catch {
      return { error: 'Could not reach IntelliPlan. Check your connection and try again.',
        ...(pathname === OFFER_ROUTE && { retryOffer: true }),
        ...(pathname === ACTIVE_API + '/current' && { retryVerification: true }),
        ...(pathname === ASSIGNMENTS_API && { retryPreparation: true }) };
    }
  }

  function activeView(row) {
    const clock = sameClock(row) ? managed : null;
    const saved = studyClock(row);
    const sessionId = Number.isSafeInteger(row.id) && row.id > 0 &&
      (row.state === 'running' || row.state === 'paused') ? row.id : null;
    return { kind: saved.state === 'paused' ? 'paused' : 'running',
      sessionId, title: text(row.title, 512), course: text(row.course, 256), minutes: row.planned_minutes,
      dueDate: text(row.due_date, 11),
      seconds: clock ? studyCounters(clock).active_seconds : saved.activeSeconds, managed: Boolean(clock) };
  }

  function sameClock(row) {
    return Boolean(row && managed && managed.id === row.id && managed.state === row.state &&
      managed.pauseCount === studyClock(row).pauseCount);
  }

  function cancelSharedClock() {
    sharedClockRequest?.abort();
    sharedClockRequest = null;
  }

  async function refreshSharedClock() {
    if (!barVisible() || managed || sharedClockRequest) return;
    const controller = new AbortController();
    sharedClockRequest = controller;
    const target = origin();
    const signal = AbortSignal.any([panel.lifecycle.signal, controller.signal]);
    try {
      const data = await api({ lifecycle: { signal } }, ACTIVE_API + '/current?bar=1');
      if (signal.aborted || managed || target !== origin() || !barVisible()) return;
      panel.window.webContents.send('study-assistant:bar-clock', data.error ? null : sharedClockSnapshot(data.clock));
    } finally {
      if (sharedClockRequest === controller) sharedClockRequest = null;
    }
  }

  function publishBarClock(snapshot = null) {
    if (!barVisible()) return;
    // Rotate the opaque control after every transition and bar reload.
    panel.clockControl = managed ? { token: randomUUID(), clock: managed } : null;
    panel.window.webContents.send('study-assistant:bar-clock', managed ? {
      control: panel.clockControl.token,
      minutes: managed.minutes,
      state: managed.state, seconds: studyCounters(managed).active_seconds,
    } : snapshot);
  }

  function stopManaging(snapshot = null) {
    goalReminder.clear();
    clearInterval(clockTimer);
    managed = null;
    publishBarClock(snapshot);
    scheduledSessionId = undefined;
    canvasPreparation.reset();
    dismissScheduled?.();
    dismissScheduled = undefined;
  }

  function notifySessionChanged(reason = 'change') {
    if (panel?.mode === 'panel' && !panel.window.isDestroyed() && panel.window.isVisible()) {
      panel.window.webContents.send('study-assistant:session-changed', reason);
    }
  }

  // An external pause, finish or replacement releases this clock. Refresh the
  // visible session without waiting for a focus change or adding another polling loop.
  async function pulseClock() {
    if (!managed) return;
    const target = panel;
    const result = await updateManaged('pulse');
    if (target === panel && !managed && !result.error && (result.refresh || result.view)) {
      notifySessionChanged();
    }
  }

  function manage(row, now) {
    cancelSharedClock();
    if (managed?.id !== row.id) goalReminder.clear();
    else goalReminder.cancel();
    managed = studyClock(row, now);
    publishBarClock();
    clearInterval(clockTimer);
    clockTimer = setInterval(pulseClock, HEARTBEAT_MS);
  }

  function activePost(context, path, data) {
    return api(context, ACTIVE_API + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
  }

  function cancelScheduled() {
    accountGeneration++;
    goalReminder.cancel();
    cancelSharedClock();
    if (!managed) publishBarClock();
    proactive.cancel();
    scheduledRequest?.abort();
    if (scheduledSessionId && managed?.id === scheduledSessionId) stopManaging();
  }

  async function checkScheduled() {
    if (!allowed()) return;
    if (managed || studyRequestPending) {
      proactive.cancel();
      // The visible panel still needs the UTC-day check during a local session.
      if (managed && !studyRequestPending) notifySessionChanged('poll');
      return;
    }
    void proactive.check();
    void refreshSharedClock();
    if (scheduledRequest) return;
    const lifecycle = new AbortController();
    const target = origin();
    scheduledRequest = lifecycle;
    try {
      const state = { lifecycle };
      const result = await activePost(state, '/scheduled-start', {});
      if (lifecycle.signal.aborted || target !== origin()) return;
      if (result?.started === false && !managed && !studyRequestPending) {
        notifySessionChanged('poll');
        return;
      }
      const row = result?.session;
      if (result?.started !== true ||
          !Number.isSafeInteger(row?.id) || row.state !== 'running') return;
      const canVerify = () => !lifecycle.signal.aborted && target === origin() && !managed && !studyRequestPending;
      const verified = await verifyScheduledStart(row.id, () => api(state, ACTIVE_API + '/current'),
        canVerify, lifecycle.signal);
      if (!verified || !canVerify()) return;
      manage(verified);
      proactive.cancel();
      scheduledSessionId = row.id;
      notifySessionChanged();
      const generation = accountGeneration;
      const id = row.id;
      dismissScheduled = onScheduledStart(async () => {
        const valid = () => generation === accountGeneration && target === origin() &&
          scheduledSessionId === id && managed?.id === id;
        if (!valid()) return;
        const latest = await api(state, ACTIVE_API + '/current');
        if (!valid() || !sameClock(latest.session)) return;
        if (panel?.mode === 'panel') {
          if (!panel.window.isDestroyed()) panel.window.focus();
          return;
        }
        show('panel', panel?.displayId);
      });
    } finally {
      scheduledRequest = undefined;
    }
  }

  async function updateManaged(operation, completed) {
    if (!managed) return { error: 'Open Active Study to manage this session.' };
    if (studyRequestPending) return { error: 'A study update is in progress. Try again.' };
    const clock = managed;
    const generation = accountGeneration;
    const target = origin();
    function releaseToSharedClock(row) {
      const valid = generation === accountGeneration && target === origin();
      // Reuse a verified same-session counter. A replacement needs its own compact read.
      stopManaging(valid && row?.id === clock.id ? sharedClockSnapshot(row) : null);
      if (valid && row && row.id !== clock.id) void refreshSharedClock();
    }
    studyRequestPending = true;
    try {
      const current = await api(activeContext, ACTIVE_API + '/current');
      if (current.error) return current;
      if (managed !== clock || !sameClock(current.session)) {
        if (managed === clock) releaseToSharedClock(current.session);
        return current.session?.title ? { view: activeView(current.session) } : { refresh: true };
      }

      const now = performance.now();
      const transition = operation === 'pause' ? 'paused' : operation === 'resume' ? 'running' : null;
      const payload = transition ? studyTransition(clock, transition, now) :
        studyCounters(clock, now, operation === 'finish');
      if (operation === 'finish') payload.completed = completed;
      const endpoint = operation === 'finish' ? '/finish' : '/heartbeat';
      const result = await activePost(activeContext, '/' + clock.id + endpoint, payload);
      if (result.error) return result;
      if (managed !== clock) return { refresh: true };
      if (operation === 'finish') {
        const outcome = result.session?.state;
        const notices = {
          completed: 'Study session completed.',
          abandoned: 'Study session ended without completion.',
          expired: 'Study session expired before this change could be saved.',
        };
        if (result.session?.id !== clock.id || !Object.hasOwn(notices, outcome)) {
          return { refresh: true, error: 'IntelliPlan could not confirm that the study session ended.' };
        }
        stopManaging();
        const notice = outcome === 'completed' && result.plan_update === 'unavailable'
          ? 'Session saved. Your plan could not be updated. Check your schedule before continuing.'
          : notices[outcome];
        return { refresh: true, finished: true, outcome, notice };
      }
      if (transition && result.session?.state === transition &&
          result.session.pause_count === payload.pause_count) {
        manage(result.session, now);
      } else if (!sameClock(result.session)) {
        releaseToSharedClock(result.session);
      } else if (operation === 'pulse' && result.session.planned_minutes === clock.minutes) {
        void goalReminder.check(clock, result.session.active_seconds, panel?.mode === 'panel');
      }
      return result.session?.title ? { view: activeView(result.session) } : { refresh: true };
    } finally {
      studyRequestPending = false;
    }
  }

  async function handoff() {
    if (!managed) return { managed: false };
    const result = await updateManaged('pulse');
    if (result.error) return result;
    stopManaging();
    return { managed: true };
  }

  function suspend() {
    // Release local timer ownership before suspend or lock, even if the network
    // cannot accept a final heartbeat. The saved session remains available.
    cancelScheduled();
    stopManaging();
    observation?.stop();
    destroy();
  }

  function startData(block) {
    if (!block?.title || (!block.block_id && !block.task_id) ||
        !Number.isInteger(block.planned_minutes) || block.planned_minutes < 1 ||
        block.planned_minutes > 300) return null;
    return {
      title: text(block.title, 512), course: text(block.course, 256),
      block_id: block.block_id, task_id: block.task_id, planned_minutes: block.planned_minutes,
      kind: text(block.kind, 32), difficulty: text(block.difficulty, 16), due_date: text(block.due_date, 10),
      focus_enabled: false, if_no_active: true,
    };
  }

  function changedStudyBlock() {
    return { error: 'This study block changed. Review the updated schedule in Agenda.', refreshAgenda: true };
  }

  async function beginSession(data) {
    const result = await activePost(activeContext, '/start', data);
    if (result.conflict?.title) return { view: activeView(result.conflict),
      notice: 'A study session was already in progress.' };
    if (result.error) return result;
    if (!Number.isSafeInteger(result.session?.id) || result.session.state !== 'running' ||
        (data.reviewed_block && result.session.block_id !== data.reviewed_block.block_id)) {
      return { refresh: true, error: 'Refresh the plan to check whether the session started.' };
    }
    manage(result.session);
    return { started: true, view: activeView(result.session), notice: 'Study session started.' };
  }

  function sharedView(state, view) {
    state.sharedSessionShown = true;
    const setting = readProactive();
    if (view.kind === 'running' && setting?.prepareShared === true &&
        sharedPreparation.canStart(setting.scope, view.sessionId)) view.prepareShared = true;
    return view;
  }

  // A background read must not replace the Start offer or take timer ownership.
  localHandler('shared-session', async state => {
    const { signal } = state.lifecycle;
    const target = origin();
    const generation = accountGeneration;
    const unavailable = () => signal.aborted || generation !== accountGeneration || managed || studyRequestPending ||
      target !== origin() || state.window.isDestroyed() || !state.window.isVisible();
    if (unavailable()) return { cancelled: true };
    const response = await api(state, ACTIVE_API + '/current');
    if (unavailable() || response.error) return { cancelled: true };
    const row = response.session;
    if (row === null) return { view: null };
    if (!Number.isSafeInteger(row?.id) || row.id <= 0 ||
        !['running', 'paused'].includes(row.state) || typeof row.title !== 'string' || !row.title.trim()) {
      return { cancelled: true };
    }
    return { view: sharedView(state, activeView(row)) };
  });

  localHandler('plan', async (state) => {
    if (state.offerTarget) return { kind: 'reminder', title: 'Upcoming study session' };
    const { signal } = state.lifecycle;
    const clockBeforeRead = managed;
    state.startOffer = null;
    const current = await api(state, ACTIVE_API + '/current');
    if (signal.aborted || current.error) return current;
    if (clockBeforeRead && managed === clockBeforeRead && !sameClock(current.session)) stopManaging();
    if (current.session?.title) {
      const view = activeView(current.session);
      if (!view.managed) return sharedView(state, view);
      if (view.managed && view.kind === 'running' && view.sessionId === scheduledSessionId &&
          canvasPreparation.canStart() && readProactive()?.prepareCanvas === true) {
        view.prepareCanvas = true;
      }
      return view;
    }

    const next = await api(state, ACTIVE_API + '/next');
    if (signal.aborted || next.error) return next;
    if (!next.next?.title) return { kind: next.all_done ? 'done' : 'empty' };
    if (current.supports_atomic_start === true) state.startOffer = startData(next.next);
    return { kind: 'next', title: text(next.next.title, 512),
      dueDate: text(next.next.due_date, 11),
      course: text(next.next.course, 256), minutes: next.next.planned_minutes,
      time: text(next.next.time_slot, 80), date: text(next.next.date, 10),
      canStart: Boolean(state.startOffer) };
  });

  async function readAgenda(state, reviews, calendarIntervals, day, target) {
    const { signal } = state.lifecycle;
    const data = await api(state, '/api/scheduler/calendar' + (day ? '?date=' + day : ''));
    if (signal.aborted || reviews !== state.agendaReviews) return { error: 'Schedule closed.' };
    if (data.error) return data;
    if (data.status !== 'ok' || !/^\d{4}-\d{2}-\d{2}$/.test(data.date) || !Array.isArray(data.items)) {
      return { error: 'IntelliPlan could not read the schedule.' };
    }
    if ((day && day !== data.date) || !validDestination(data.date, data.date)) {
      return { error: 'The schedule date changed. Reopen your schedule.' };
    }
    const today = data.planner_today ?? (day ? state.agendaToday : data.date);
    if (typeof today !== 'string' || !validDestination(today, today) || !validDestination(today, data.date)) {
      return { error: 'This date is outside the current plan window. Return to Today.' };
    }
    state.agendaToday = today;
    const moveZone = data.supports_reviewed_move === true ? text(data.move_timezone_label, 64).trim() : '';
    const canChangeDateDuration = Boolean(moveZone) && data.supports_reviewed_reschedule === true;
    const zone = openCalendar && calendarZone(data.calendar_timezone_label);
    const items = [];
    const rows = target ? prioritizeOffer(data, target, AGENDA_LIMIT) : data.items;
    if (!rows) return changedStudyBlock();
    for (const item of rows) {
      const fallback = agendaTitles.get(item?.kind);
      const when = text(item?.label, 48).trim();
      if (!fallback || !when) continue;
      const named = item.kind === 'study' || item.kind === 'class';
      const row = { title: (named && text(item.title, 200).trim()) || fallback,
        when, done: item.kind === 'study' && item.done === true };
      if (items.length < AGENDA_LIMIT && item.kind === 'study' && !row.done && item.reviewable === true &&
          typeof item.id === 'string' && item.id.trim() === item.id && item.id.length > 0 &&
          item.id.length <= 64 && typeof data.plan_revision === 'string' && /^[a-f0-9]{64}$/.test(data.plan_revision)) {
        row.review = randomUUID();
        if (target && item.id === target.block) row.fromOffer = true;
        const startMinute = item.start_minute;
        const startTime = Number.isInteger(startMinute) && startMinute >= 0 && startMinute < 1440
          ? [Math.floor(startMinute / 60), startMinute % 60].map(part => String(part).padStart(2, '0')).join(':')
          : '';
        reviews.set(row.review, { block: item.id, date: data.date, revision: data.plan_revision,
          moveZone, canChangeDateDuration, startTime, today,
          canFindEarlier: data.supports_earlier_opening === true,
          canFindOpening: canChangeDateDuration && data.supports_opening_search === true });
      }
      if (zone && items.length < AGENDA_LIMIT && item.kind === 'busy') {
        const { start_minute: start, end_minute: end } = item;
        const proof = item.calendar_search_window?.proof;
        const scoped = typeof proof === 'string' && /^[a-f0-9]{64}$/.test(proof);
        const legacy = item.calendar_search_window === undefined && zone === Intl.DateTimeFormat().resolvedOptions().timeZone;
        if ((scoped || legacy) && Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= 1440) {
          row.calendarInterval = randomUUID();
          calendarIntervals.set(row.calendarInterval, { date: data.date, start, end, zone, proof: scoped ? proof : null });
        }
      }
      items.push(row);
      if (items.length > AGENDA_LIMIT) break;
    }
    return { date: data.date, today, items: items.slice(0, AGENDA_LIMIT), more: items.length > AGENDA_LIMIT,
      incomplete: data.calendar_unavailable === true };
  }

  localHandler('agenda', async (state, day = '') => {
    if (day !== '' && (!state.agendaToday || !validDestination(state.agendaToday, day))) {
      return { error: 'Choose today or a date within one year.' };
    }
    if (state.agendaRequest && day !== state.agendaRequestedDay) {
      return { error: 'Wait for your schedule to finish loading.' };
    }
    if (!state.agendaRequest) {
      state.reviewedOffer = null;
      state.agendaReviews = new Map();
      state.calendarIntervals = new Map();
      state.agendaRequestedDay = day;
      const target = state.offerTarget;
      state.offerTarget = null;
      state.agendaRequest = readAgenda(state, state.agendaReviews, state.calendarIntervals, target?.date || day, target);
    }
    const pending = state.agendaRequest;
    try {
      return await pending;
    } finally {
      if (state.agendaRequest === pending) state.agendaRequest = null;
    }
  });

  localHandler('close-agenda', (state) => {
    state.offerTarget = null;
    state.agendaToday = null;
    state.reviewedOffer = null;
    state.agendaReviews = new Map();
    state.calendarIntervals = new Map();
    state.agendaRequest = null;
  });

  localHandler('browse-calendar', state => {
    if (typeof openCalendar === 'function' && state.window.isFocused() && state.agendaToday && !state.agendaRequest) {
      dismiss();
      openCalendar('/scheduler?view=calendar#eventEditor');
    } else {
      return { error: 'Refresh Agenda to browse calendars.' };
    }
  });

  localHandler('find-calendar-event', (state, token) => {
    const interval = state.calendarIntervals.get(token);
    if (!interval || !state.window.isFocused() ||
        (!interval.proof && interval.zone !== Intl.DateTimeFormat().resolvedOptions().timeZone)) {
      return { error: 'Refresh Agenda to find this calendar event.' };
    }
    const fragment = new URLSearchParams({
      busy_date: interval.date, busy_start: interval.start, busy_end: interval.end, busy_zone: interval.zone,
    });
    if (interval.proof) fragment.set('busy_proof', interval.proof);
    dismiss();
    openCalendar('/scheduler?view=calendar#' + fragment);
  });

  localHandler('cancel-review', (state) => { state.reviewedOffer = null; });

  localHandler('review-study', async (state, review) => {
    const selection = state.agendaReviews.get(review);
    if (!selection) return changedStudyBlock();
    // Store only a server-issued selection. The renderer never supplies block metadata.
    const offer = { review, selection, canStart: false };
    state.reviewedOffer = offer;
    const { signal } = state.lifecycle;
    const current = await api(state, ACTIVE_API + '/current');
    if (signal.aborted || state.reviewedOffer !== offer) return {};
    if (current.error) return current;
    const query = new URLSearchParams({ block_id: selection.block, date: selection.date, revision: selection.revision });
    const result = await api(state, ACTIVE_API + '/next?' + query);
    if (signal.aborted || state.reviewedOffer !== offer) return {};
    if (result.error) return result;
    const next = result.next;
    if (next?.block_id !== selection.block || next.date !== selection.date ||
        next.plan_revision !== selection.revision || !text(next.title, 512).trim() ||
        !startData(next)) return changedStudyBlock();

    offer.canStart = current.supports_atomic_start === true && current.session === null;
    offer.moveZone = current.session === null ? selection.moveZone : '';
    offer.minutes = next.planned_minutes;
    offer.canChangeDateDuration = Boolean(offer.moveZone) && selection.canChangeDateDuration;
    offer.canFindOpening = offer.canChangeDateDuration && selection.canFindOpening;
    return { review: { title: text(next.title, 512), course: text(next.course, 256),
      minutes: offer.minutes, time: text(next.time_slot, 80), date: selection.date,
      startTime: offer.moveZone ? selection.startTime : '',
      canStart: offer.canStart, moveZone: offer.moveZone, canChangeDateDuration: offer.canChangeDateDuration,
      canFindOpening: offer.canFindOpening, canFindEarlier: offer.canFindOpening && selection.canFindEarlier },
    ...(current.session?.title ? { view: activeView(current.session) } : {}) };
  });

  function reviewedMoveOffer(state, review) {
    const offer = state.reviewedOffer;
    return offer?.moveZone && offer.review === review && state.window.isFocused() ? offer : null;
  }

  function postMove(state, payload) {
    return api(state, TIMELINE_MOVE_API, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
  }

  function validDestination(source, destination) {
    if (typeof destination !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(destination)) return false;
    const day = new Date(destination);
    return Number.isFinite(+day) && day.toISOString().slice(0, 10) === destination &&
      day >= new Date(source) && day - new Date(source) <= 366 * 86_400_000;
  }

  function reviewedRange(payload, offer) {
    if (payload.destination_date === undefined && payload.duration_minutes === undefined) return null;
    const date = payload.destination_date ?? offer.selection.date;
    const minutes = payload.duration_minutes ?? offer.minutes;
    const [hour, minute] = payload.start.split(':').map(Number);
    const endMinute = hour * 60 + minute + minutes;
    const end = [Math.floor(endMinute / 60), endMinute % 60].map(part => String(part).padStart(2, '0')).join(':');
    return { date, minutes, end };
  }

  function exactMoveRange(block, range) {
    return !range || (block?.date === range.date && block.duration_minutes === range.minutes && block.end === range.end);
  }

  function validOpening(result, requestedStart, duration, earlier) {
    if (!result || result.found_opening !== true) return false;
    if (typeof result.block?.start !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(result.block.start)) return false;
    if (![result.conflicts, result.warnings].every(list => Array.isArray(list) && !list.length)) return false;
    const [reqHours, reqMinutes] = requestedStart.split(':').map(Number);
    const [startHours, startMinutes] = result.block.start.split(':').map(Number);
    const requestedTime = reqHours * 60 + reqMinutes;
    const startTime = startHours * 60 + startMinutes;
    if (startTime < 300 || startTime + duration > 1440) return false;
    return earlier ? startTime <= requestedTime - 15 : startTime >= requestedTime + 15;
  }

  localHandler('preview-move', async (state, input) => {
    const offer = reviewedMoveOffer(state, input?.review);
    if (!offer || studyRequestPending) return { error: 'Review a study session in Agenda before moving it.' };
    const { block, date, revision } = offer.selection;
    offer.move = null;
    offer.moveLookup = null;
    if (typeof input.start !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.start)) {
      return { error: 'Choose a start time.' };
    }
    const payload = { block_id: block, date, start: input.start, expected_plan_revision: revision,
      expected_timezone_label: offer.moveZone };
    const { destinationDate, durationMinutes } = input;
    if (destinationDate !== undefined || durationMinutes !== undefined) {
      if (!offer.canChangeDateDuration) return { error: 'This version can move sessions within the selected day.' };
      if (destinationDate !== undefined) {
        if (!validDestination(offer.selection.today, destinationDate)) return { error: 'Choose today or a date within one year.' };
        payload.destination_date = destinationDate;
      }
      if (durationMinutes !== undefined) {
        if (!Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 300) {
          return { error: 'Choose a study session between 5 and 300 minutes.' };
        }
        payload.duration_minutes = durationMinutes;
      }
    }
    const findOpening = input.findOpening === true;
    const earlier = input.earlier === true;
    if (earlier && (!findOpening || !offer.selection.canFindEarlier)) {
      return { error: 'This planner cannot search earlier times.' };
    }
    const allowShorter = !earlier && input.fullLength !== true;
    if (findOpening && (!offer.canFindOpening || !destinationDate || !durationMinutes)) {
      return { error: 'Choose a date and length on a supported planner.' };
    }
    const lookup = {};
    offer.moveLookup = lookup;
    const { signal } = state.lifecycle;
    let triedNextDay = false;
    let result = await postMove(state, {
      ...payload, preview: true,
      ...(findOpening ? { find_opening: true } : {}),
      ...(earlier ? { earlier: true } : {}),
      ...(findOpening && allowShorter ? { allow_shorter: true } : {}),
    });
    if (signal.aborted || state.reviewedOffer !== offer || offer.moveLookup !== lookup) return {};
    if (findOpening && allowShorter && result.noOpening === true && result.unsaved && result.error) {
      const nextDate = new Date(new Date(destinationDate).getTime() + 86_400_000).toISOString().split('T')[0];
      if (validDestination(offer.selection.today, nextDate) && state.window.isFocused()) {
        triedNextDay = true;
        payload.destination_date = nextDate;
        result = await postMove(state, { ...payload, preview: true, find_opening: true });
        if (signal.aborted || state.reviewedOffer !== offer || offer.moveLookup !== lookup) return {};
      }
    }
    let anchor = input.start;
    if (findOpening && !earlier && (triedNextDay || input.fullLength === true)) {
      const isCurrent = () => !signal.aborted && state.reviewedOffer === offer && offer.moveLookup === lookup &&
        !state.window.isDestroyed() && state.window.isFocused();
      const next = await nextDayOpening(payload, result, isCurrent, body => postMove(state, body));
      if (!next || !isCurrent()) return {};
      result = next.result;
      anchor = next.anchor;
    }
    if (triedNextDay && result.noOpening && result.unsaved && result.error) {
      return { error: 'No later slot fits. Try a different time or length for the next day.' };
    }
    if (result.error) return { ...result, refreshAgenda: result.stale === true };
    let summary = text(result.summary, 450);
    if (result.preview !== true || result.saved !== false || !summary) {
      return { error: 'IntelliPlan could not check this time.' };
    }
    if (result.allowed !== true) return { denied: summary };
    if (findOpening) {
      const minutes = result.block?.duration_minutes;
      if (minutes !== durationMinutes || result.shortened === true) {
        if (triedNextDay || !allowShorter || result.shortened !== true ||
            !Number.isInteger(minutes) || minutes < 5 || minutes >= durationMinutes) {
          return { error: 'Could not verify this shorter session.' };
        }
        payload.duration_minutes = minutes;
        summary = minutes + ' min available of ' + durationMinutes + ' requested. ' + summary;
      }
      if (!validOpening(result, anchor, minutes, earlier)) return { error: 'Could not verify this opening.' };
      payload.start = result.block.start;
    }
    const range = reviewedRange(payload, offer);
    if (result.reviewed?.block_id !== block || result.reviewed.date !== date ||
        result.reviewed.plan_revision !== revision || result.reviewed.timezone_label !== offer.moveZone ||
        result.block?.start !== payload.start || !exactMoveRange(result.block, range) ||
        (range && (result.reviewed.destination_date !== range.date || result.reviewed.duration_minutes !== range.minutes ||
          !exactMoveRange(result.reviewed.details?.block, range) || result.reviewed.details.block.start !== payload.start))) {
      return { error: 'Refresh IntelliPlan before moving this session.' };
    }
    if (triedNextDay) {
      const day = new Intl.DateTimeFormat(undefined, {
        timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric',
      }).format(new Date(destinationDate));
      summary = 'No later slot on ' + day + '. ' + summary;
    }
    offer.move = { payload, reviewed: result.reviewed, range };
    return { summary, ...(findOpening ? { suggestedStart: payload.start } : {}), ...(range ? { destinationDate: range.date, durationMinutes: range.minutes } : {}) };
  });

  localHandler('cancel-move', (state, review) => {
    const offer = state.reviewedOffer;
    if (offer?.review !== review) return;
    offer.moveLookup = null;
    offer.move = null;
  });

  localHandler('confirm-move', async (state, review) => {
    const offer = reviewedMoveOffer(state, review);
    if (!offer?.move || studyRequestPending) {
      return { error: 'Check the new time before moving this session.' };
    }
    const { payload, reviewed, range } = offer.move;
    state.reviewedOffer = null;
    state.startOffer = null;
    const reviews = state.agendaReviews;
    reviews.clear();
    studyRequestPending = true;
    const { signal } = state.lifecycle;
    try {
      const current = await api(state, ACTIVE_API + '/current');
      if (signal.aborted) return {};
      if (current.error) return { ...current, refreshAgenda: true };
      if (current.session !== null) {
        return { error: 'An Active Study session started. Finish it before moving a study block.',
          refreshAgenda: true, refresh: true };
      }
      if (state.agendaReviews !== reviews || !state.window.isFocused()) {
        return { error: 'Open Agenda and review the new time again.', refreshAgenda: true };
      }
      const result = await postMove(state, { ...payload, reviewed, preview: false });
      if (result.signIn || result.unsaved) return { ...result, refreshAgenda: true, refresh: true };
      const label = text(result.block?.label, 80);
      if (result.saved !== true || result.block?.start !== payload.start || !label ||
          !exactMoveRange(result.block, range) || (range && (result.placed?.date !== range.date ||
            result.placed.duration_minutes !== range.minutes || result.placed.block_id !== payload.block_id))) {
        return { error: 'IntelliPlan could not confirm the move. Check the refreshed schedule before trying again.',
          refreshAgenda: true, refresh: true };
      }
      const day = range && range.date !== payload.date ? ' on ' + new Intl.DateTimeFormat(undefined, {
        timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
      }).format(new Date(range.date)) : '';
      return { notice: 'Session moved to ' + label + day + '.', refreshAgenda: true, refresh: true };
    } finally {
      studyRequestPending = false;
    }
  });

  localHandler('start-reviewed-study', async (state, review) => {
    const offer = state.reviewedOffer;
    if (!offer?.canStart || offer.review !== review || !state.window.isFocused()) {
      return { error: 'Review the study session in Agenda before starting it.' };
    }
    if (studyRequestPending) return { error: 'A study update is in progress. Try again.' };
    const selection = offer.selection;
    state.reviewedOffer = null;
    state.agendaReviews.clear();
    studyRequestPending = true;
    try {
      const result = await beginSession({
        reviewed_block: { block_id: selection.block, date: selection.date, revision: selection.revision },
        focus_enabled: false, if_no_active: true,
      });
      return { ...result, refreshAgenda: true, refresh: Boolean(result.error && !result.signIn) };
    } finally {
      studyRequestPending = false;
    }
  });

  localHandler('start-study', async (state) => {
    const offer = state.startOffer;
    if (!offer) return { error: 'Refresh the plan to check which session is next.' };
    if (studyRequestPending) return { error: 'A study update is in progress. Try again.' };
    studyRequestPending = true;
    const { signal } = state.lifecycle;
    try {
      // Verify the offered block before the atomic start so a changed plan
      // cannot cause a click to silently start a different block.
      const next = await api(state, ACTIVE_API + '/next');
      if (signal.aborted || next.error) return next;
      const updated = startData(next.next);
      if (!updated || updated.block_id !== offer.block_id || updated.task_id !== offer.task_id ||
          updated.title !== offer.title || updated.planned_minutes !== offer.planned_minutes) {
        return { refresh: true, error: 'Your plan changed. Choose the current next session.' };
      }
      return await beginSession(updated);
    } finally {
      studyRequestPending = false;
    }
  });
  localHandler('update-study', (_state, action) => {
    if (action === 'pause' || action === 'resume') return updateManaged(action);
    if (action === 'complete' || action === 'end') return updateManaged('finish', action === 'complete');
    return { error: 'Choose a study session action.' };
  });

  localHandler('due-count', async state => {
    if (!state.window.isVisible()) return null;
    const { due } = await api(state, '/api/learning-notes/review/due');
    return Number.isInteger(due) && due >= 0 && due <= 24 ? due : null;
  });

  localHandler('review-notes', async state => {
    if (!state.window.isFocused()) return { enabled: false, items: [] };

    const deck = { choices: new Map(), revealed: new Set(), proof: null };
    state.deck = deck;

    const response = await api(state, '/api/learning-notes/review');
    if (response.error) return response;

    const { enabled, items, proof } = response;
    if (enabled !== true || !Array.isArray(items) || typeof proof !== 'string' ||
        !proof || proof.length > 256) return { enabled: false, items: [] };

    deck.proof = proof;
    if (typeof response.schedule_proof === 'string' && response.schedule_proof.length <= 256) {
      deck.scheduleProof = response.schedule_proof;
    }

    if (state.lifecycle.signal.aborted || state.deck !== deck) return { cancelled: true };

    const sanitizedItems = [];
    for (const item of items.slice(0, 24)) {
      const id = randomUUID();
      if (typeof item?.id !== 'string' || !/^[0-9a-f]{32}$/.test(item.id)) continue;
      deck.choices.set(id, item.id);
      sanitizedItems.push({
        selection: id,
        title: text(item.title, 240),
        daysUntilReview: Number.isInteger(item.days_until_review) ? item.days_until_review : null,
        retryDue: item.retry_due === true && Number.isInteger(item.days_until_review) && item.days_until_review <= 0,
        kind: text(item.kind, 16)
      });
    }

    return { enabled: true, items: sanitizedItems, canSchedule: Boolean(deck.scheduleProof) };
  });

  localHandler('reveal-note', async (state, selection) => {
    if (!state.window.isFocused()) return { disabled: true };

    const deck = state.deck;
    if (!deck || !deck.choices.has(selection)) return { error: 'Invalid selection' };

    if (state.lifecycle.signal.aborted || state.deck !== deck) return { cancelled: true };

    const noteId = deck.choices.get(selection);
    const response = await api(state, `/api/learning-notes/review?note_id=${noteId}`, {
      headers: { 'X-Review-Proof': deck.proof }
    });

    if (response.error) return response;
    if (state.lifecycle.signal.aborted || state.deck !== deck) return { cancelled: true };
    if (typeof response.text !== 'string' || !response.text) return { error: 'This note is no longer available.' };

    deck.revealed.add(selection);
    return { text: text(response.text, 3200) };
  });

  localHandler('schedule-review', async (state, input) => {
    const deck = state.deck;
    if (!state.window.isFocused() || !deck?.scheduleProof || !Array.isArray(input) ||
        !input.length || input.length > deck.choices.size) return { saved: false };

    const seen = new Set();
    const grades = [];
    for (const item of input) {
      if (!deck.revealed.has(item?.selection) || seen.has(item.selection) ||
          typeof item.again !== 'boolean') return { saved: false };
      seen.add(item.selection);
      grades.push({ id: deck.choices.get(item.selection), again: item.again });
    }

    const proof = deck.scheduleProof;
    deck.scheduleProof = null;
    const result = await api(state, '/api/learning-notes/review/schedule', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ proof, grades })
    });
    if (state.deck !== deck || state.lifecycle.signal.aborted) return { cancelled: true };
    return { saved: result.saved === true };
  });

  localHandler('close-notes', state => {
    state.deck = null;
  });

  localHandler('manage-notes', () => openNotes());

  function scheduledMatchAllowed(state, id, scope, target, generation) {
    const setting = readProactive();
    return Number.isSafeInteger(id) && id > 0 && managed?.id === id && managed.state === 'running' &&
      scheduledSessionId === id && !state.lifecycle.signal.aborted && !state.window.isDestroyed() &&
      state.window.isFocused() && generation === accountGeneration && target === origin() &&
      typeof scope === 'string' && /^[a-f0-9]{64}$/.test(scope) && setting?.scope === scope &&
      setting.prepareCanvas === true && !state.assignment;
  }

  localHandler('list-assignments', async (state, request) => {
    const shared = request?.shared;
    const scheduledId = shared ? undefined : request;
    const autoShared = shared && request.automatic === true;
    if (state.answerPending || !state.window.isFocused()) {
      return { error: 'Open Ask Plani when it is ready to choose an assignment.' };
    }
    state.answerPending = true;
    state.assignmentLoading = true;
    state.assignmentChoices = null;
    let finishPreparation;
    let retry = false;
    const { signal } = state.lifecycle;
    try {
      const automatic = scheduledId !== undefined;
      const target = origin();
      const generation = accountGeneration;
      const scope = automatic || autoShared ? readProactive()?.scope : null;
      const sharedAllowed = () => {
        const setting = autoShared && readProactive();
        return !signal.aborted && generation === accountGeneration && target === origin() &&
          state.sharedSessionShown && !managed && !studyRequestPending && !state.assignment &&
          !state.window.isDestroyed() && state.window.isFocused() &&
          (!autoShared || (setting?.scope === scope && setting?.prepareShared === true));
      };
      if (autoShared) {
        if (!sharedAllowed() || !sharedPreparation.canStart(scope, shared.sessionId)) return { cancelled: true };
        if (await getScope(signal) !== scope || !sharedAllowed()) return { cancelled: true };
        finishPreparation = sharedPreparation.begin(scope, shared.sessionId);
        if (!finishPreparation) return { cancelled: true };
      }
      const allowed = () => scheduledMatchAllowed(state, scheduledId, scope, target, generation);
      if (automatic) {
        if (!canvasPreparation.canStart() || !allowed()) return { cancelled: true };
        const check = await api(state, OFFER_ROUTE);
        if (!allowed() || check.scope !== scope || check.available !== true || check.manual_start !== false) {
          return { cancelled: true };
        }
        const current = await api(state, ACTIVE_API + '/current');
        if (!allowed() || !sameClock(current.session)) return { cancelled: true };
        finishPreparation = canvasPreparation.begin();
        if (!finishPreparation) return { cancelled: true };
      }
      const readAssignments = () => api(state, ASSIGNMENTS_API, {}, 25_000);
      const result = shared ? await readSharedAssignments(shared, sharedAllowed,
        () => api(state, ACTIVE_API + '/current'), readAssignments) : await readAssignments();
      if (result.cancelled) {
        retry = Boolean(autoShared);
        return result;
      }
      retry = result.retryPreparation === true;
      if (signal.aborted || (automatic && !allowed())) return { cancelled: true };
      if (automatic) {
        const latest = await api(state, ACTIVE_API + '/current');
        if (!allowed() || !sameClock(latest.session)) return { cancelled: true };
      }
      if (result.error) return result;
      if (!Array.isArray(result.assignments) ||
          typeof result.assignment_selection !== 'string' || !result.assignment_selection ||
          result.assignment_selection.length > 512) {
        return { error: 'Canvas assignment selection is unavailable on this server.' };
      }
      const choices = new Map();
      for (const row of result.assignments.slice(0, 100)) {
        if (typeof row?.course_id !== 'string' || !/^[0-9]{1,24}$/.test(row.course_id) ||
            typeof row.id !== 'string' || !/^[0-9]{1,24}$/.test(row.id)) continue;
        const title = text(row.title, 160).trim();
        if (!title) continue;
        const due = text(row.due_date, 11);
        const view = { selection: randomUUID(), title, course: text(row.course, 120).trim(),
          dueDate: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : '' };
        choices.set(view.selection, { view, ref: { course_id: row.course_id, assignment_id: row.id },
          scope: result.assignment_selection });
      }
      state.assignmentChoices = choices;
      return { assignments: Array.from(choices.values(), ({ view }) => view) };
    } finally {
      finishPreparation?.(retry);
      if (!signal.aborted) state.answerPending = state.assignmentLoading = false;
    }
  });

  localHandler('choose-assignment', (state, selection) => {
    const assignment = state.assignmentChoices?.get(selection);
    if (state.answerPending || !state.window.isFocused() || !assignment) {
      return { error: 'Open Canvas assignments and choose an assignment again.' };
    }
    state.materialCourse = '';
    state.materialText = null;
    state.assignment = assignment;
    state.assignmentChoices = null;
    state.conversationId = null;
    state.stepToken = null;
    return { assignment: assignment.view };
  });

  localHandler('assignment-materials', async (state, selection) => {
    const assignment = state.assignment;
    if (!assignment || selection !== assignment.view.selection || !state.window.isFocused() || state.answerPending) {
      return { error: 'Choose an assignment in Plani to read its materials.' };
    }
    const request = new AbortController();
    state.materialRequest?.abort();
    state.materialCourse = '';
    state.materialText = null;
    state.canScheduleCard = false;
    state.materialRequest = request;
    const signal = AbortSignal.any([state.lifecycle.signal, request.signal]);
    try {
      const result = await api({ lifecycle: { signal } }, MATERIALS_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignment_ref: assignment.ref,
          assignment_selection: assignment.scope,
        }),
      }, 35_000);
      if (signal.aborted || state.assignment !== assignment) return { cancelled: true };
      if (result.error) return { error: result.error };
      const content = text(result.content, 24000);
      state.materialText = content;
      state.canScheduleCard = result.supports_card_review === true;
      const course = assignment.view.course.replace(/\s+/gu, ' ');
      state.materialCourse = result.supports_course_labels === true && Array.from(course).length <= 48 &&
        !/[\p{C}\[\]]|_____/u.test(course) ? course : '';
      if (!content.trim()) return { error: 'No readable text was found for this assignment.' };
      return {
        title: text(result.title, 320), content, courseLabel: state.materialCourse,
        canScheduleCard: state.canScheduleCard,
        skippedCount: Number.isSafeInteger(result.skipped_count) && result.skipped_count > 0 ? result.skipped_count : 0,
      };
    } finally {
      if (state.materialRequest === request) state.materialRequest = null;
    }
  });

  localHandler('save-quiz-card', async (state, payload) => {
    const assignment = state.assignment;
    const { before, answer, after } = payload?.card || {};
    if (!assignment || payload?.selection !== assignment.view.selection || !state.window.isFocused() ||
        state.cardSavePending || ![before, answer, after].every(part => typeof part === 'string' && part.length <= 300) ||
        !state.materialText?.includes(before + answer + after)) {
      return { error: 'Open the reading and check the card again.' };
    }

    const reviewTomorrow = payload.card.reviewTomorrow === true;
    if (reviewTomorrow && !state.canScheduleCard) return { error: 'Reopen the reading to schedule a review.' };
    state.cardSavePending = true;

    try {
      const result = await api(state, MATERIALS_API + '/card', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignment_ref: assignment.ref,
          assignment_selection: assignment.scope,
          ...(payload.card.includeCourse === true && state.materialCourse ? { course: state.materialCourse } : {}),
          ...(reviewTomorrow ? { review_tomorrow: true } : {}),
          before,
          answer,
          after
        })
      });

      if (state.lifecycle.signal.aborted || state.assignment !== assignment) return { cancelled: true };
      if (result.error || !result.saved) {
        return { error: result.error || 'Could not save this card. Try again.', notesDisabled: result.notesDisabled === true };
      }

      if (reviewTomorrow) {
        if (typeof result.review_due !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(result.review_due)) {
          return { saved: true, reviewUnconfirmed: true };
        }
        return { saved: true, reviewDue: result.review_due };
      }
      return { saved: true };
    } finally {
      state.cardSavePending = false;
    }
  });

  localHandler('close-materials', state => {
    state.materialCourse = '';
    state.materialText = null;
    state.materialRequest?.abort();
  });

  localHandler('clear-assignment', (state) => {
    if (state.answerPending) return { error: 'Wait for Plani to finish replying, then remove the assignment.' };
    state.materialRequest?.abort();
    state.materialCourse = '';
    state.materialText = null;
    if (state.assignment) {
      state.conversationId = null;
      state.stepToken = null;
    }
    state.assignment = state.assignmentChoices = null;
    return { cleared: true };
  });

  localHandler('recent-chat', async (state) => {
    if (state.assignment) return { error: 'Remove the assignment to open a recent chat.' };
    if (state.answerPending || state.conversationId) return { error: 'The current chat is already open.' };
    state.answerPending = true;
    const { signal } = state.lifecycle;
    try {
      const result = await api(state, '/api/tutor/memory');
      if (signal.aborted || result.error) return result;
      const messages = safeRecentMessages(result);
      if (!Number.isSafeInteger(result.conversation_id) || result.conversation_id <= 0 || !messages.length) {
        return { messages: [] };
      }
      state.conversationId = result.conversation_id;
      return { messages };
    } finally {
      if (!signal.aborted) state.answerPending = false;
    }
  });

  localHandler('ask', async (state, payload) => {
    if (state.answerPending) return { error: 'A reply is already in progress.' };
    const question = text(payload?.question, 4001).trim();
    if (!question || question.length > 4000) return { error: 'Enter a question of 1 to 4,000 characters.' };
    const image = payload?.image;
    const assignment = state.assignment;
    if (payload?.assignment !== assignment?.view.selection) {
      return { error: 'Choose the Canvas assignment again before sending.' };
    }
    if (assignment && (image !== undefined || !state.window.isFocused())) {
      return { error: 'Open Ask Plani and send a text question about the assignment.' };
    }
    if (image !== undefined && (typeof image !== 'string' || image.length > IMAGE_LIMIT ||
        !/^\/9j\/[A-Za-z0-9+/]+=*$/.test(image))) {
      return { error: 'Capture a new screenshot and try again.' };
    }
    const data = image
      ? { question, image_b64: image, image_mime: 'image/jpeg', source: 'tab_snapshot' }
      : { messages: [{ role: 'user', content: question }] };
    data.conversation_id = state.conversationId;
    if (payload.compareStep === true) {
      if (!image || !state.stepToken || !state.conversationId || !state.window.isFocused()) {
        return { error: 'Choose a screenshot and a recent explanation before comparing.' };
      }
      data.compare_step = state.stepToken;
    }
    if (assignment) {
      data.assignment_ref = assignment.ref;
      data.assignment_selection = assignment.scope;
    }
    state.answerPending = true;
    const { signal } = state.lifecycle;
    try {
      const result = await api(state, image ? '/api/tutor/vision' : '/api/tutor', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      }, 90_000);
      if (signal.aborted) return { cancelled: true };
      if (assignment && (result.assignmentChanged || result.signIn)) {
        state.assignment = state.assignmentChoices = null;
        state.conversationId = null;
        return { ...result, assignmentChanged: true };
      }
      if (result.error) return result;
      const reply = text(result.reply, 20_000);
      if (!reply) return { error: 'Plani returned an empty reply. Try again.' };
      const saved = Number.isSafeInteger(result.conversation_id) && result.conversation_id > 0;
      if (saved) state.conversationId = result.conversation_id;
      state.stepToken = image && saved && typeof result.step_token === 'string' &&
        /^[A-Za-z0-9._-]{1,256}$/.test(result.step_token) ? result.step_token : null;
      return { reply, canFollowUp: saved, canCompare: Boolean(state.stepToken) };
    } finally {
      if (!signal.aborted) state.answerPending = false;
    }
  });

  localHandler('begin-audio', (state) => {
    if (!state.window.isFocused()) return { error: 'Open the study assistant to enable the microphone.' };
    state.audioUntil = Date.now() + 10_000;
    return { allowed: true };
  });
  localHandler('end-audio', (state) => { state.audioUntil = 0; });

  localHandler('transcribe', async (state, clip) => {
    if (state.voicePending) return { error: 'A recording is already being transcribed.' };
    const extension = clips.get(clip?.mime);
    if (!extension || !ArrayBuffer.isView(clip.bytes) || !clip.bytes.byteLength ||
        clip.bytes.byteLength > AUDIO_LIMIT) return { error: 'Record a short voice clip and try again.' };
    const form = new FormData();
    form.append('file', new Blob([clip.bytes], { type: clip.mime }), 'question.' + extension);
    state.voicePending = true;
    const { signal } = state.lifecycle;
    try {
      const result = await api(state, '/api/tutor/voice', { method: 'POST', body: form }, 45_000);
      if (result.error) return result;
      if (typeof result.text === 'string' && result.text.length > 16000) {
        return { error: 'This transcript is too long to edit. Try recording a shorter clip.' };
      }
      return { text: text(result.text, 16000) };
    } finally {
      if (!signal.aborted) state.voicePending = false;
    }
  });

  localHandler('sources', async (state) => {
    state.selectedSource = null;
    state.sources = [];
    if (!state.window.isFocused()) return { error: 'Open the study assistant to select a screen.' };
    if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') === 'denied') {
      return { error: 'Allow IntelliPlan in Screen Recording settings, then reopen the app.' };
    }
    const { signal } = state.lifecycle;
    const sources = await desktopCapturer.getSources({ types: ['window', 'screen'],
      thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
    if (signal.aborted) return { sources: [] };
    state.sources = sources.filter(source => source.name !== PANEL_TITLE);
    return { sources: state.sources.map(source => ({
      id: source.id, name: text(source.name, 200) || 'Untitled window',
    })) };
  });

  localHandler('choose-source', (state, id) => {
    state.selectedSource = state.window.isFocused()
      ? state.sources.find(source => source.id === id)
      : null;
    state.screenUntil = state.selectedSource ? Date.now() + 5_000 : 0;
    return { allowed: Boolean(state.selectedSource) };
  });

  localHandler('layout', (state, layout) => {
    if (!['compact', 'session', 'expanded', 'crop', 'reminder'].includes(layout) || state.layout === layout) return;
    state.layout = layout;
    if (layout === 'crop') {
      state.beforeCrop = state.window.getBounds();
      reposition();
    } else if (state.beforeCrop) {
      const previous = state.beforeCrop;
      state.beforeCrop = null;
      state.window.setBounds(fitPanel(previous, panelSize(layout), screen.getDisplayMatching(previous).workArea));
    } else if (!preferredSize) reposition();
  });
  localHandler('text-size', (_state, value) => {
    if (value === undefined) {
      const textSize = readTextSize();
      return { textSize: TEXT_SIZES.has(textSize) ? textSize : 'default' };
    }
    if (!TEXT_SIZES.has(value)) return { error: 'Choose a supported text size.' };
    if (!writeTextSize(value)) return { error: 'Could not save the text size. Try again.' };
    return { textSize: value };
  });
  localHandler('resize', (state, change) => {
    if (state.beforeCrop) return { error: 'Finish selecting the image before resizing.' };
    if (!state.window.isFocused()) return { error: 'Focus Study Assistant to resize it.' };
    if (change?.reset === true) {
      preferredSize = undefined;
      reposition();
      const { width, height } = state.window.getBounds();
      return { width, height };
    }
    const { dx, dy } = change || {};
    if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy) ||
        Math.abs(dx) > 32_768 || Math.abs(dy) > 32_768) {
      return { error: 'Invalid panel size change.' };
    }
    const current = state.window.getBounds();
    const { workArea } = screen.getDisplayMatching(current);
    const next = fitPanel(current, { width: current.width + dx, height: current.height + dy }, workArea);
    const resized = next.width !== current.width || next.height !== current.height;
    if (resized) {
      preferredSize = { width: next.width, height: next.height };
    }
    if (resized || next.x !== current.x || next.y !== current.y) {
      state.window.setBounds(next);
    }
    return { width: next.width, height: next.height };
  });
  localHandler('close', dismiss);
  const getScope = async signal => {
    const target = origin();
    const generation = accountGeneration;
    const result = await api({ lifecycle: { signal } }, OFFER_ROUTE);
    if (result.available === true && origin() === target && generation === accountGeneration) return result.scope;
  };
  const panelReviews = makeReviewStore({ read: readReviews, write: writeReviews, getScope });
  localHandler('skill-reviews', (state, action) => {
    if (!Object.keys(readReviews() || {}).length) return {};
    if (action !== undefined && (!state.window.isFocused() || !action || typeof action !== 'object')) return {};
    state.skillState ??= { signal: state.lifecycle.signal };
    return panelReviews(state.skillState, action);
  });
  function openMonitoring(state) {
    if (!allowed()) return;
    if (!state.window.isFocused()) return { error: 'Open Study Assistant to set up monitoring.' };
    observation ??= makeScreenObservation({
      origin,
      checkPermission: signal => api({ lifecycle: { signal } }, ACTIVE_API + '/focus-permission'),
      currentSession: signal => api({ lifecycle: { signal } }, ACTIVE_API + '/current'),
      preference: makeStyleStore({ read: readStyles, write: writeStyles, getScope }),
      levelPreference: makeLevelStore({ read: readLevels, write: writeLevels, getScope }),
      reviewPreference: makeReviewStore({ read: readReviews, write: writeReviews, getScope }),
    });
    return observation.open();
  }
  localHandler('open-monitoring', openMonitoring);
  localHandler('active', async (state, review) => {
    const selection = state.agendaReviews.get(review);
    if (review !== undefined && !selection) return { error: 'Open Agenda again to review this session.' };
    const { signal } = state.lifecycle;
    const result = await handoff();
    if (result.error || signal.aborted) return result;
    const target = selection && { block: selection.block, date: selection.date, revision: selection.revision };
    dismiss();
    openActive(result.managed, target);
    return {};
  });
  localHandler('tutor', () => { dismiss(); openTutor(); });
  localHandler('planner', () => { dismiss(); openPlanner(); });
  localHandler('login', () => { dismiss(); openLogin(); });
  localHandler('expand', (state, tool) => {
    if (overlayBeta && tool === 'screen') return openMonitoring(state);
    return show('panel', state.displayId, tool);
  }, 'bar');
  localHandler('toggle-clock', async (state, token) => {
    const control = state.clockControl;
    if (!barVisible() || !state.window.isFocused() || !managed || !control ||
        control.clock !== managed || control.token !== token || studyRequestPending) return { ok: false };
    const expected = managed.state === 'running' ? 'paused' : 'running';
    const result = await updateManaged(expected === 'paused' ? 'pause' : 'resume');
    return { ok: !result.error && managed?.id === control.clock.id && managed.state === expected };
  }, 'bar');
  localHandler('open-app', openApp, 'bar');
  localHandler('hide-bar', hideBar, 'bar');
  localHandler('study-offer-status', () => proactive.barTiming(), 'bar');
  localHandler('review-study-offer', state => {
    if (state.window.isFocused() && proactive.showingInBar()) return proactive.review();
  }, 'bar');
  localHandler('dismiss-study-offer', state => {
    if (state.window.isFocused() && proactive.showingInBar()) proactive.dismiss();
  }, 'bar');

  return { toggle, dismiss, handoff, releaseSession: () => stopManaging(),
    hasManagedSession: () => Boolean(managed),
    restoreBar, reposition, setBar, suspend, checkScheduled, cancelScheduled,
    cancelProactive() { proactive.cancel(); goalReminder.cancel(); },
  };
}

module.exports = { makeStudyAssistant };
