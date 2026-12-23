import { createStudyReturn } from './return-study.ts';
import { type FocusTab, closeCandidate, verifiedCloseId, pauseUntil, validTargets, warningHost } from './focus-warnings.ts';
import { createAccountService } from './account.ts';
import { createStudyService, STUDY_ALARM } from './study.ts';
import { newPairing, pairedCode } from './pairing.ts';
import { createStudyScheduler, SCHEDULE_ALARM, SCHEDULE_NOTICE } from './study-schedule.ts';
import { askTutor, TUTOR_MAX_QUESTION } from './tutor.ts';
import { changeSession, deadline, reconcile, startSession } from './clock.ts';
import type { FocusSession } from './clock.ts';
import {
  ORIGIN, DEFAULT_SETTINGS, SETTINGS_KEY, TIMER_KEY,
} from './protocol.ts';
import type { WarningPlan, DesktopCommand, DesktopState, AccountCommand, AccountState, ScheduleCommand, ScheduledStudy, StudyCommand, TimerCommand, TimerSettings, TimerState, TutorCommand } from './protocol.ts';

const ALARM = 'focus-timer';
const NOTICE = 'focus-timer-done';
const storageRestricted = chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  .then(() => true, () => false);
const trustedStorage = {
  async get(key: string) {
    if (!(await storageRestricted)) throw new Error('Trusted storage is unavailable.');
    return chrome.storage.local.get(key);
  },
  async set(values: Record<string, unknown>) {
    if (!(await storageRestricted)) throw new Error('Trusted storage is unavailable.');
    return chrome.storage.local.set(values);
  },
  async remove(key: string) {
    if (!(await storageRestricted)) throw new Error('Trusted storage is unavailable.');
    return chrome.storage.local.remove(key);
  },
};
const account = createAccountService(trustedStorage, fetch);
const study = createStudyService({
  getToken: account.getToken,
  storage: trustedStorage,
  request: fetch,
  now: Date.now,
  schedule: async (when) => {
    if (when === null) await chrome.alarms.clear(STUDY_ALARM);
    else await chrome.alarms.create(STUDY_ALARM, { when });
  },
});

const scheduler = createStudyScheduler({
  getToken: account.getToken,
  command: study.command,
  storage: trustedStorage,
  now: Date.now,
  uuid: () => crypto.randomUUID(),
  schedule: async (when) => {
    if (when === null) await chrome.alarms.clear(SCHEDULE_ALARM);
    else await chrome.alarms.create(SCHEDULE_ALARM, { when });
  },
  notify: async () => {
    await chrome.notifications.create(SCHEDULE_NOTICE, {
      type: 'basic',
      iconUrl: 'icons/icon-128.png',
      title: 'Active Study started',
      message: 'Your scheduled IntelliPlan session is open.',
    });
  },
  openResource: async (url) => { await chrome.tabs.create({ url, active: false }); },
});

let timerQueue = Promise.resolve();
let accountQueue = Promise.resolve();

function queueTimer<T>(operation: () => Promise<T>): Promise<T> {
  const next = timerQueue.then(operation);
  timerQueue = next.then(() => undefined, () => undefined);
  return next;
}

function queueAccount<T>(operation: () => Promise<T>): Promise<T> {
  const next = accountQueue.then(operation);
  accountQueue = next.then(() => undefined, () => undefined);
  return next;
}

async function readTimer(): Promise<TimerState> {
  const data = await chrome.storage.local.get([TIMER_KEY, SETTINGS_KEY]);
  return {
    session: (data[TIMER_KEY] as FocusSession | undefined) ?? null,
    settings: (data[SETTINGS_KEY] as TimerSettings | undefined) ?? DEFAULT_SETTINGS,
  };
}

async function refreshTimerUi(session: FocusSession | null): Promise<void> {
  const startsAt = session?.runningSince;
  const scheduled = startsAt != null && startsAt > Date.now();
  const when = scheduled ? startsAt : session ? deadline(session) : null;
  const alarm = await chrome.alarms.get(ALARM);
  if (when === null) {
    if (alarm) await chrome.alarms.clear(ALARM);
  } else if (alarm?.scheduledTime !== when) {
    await chrome.alarms.create(ALARM, { when });
  }
  await Promise.all([
    chrome.action.setBadgeBackgroundColor({ color: '#17473c' }),
    chrome.action.setBadgeText({
      text: session?.endedAs === 'elapsed' ? 'Done' : scheduled ? 'Set' : when !== null ? 'On' : '',
    }),
  ]);
}

