import type { AccountStorage } from './account.ts';
import { MAX_TITLE_LENGTH } from './clock.ts';
import { ORIGIN } from './protocol.ts';
import type { StudyCommand, StudySession, StudyState } from './protocol.ts';

const PREFIX = '/api/extension/active';
const TRACKER_KEY = 'activeStudyTracker';
export const STUDY_ALARM = 'active-study-heartbeat';
export const HEARTBEAT_MS = 60_000;

export interface Tracker {
  id: number;
  pauseCount: number;
  recordedSeconds: number;
  capturedAt: number;
}

interface Dependencies {
  getToken: () => Promise<string | null>;
  storage: AccountStorage;
  request: typeof fetch;
  now: () => number;
  schedule: (when: number | null) => Promise<void>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function seconds(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) ? Math.max(0, value) : 0;
}

export function parseSession(value: unknown): StudySession | null {
  if (!isObject(value) || typeof value.id !== 'number' || !Number.isSafeInteger(value.id) ||
      value.id <= 0 || typeof value.title !== 'string' ||
      (value.state !== 'running' && value.state !== 'paused')) return null;

  return {
    id: value.id,
    taskId: typeof value.task_id === 'string' && value.task_id.length <= 128 ? value.task_id : undefined,
    course: typeof value.course === 'string' ? value.course : undefined,
    title: value.title.slice(0, MAX_TITLE_LENGTH),
    state: value.state,
    plannedMinutes: Math.min(300, Math.max(1, seconds(value.planned_minutes))),
    activeSeconds: seconds(value.active_seconds),
    pausedSeconds: seconds(value.paused_seconds),
    pauseCount: seconds(value.pause_count),
    pausedAt: typeof value.paused_at === 'string' ? value.paused_at : null,
  };
}

function stillTracking(tracker: Tracker | undefined, session: StudySession): tracker is Tracker {
  return tracker?.id === session.id && session.state === 'running' && tracker.pauseCount === session.pauseCount;
}

export function observedSeconds(session: StudySession, tracker: Tracker | undefined, now: number): number {
  if (!stillTracking(tracker, session)) return session.activeSeconds;
  const span = Math.max(0, Math.floor((now - tracker.capturedAt) / 1000));
  const observed = span <= 90 ? span : 0;
  return Math.max(session.activeSeconds, Math.min(session.plannedMinutes * 60, tracker.recordedSeconds + observed));
}

function pausedSeconds(session: StudySession, now: number): number {
  const since = session.pausedAt ? Date.parse(session.pausedAt) : NaN;
  const additional = Number.isFinite(since) ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
  return session.pausedSeconds + additional;
}

type Failure = Exclude<StudyState, { status: 'ready' }>;
type Result = { status: 'ok'; data: Record<string, unknown> } | { status: 'conflict' } | Failure;