async function finishExpired(state: TimerState, now: number): Promise<TimerState> {
  if (!state.session) return state;
  const session = reconcile(state.session, now);
  if (session === state.session) return state;

  // Persist completion before notifying so a later worker run cannot repeat it.
  await chrome.storage.local.set({ [TIMER_KEY]: session });
  if (session.remind) {
    await chrome.notifications.create(NOTICE, {
      type: 'basic',
      iconUrl: 'icons/icon-128.png',
      title: 'Focus timer complete',
      message: 'Your IntelliPlan focus timer ended.',
    }).catch(() => undefined);
  }
  return { ...state, session };
}

async function doTimer(command: TimerCommand): Promise<TimerState> {
  const now = Date.now();
  let state = await finishExpired(await readTimer(), now);
  const { session } = state;

  if (command.type === 'timer.start') {
    if (session && !session.endedAs) throw new Error('Finish the current timer before starting another.');
    const next = startSession(command, now, crypto.randomUUID());
    state = { session: next, settings: { minutes: command.minutes, remind: command.remind } };
    await chrome.storage.local.set({ [TIMER_KEY]: next, [SETTINGS_KEY]: state.settings });
    await chrome.notifications.clear(NOTICE).catch(() => undefined);
  } else if ('id' in command && session?.id === command.id) {
    if (command.type === 'timer.clear' || command.type === 'timer.cancel') {
      const scheduled = session.runningSince !== null && session.runningSince > now;
      if (command.type === 'timer.cancel' ? !scheduled : !session.endedAs) {
        throw new Error('This timer has already changed.');
      }
      await chrome.storage.local.remove(TIMER_KEY);
      await chrome.notifications.clear(NOTICE).catch(() => undefined);
      state = { ...state, session: null };
    } else {
      const action = command.type === 'timer.pause' ? 'pause' : command.type === 'timer.resume' ? 'resume' : 'finish';
      const changed = changeSession(session, action, now);
      if (changed !== session) await chrome.storage.local.set({ [TIMER_KEY]: changed });
      state = { ...state, session: changed };
    }
  }
  await refreshTimerUi(state.session);
  return state;
}

function restoreTimer() {
  void queueTimer(() => doTimer({ type: 'timer.read' })).catch(() => undefined);
}

function timerCommand(message: Record<string, unknown>): TimerCommand | null {
  switch (message.type) {
    case 'timer.read':
      return { type: message.type };
    case 'timer.start':
      if (typeof message.title !== 'string' || typeof message.minutes !== 'number' ||
          typeof message.remind !== 'boolean' || (message.startsAt !== null && typeof message.startsAt !== 'number')) return null;
      return { type: message.type, title: message.title, minutes: message.minutes, remind: message.remind, startsAt: message.startsAt };
    case 'timer.pause':
    case 'timer.resume':
    case 'timer.finish':
    case 'timer.clear':
    case 'timer.cancel':
      return typeof message.id === 'string' ? { type: message.type, id: message.id } : null;
    default:
      return null;
  }
}

function accountCommand(message: Record<string, unknown>): AccountCommand | null {
  switch (message.type) {
    case 'account.read':
    case 'account.disconnect':
    case 'account.pair':
      return { type: message.type };
    case 'account.connect':
      if (typeof message.email !== 'string' || !message.email || message.email.length > 320 ||
          typeof message.password !== 'string' || !message.password || message.password.length > 1024) return null;
      return { type: message.type, email: message.email, password: message.password };
    default:
      return null;
  }
}

function studyAssignment(value: unknown): ScheduledStudy['assignment'] {
  if (typeof value !== 'object' || value === null) return undefined;
  const item = value as Record<string, unknown>;
  if (typeof item.course !== 'string' || typeof item.dueDate !== 'string') return undefined;
  return {
    taskId: typeof item.taskId === 'string' ? item.taskId.slice(0, 128) : undefined,
    course: item.course.slice(0, 256),
    dueDate: /^\d{4}-\d{2}-\d{2}$/.test(item.dueDate) ? item.dueDate : '',
  };
}

function isStudyMinutes(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 300;
}

function scheduleCommand(message: Record<string, unknown>): ScheduleCommand | null {
  switch (message.type) {
    case 'schedule.read':
      return { type: message.type };
    case 'schedule.clear':
      return typeof message.id === 'string' ? { type: message.type, id: message.id } : null;
    case 'schedule.edit':
      if (typeof message.id !== 'string' || !message.id || typeof message.startsAt !== 'number' ||
          !isStudyMinutes(message.minutes)) return null;
      return { type: message.type, id: message.id, startsAt: message.startsAt, minutes: message.minutes };
    case 'schedule.create':
      if (typeof message.title !== 'string' || typeof message.startsAt !== 'number' ||
          !isStudyMinutes(message.minutes)) return null;
      return {
        type: message.type,
        title: message.title,
        startsAt: message.startsAt,
        minutes: message.minutes,
        assignment: studyAssignment(message.assignment),
        resourceUrl: typeof message.resourceUrl === 'string' ? message.resourceUrl : undefined,
        openResource: message.openResource === true,
      };
    default:
      return null;
  }
}

function tutorCommand(message: Record<string, unknown>): TutorCommand | null {
  if (message.type !== 'tutor.ask' || typeof message.question !== 'string') return null;
  const question = message.question.trim();
  if (!question || question.length > TUTOR_MAX_QUESTION) return null;
  const conversationId = message.conversationId;
  if (conversationId !== undefined &&
      (typeof conversationId !== 'number' || !Number.isSafeInteger(conversationId) || conversationId <= 0)) return null;
  return { type: message.type, question, conversationId };
}

async function doTutor(command: TutorCommand) {
  const token = await account.getToken();
  const result = await askTutor(command, token);
  return token === await account.getToken() ? result : { status: 'unauthenticated' };
}

function studyCommand(message: Record<string, unknown>): StudyCommand | null {
  switch (message.type) {
    case 'study.read':
      return { type: message.type };
    case 'study.start': {
      if (typeof message.title !== 'string' || !isStudyMinutes(message.minutes)) return null;
      const assignment = studyAssignment(message.assignment);
      return { type: message.type, title: message.title, minutes: message.minutes, assignment };
    }
    case 'study.pause':
    case 'study.resume':
    case 'study.finish':
      if (typeof message.id !== 'number' || !Number.isSafeInteger(message.id) || message.id <= 0) return null;
      return message.type === 'study.finish'
        ? typeof message.completed === 'boolean' ? { type: message.type, id: message.id, completed: message.completed } : null
        : { type: message.type, id: message.id };
    default:
      return null;
  }
}

async function pairAccount(): Promise<AccountState> {
  if (!(await storageRestricted)) return { status: 'pair-unavailable' };
  try {
    const id = chrome.runtime.id;
    const { url, verifier, state } = await newPairing(id);
    const callback = await chrome.identity.launchWebAuthFlow({ url, interactive: true });
    const code = callback ? pairedCode(callback, chrome.identity.getRedirectURL('pair'), state) : null;
    if (!code) return { status: 'pair-incomplete' };
    return await account.exchangePairing(id, code, verifier);
  } catch {
    return { status: 'pair-incomplete' };
  }
}

const DESKTOP_KEY = 'desktopRegistration';

function id(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(value);
}

function desktopCommand(payload: Record<string, unknown>): DesktopCommand | null {
  const { type, requestId, pairId } = payload;
  if (type === 'desktop.read' || type === 'desktop.stop') return { type };
  if ((type === 'desktop.warn' || type === 'desktop.closeTabs') && id(pairId) && typeof payload.sessionRef === 'string' &&
      /^[a-f0-9]{64}$/.test(payload.sessionRef) && typeof payload.host === 'string' && validTargets([payload.host])) {
    return { type, pairId, sessionRef: payload.sessionRef, host: payload.host };
  }
  if (type === 'desktop.claim' && id(requestId)) return { type, requestId };
  if (type === 'desktop.disconnect' && id(pairId)) return { type, pairId };
  return null;
}