export function createStudyService(deps: Dependencies) {
  const { request } = deps;
  async function endpoint(token: string, path: string, body?: Record<string, unknown>): Promise<Result> {
    try {
      const response = await request(ORIGIN + PREFIX + path, {
        method: body === undefined ? 'GET' : 'POST',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(7_000),
        headers: {
          Authorization: 'Bearer ' + token,
          ...(body && { 'Content-Type': 'application/json' }),
        },
        ...(body && { body: JSON.stringify(body) }),
      });
      if (response.status === 401) return { status: 'unauthenticated' };
      if (response.status === 403) return { status: 'restricted' };
      if (response.status === 409) return { status: 'conflict' };
      if (response.status === 404) return path === '/current' ? { status: 'unsupported' } : { status: 'conflict' };
      if (!response.ok) return { status: 'unavailable' };
      const data: unknown = await response.json();
      return isObject(data) ? { status: 'ok', data } : { status: 'unavailable' };
    } catch {
      return { status: 'unavailable' };
    }
  }

  async function tracker(): Promise<Tracker | undefined> {
    const data = await deps.storage.get(TRACKER_KEY);
    return data[TRACKER_KEY] as Tracker | undefined;
  }

  async function reset() {
    await deps.storage.remove(TRACKER_KEY);
    await deps.schedule(null);
  }

  async function track(session: StudySession, now: number) {
    if (session.activeSeconds >= session.plannedMinutes * 60) {
      await reset();
      return;
    }
    await deps.storage.set({
      [TRACKER_KEY]: {
        id: session.id,
        pauseCount: session.pauseCount,
        recordedSeconds: session.activeSeconds,
        capturedAt: now,
      } satisfies Tracker,
    });
    await deps.schedule(deps.now() + HEARTBEAT_MS);
  }

  async function current(token: string): Promise<StudyState> {
    const result = await endpoint(token, '/current');
    if (result.status === 'conflict') return { status: 'unavailable' };
    if (result.status !== 'ok') return result;
    const session = parseSession(result.data.session);
    if (!session && result.data.session !== null) return { status: 'unavailable' };
    return { status: 'ready', session };
  }

  async function command(message: StudyCommand): Promise<StudyState> {
    const token = await deps.getToken();
    if (!token) return { status: 'unauthenticated' };
    const existing = await current(token);
    if (existing.status !== 'ready' || message.type === 'study.read') return existing;
    const session = existing.session;
    const now = deps.now();

    if (message.type === 'study.start') {
      if (session) return { ...existing, notice: 'You already have an open Active Study session.' };
      const title = message.title.trim().slice(0, MAX_TITLE_LENGTH) || 'Focus session';
      const result = await endpoint(token, '/start', {
        title,
        planned_minutes: message.minutes,
        ...(message.assignment && {
          task_id: message.assignment.taskId,
          course: message.assignment.course,
          due_date: message.assignment.dueDate || undefined,
        }),
      });
      if (result.status === 'conflict') return current(token);
      if (result.status !== 'ok') return result;
      const created = parseSession(result.data.session);
      if (!created) return { status: 'unavailable' };
      await track(created, deps.now());
      return { status: 'ready', session: created, created: true };
    }

    if (!session || session.id !== message.id) {
      return { ...existing, notice: 'The session changed. Review its current status before continuing.' };
    }
    const activeSeconds = observedSeconds(session, await tracker(), now);
    const totals = { active_seconds: activeSeconds, paused_seconds: pausedSeconds(session, now) };
    if (message.type === 'study.finish') {
      const result = await endpoint(token, '/' + session.id + '/finish', { ...totals, completed: message.completed });
      if (result.status === 'conflict') return current(token);
      if (result.status !== 'ok') return result;
      await reset();
      return { status: 'ready', session: null, notice: message.completed ? 'Session saved.' : 'Session ended.' };
    }

    if (message.type === 'study.pause' && session.state !== 'running') return existing;
    if (message.type === 'study.resume' && session.state !== 'paused') return existing;
    const pause = message.type === 'study.pause';
    const result = await endpoint(token, '/' + session.id + '/heartbeat', {
      ...totals,
      state: pause ? 'paused' : 'running',
      pause_count: session.pauseCount + (pause ? 1 : 0),
    });
    if (result.status === 'conflict') return current(token);
    if (result.status !== 'ok') return result;
    const updated = parseSession(result.data.session);
    if (!updated) return { status: 'unavailable' };
    if (updated.state === 'running') await track(updated, now);
    else await reset();
    return { status: 'ready', session: updated };
  }

  async function tick() {
    const activeTracker = await tracker();
    const token = await deps.getToken();
    if (!token || !activeTracker) {
      await reset();
      return;
    }

    const existing = await current(token);
    if (existing.status === 'unavailable') {
      await deps.schedule(deps.now() + HEARTBEAT_MS);
      return;
    }
    if (existing.status !== 'ready' || !existing.session || !stillTracking(activeTracker, existing.session)) {
      await reset();
      return;
    }

    const now = deps.now();
    const session = existing.session;
    // Progress updates carry no state, so they cannot undo a pause on the website.
    const result = await endpoint(token, '/' + session.id + '/heartbeat', {
      active_seconds: observedSeconds(session, activeTracker, now),
    });
    if (result.status === 'unavailable') {
      await deps.schedule(deps.now() + HEARTBEAT_MS);
      return;
    }
    const updated = result.status === 'ok' ? parseSession(result.data.session) : null;
    if (updated && stillTracking(activeTracker, updated)) await track(updated, now);
    else await reset();
  }

  async function restore() {
    const activeTracker = await tracker();
    if (!activeTracker) return;
    const token = await deps.getToken();
    if (!token) {
      await reset();
      return;
    }
    const now = deps.now();
    // A browser restart resumes from what the server recorded, excluding closed time.
    await deps.storage.set({ [TRACKER_KEY]: { ...activeTracker, capturedAt: now } });
    await deps.schedule(now + HEARTBEAT_MS);
  }

  return { command, tick, reset, restore };
}