async function post(action: string, body: object, registration?: string): Promise<Record<string, unknown> | null> {
  const token = await account.getToken();
  if (!token) throw new Error();

  const response = await fetch(ORIGIN + '/api/extension/desktop/' + action, {
    method: 'POST',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      ...(registration ? { 'X-Plani-Registration': registration } : {}),
    },
    body: JSON.stringify(body),
  });

  if (response.status === 403) return null;
  if (!response.ok) throw new Error();

  const data = await response.json();

  if (Array.isArray(data)) throw new Error();
  if (typeof data !== 'object' || data === null) throw new Error();

  return data as Record<string, unknown>;
}

type Warning = { closing: boolean; key: string; pairId: string; sessionRef: string; host: string; lastShown: number };
const NOTICE_ID = 'study-site-reminder';
const WARNING_KEY = 'sessionSiteWarning';

async function readWarning(): Promise<Warning | null> {
  const value = (await chrome.storage.session.get(WARNING_KEY))[WARNING_KEY] as Warning | undefined;
  return value && id(value.pairId) && validTargets([value.host]) ? value : null;
}

async function stopWarning() {
  const old = await readWarning();
  await chrome.storage.session.remove(WARNING_KEY);
  await chrome.storage.session.remove('sitePause');
  await chrome.alarms.clear(WARNING_KEY);
  await chrome.notifications.clear(NOTICE_ID);
  if (old) await releaseSite(old.host);
}

async function releaseSite(host: string) {
  await chrome.permissions.remove({ origins: ['https://*.' + host + '/*'] });
}

async function readPlan(pairId: string): Promise<WarningPlan | null> {
  const registration = (await trustedStorage.get(DESKTOP_KEY))[DESKTOP_KEY];
  if (!id(registration)) return null;
  const result = await post('warnings', { pairId }, registration);
  if (result?.available !== true || typeof result.sessionRef !== 'string' ||
      !/^[a-f0-9]{64}$/.test(result.sessionRef) || !validTargets(result.targets)) return null;
  const targets = result.targets.filter(host => warningHost('https://' + host, [host]));
  return targets.length ? { sessionRef: result.sessionRef, targets } : null;
}

async function saveWarning(warning: Warning) {
  await chrome.storage.session.set({ [WARNING_KEY]: warning });
}

async function scheduleWarning() {
  await chrome.alarms.create(WARNING_KEY, { when: Date.now() + 30000 });
}

// Keep the local override responsive even while the account queue is fetching a plan.
async function setReminderPause(key: string, resume: boolean) {
  const warning = await readWarning();
  if (!warning || warning.key !== key) throw new Error('Reminder changed');
  const until = resume ? 0 : Date.now() + 600000;
  await chrome.storage.session.set({ sitePause: { key, until } });
  if (!resume) await chrome.notifications.clear(NOTICE_ID);
  return true;
}

async function paused(warning: Warning) {
  const { sitePause } = await chrome.storage.session.get('sitePause');
  return pauseUntil(sitePause, warning.key, Date.now()) > 0;
}

// Invalidate in-flight checks synchronously, including requests waiting on the account queue.
let closeRevision = 0;
function invalidateClose() { closeRevision++; }

// Subscribe only while checking a candidate. Ordinary browsing must not wake the worker.
async function checkClosingWindow(warning: Warning, revision: number, deadline: number) {
  chrome.tabs.onUpdated.addListener(invalidateClose);
  chrome.tabs.onRemoved.addListener(invalidateClose);
  chrome.tabs.onDetached.addListener(invalidateClose);
  chrome.permissions.onRemoved.addListener(invalidateClose);
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab && closeCandidate(tab, warning.host)) {
      await closeFocusedTab(warning, tab, revision, deadline);
    }
  } finally {
    chrome.tabs.onUpdated.removeListener(invalidateClose);
    chrome.tabs.onRemoved.removeListener(invalidateClose);
    chrome.tabs.onDetached.removeListener(invalidateClose);
    chrome.permissions.onRemoved.removeListener(invalidateClose);
  }
}

async function closeFocusedTab(
  warning: Warning,
  before: FocusTab,
  revision: number,
  deadline: number
) {
  const [current, pausedStatus, hasPermission] = await Promise.all([
    readWarning(),
    paused(warning),
    chrome.permissions.contains({ origins: ['https://*.' + warning.host + '/*'] })
  ]);

  if (
    current && current.key === warning.key &&
    current.closing === true &&
    current.sessionRef === warning.sessionRef &&
    current.pairId === warning.pairId &&
    current.host === warning.host &&
    !pausedStatus &&
    hasPermission
  ) {
    const win = await chrome.windows.getLastFocused({ populate: true });

    if (
      win &&
      win.type === 'normal' &&
      win.focused && win.incognito === false && Array.isArray(win.tabs) &&
      win.id === before.windowId
    ) {
      const tabId = verifiedCloseId(before, win.tabs, warning.host);

      if (
        tabId !== null &&
        revision === closeRevision &&
        Date.now() < deadline
      ) {
        await chrome.tabs.remove(tabId);
      }
    }
  }
}

async function checkWarning(revision: number) {
  const deadline = Date.now() + 8000;
  try {
    const warning = await readWarning();
    if (!warning) return;
    if (await paused(warning)) {
      await scheduleWarning();
      return;
    }

    const plan = await readPlan(warning.pairId);
    const hasPermission = await chrome.permissions.contains({ origins: [`https://*.${warning.host}/*`] });

    if (!plan || plan.sessionRef !== warning.sessionRef || !plan.targets.includes(warning.host) || !hasPermission) {
      await stopWarning();
      return;
    }

    await scheduleWarning();
    if (Date.now() - warning.lastShown < 300000 || await paused(warning)) return;
    if (warning.closing === true) {
      await checkClosingWindow(warning, revision, deadline);
      return;
    }
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });

    if (!tab || tab.incognito || !warningHost(tab.url, [warning.host]) || await paused(warning)) {
      return;
    }

    await chrome.notifications.create(NOTICE_ID, {
      type: 'basic',
      iconUrl: 'icons/icon-128.png',
      title: 'Study check-in',
      message: 'Ready to return to your study session?'
    });

    if (await paused(warning)) await chrome.notifications.clear(NOTICE_ID);
    await saveWarning({ ...warning, lastShown: Date.now() });
  } catch {
    await stopWarning();
  }
}

async function desktopAction(command: DesktopCommand): Promise<DesktopState> {
  try {
    const storage = await trustedStorage.get(DESKTOP_KEY);
    const registration = storage[DESKTOP_KEY];

    switch (command.type) {
      case 'desktop.stop':
        await stopWarning();
        return desktopAction({ type: 'desktop.read' });
      case 'desktop.closeTabs':
      case 'desktop.warn': {
        const { pairId, sessionRef, host } = command;
        const existing = await readWarning();
        if (existing) {
          if (existing.host !== host) await releaseSite(host);
          return { status: 'error' };
        }
        try {
          const plan = await readPlan(pairId);
          if (!plan || plan.sessionRef !== sessionRef || !plan.targets.includes(host) ||
              !await chrome.permissions.contains({ origins: ['https://*.' + host + '/*'] })) {
            throw new Error('Site reminders unavailable');
          }
          await saveWarning({ closing: command.type === 'desktop.closeTabs', key: crypto.randomUUID(), pairId, sessionRef, host, lastShown: 0 });
          await scheduleWarning();
          const result = await desktopAction({ type: 'desktop.read' });
          if (result.status !== 'paired') await stopWarning();
          return result;
        } catch {
          await stopWarning();
          await releaseSite(host);
          return { status: 'error' };
        }
      }
      case 'desktop.claim': {
        await stopWarning();
        if (id(registration) && await post('status', {}, registration)) return { status: 'error' };
        const res = await post('claim', { requestId: command.requestId, label: 'Study Companion' });
        if (res && id(res.registration)) {
          await trustedStorage.set({ [DESKTOP_KEY]: res.registration });
          await chrome.tabs.create({ url: `${ORIGIN}/extension/desktop/approve/${command.requestId}` });
          return { status: 'waiting' };
        }
        break;
      }

      case 'desktop.disconnect': {
        await stopWarning();
        if (registration && id(registration)) {
          const res = await post('disconnect', { pairId: command.pairId }, registration);
          if (res && res.disconnected === true) {
            await trustedStorage.remove(DESKTOP_KEY);
            return { status: 'available', requests: [] };
          }
        }
        return { status: 'error' };
      }

      case 'desktop.read': {
        if (registration && id(registration)) {
          const res = await post('status', {}, registration);
          if (res && id(res.pairId) && typeof res.label === 'string' && res.label.length <= 60) {
            const plan = await readPlan(res.pairId).catch(() => null);
            const warning = await readWarning();
            if (warning && (warning.pairId !== res.pairId || warning.sessionRef !== plan?.sessionRef ||
                !plan?.targets.includes(warning.host))) await stopWarning();
            return { status: 'paired', label: res.label, pairId: res.pairId, plan };
          }
        }

        if (await readWarning()) await stopWarning();
        const pending = await post('pending', {});
        if (pending && Array.isArray(pending.requests)) {
          const validRequests = pending.requests.slice(0, 10).filter(req =>
            req && id(req.requestId) && typeof req.label === 'string'
          ).map(req => ({ requestId: req.requestId, label: req.label }));

          return { status: 'available', requests: validRequests };
        }
        break;
      }
    }
    return { status: 'error' };
  } catch (e) {
    return { status: 'error' };
  }
}

async function doAccount(command: AccountCommand) {
  switch (command.type) {
    case 'account.read':
      return account.read();
    case 'account.pair':
      await stopWarning();
      await study.reset();
      return pairAccount();
    case 'account.connect':
      await stopWarning();
      await study.reset();
      return account.connect(command.email, command.password);
    case 'account.disconnect':
      await stopWarning();
      await trustedStorage.remove(DESKTOP_KEY);
      await scheduler.clear();
      await study.reset();
      return account.disconnect();
  }
}

function restoreCompanion() {
  restoreTimer();
  void queueAccount(async () => {
    await study.restore();
    await scheduler.tick();
  }).catch(() => undefined);
}
chrome.runtime.onInstalled.addListener(restoreCompanion);
chrome.runtime.onStartup.addListener(restoreCompanion);
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === WARNING_KEY) {
    const revision = closeRevision;
    void queueAccount(() => checkWarning(revision)).catch(() => undefined);
  }
  if (alarm.name === ALARM) restoreTimer();
  if (alarm.name === STUDY_ALARM) void queueAccount(study.tick).catch(() => undefined);
  if (alarm.name === SCHEDULE_ALARM) void queueAccount(scheduler.tick).catch(() => undefined);
});
const returnToStudy = createStudyReturn(chrome.tabs);
chrome.notifications.onClicked.addListener((id) => {
  if (id !== NOTICE_ID && id !== NOTICE && id !== SCHEDULE_NOTICE) return;
  void returnToStudy().catch(() => undefined);
  void chrome.notifications.clear(id).catch(() => undefined);
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const trustedPage = sender.url === chrome.runtime.getURL('popup.html') ||
    sender.url === chrome.runtime.getURL('sidepanel.html');
  if (sender.id !== chrome.runtime.id || !trustedPage) return;
  if (!message || typeof message !== 'object') return;
  const payload = message as Record<string, unknown>;
  const desktop = desktopCommand(payload);
  const timer = timerCommand(payload);
  const accountMessage = accountCommand(payload);
  const studyMessage = studyCommand(payload);
  const scheduleMessage = scheduleCommand(payload);
  const tutorMessage = tutorCommand(payload);
  if (payload.type === 'reminder.pause' || desktop?.type === 'desktop.stop' ||
      desktop?.type === 'desktop.disconnect' || (accountMessage && accountMessage.type !== 'account.read') ||
      (studyMessage && studyMessage.type !== 'study.read')) closeRevision++;
  const operation = timer ? queueTimer(() => doTimer(timer))
    : payload.type === 'reminder.pause' && typeof payload.key === 'string' && typeof payload.resume === 'boolean'
      ? setReminderPause(payload.key, payload.resume)
    : desktop ? queueAccount(() => desktopAction(desktop))
    : accountMessage ? queueAccount(() => doAccount(accountMessage))
    : studyMessage ? queueAccount(() => study.command(studyMessage))
    : scheduleMessage ? queueAccount(() => scheduler.command(scheduleMessage))
    : tutorMessage ? doTutor(tutorMessage) : null;
  if (!operation) {
    respond({ ok: false, message: 'The companion could not read that action.' });
    return;
  }
  void operation.then(
    (data) => respond({ ok: true, data }),
    () => respond({ ok: false, message: 'The companion could not save that change. Try again.' }),
  );
  return true;
});
