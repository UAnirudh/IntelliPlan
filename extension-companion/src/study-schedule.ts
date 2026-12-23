import type { AccountStorage } from './account.ts';
import { canvasAssignmentUrl } from './account.ts';
import { MAX_TITLE_LENGTH } from './clock.ts';
import type { ScheduledStudy, ScheduleCommand, StudyCommand, StudyState } from './protocol.ts';

export const SCHEDULE_KEY = 'scheduledActiveStudy';
export const SCHEDULE_ALARM = 'scheduled-active-study';
export const SCHEDULE_NOTICE = 'scheduled-active-study-started';

const RETRY_WINDOW_MS = 5 * 60_000;
const MAX_ADVANCE_MS = 30 * 24 * 60 * 60_000;
type StoredSchedule = ScheduledStudy & { accountFingerprint: string };

interface Dependencies {
  getToken: () => Promise<string | null>;
  command: (command: StudyCommand) => Promise<StudyState>;
  storage: AccountStorage;
  now: () => number;
  uuid: () => string;
  schedule: (when: number | null) => Promise<void>;
  notify: () => Promise<void>;
  openResource: (url: string) => Promise<void>;
}

async function fingerprint(token: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function forPopup(schedule: StoredSchedule): ScheduledStudy {
  const { accountFingerprint: _, ...result } = schedule;
  return result;
}

export function createStudyScheduler(deps: Dependencies) {
  async function load(): Promise<StoredSchedule | undefined> {
    const result = await deps.storage.get(SCHEDULE_KEY);
    return result[SCHEDULE_KEY] as StoredSchedule | undefined;
  }

  async function save(plan: StoredSchedule) {
    await deps.storage.set({ [SCHEDULE_KEY]: plan });
    return forPopup(plan);
  }

  async function clear() {
    await deps.storage.remove(SCHEDULE_KEY);
    await deps.schedule(null);
  }

  async function block(plan: StoredSchedule, message: string) {
    const stored = await save({ ...plan, status: 'blocked', message });
    await deps.schedule(null);
    return stored;
  }

  async function tick(): Promise<ScheduledStudy | null> {
    const plan = await load();
    if (!plan) return null;
    if (plan.status === 'attempting') {
      return block(plan, 'Could not confirm the start. Check Active Study before opening another session.');
    }
    if (plan.status !== 'pending') return forPopup(plan);

    const now = deps.now();
    if (now < plan.startsAt) {
      await deps.schedule(plan.startsAt);
      return forPopup(plan);
    }

    const token = await deps.getToken();
    if (!token || plan.accountFingerprint !== await fingerprint(token)) {
      return block(plan, 'Your account changed before the session could start.');
    }
    if (now - plan.startsAt > RETRY_WINDOW_MS) {
      return block(plan, 'The browser missed the scheduled start. Start the session manually.');
    }

    // A read failure has no side effects and can safely retry. A submitted start
    // may have reached the server, so retries stop before the first write.
    const current = await deps.command({ type: 'study.read' });
    if (current.status === 'unavailable') {
      await deps.schedule(now + 60_000);
      return forPopup(plan);
    }
    if (current.status !== 'ready') return block(plan, 'IntelliPlan could not authorize this scheduled session.');
    if (current.session) return block(plan, 'You already had an open Active Study session.');
    if (deps.now() - plan.startsAt > RETRY_WINDOW_MS) {
      return block(plan, 'The browser missed the scheduled start. Start the session manually.');
    }

    await save({ ...plan, status: 'attempting' });
    const result = await deps.command({
      type: 'study.start', title: plan.title, minutes: plan.minutes, assignment: plan.assignment,
    });
    if (result.status === 'ready' && result.created && result.session) {
      let stored = await save({ ...plan, status: 'fired' });
      await deps.schedule(null);
      // A fired plan never executes again. Persist that transition before opening
      // the chosen resource so restarts cannot open duplicate tabs.
      const resource = canvasAssignmentUrl(plan.resourceUrl);
      if (plan.openResource && resource) {
        try {
          await deps.openResource(resource);
        } catch {
          stored = await save({ ...plan, status: 'fired', message: 'Session started. Open the assignment below.' });
        }
      }
      await deps.notify().catch(() => undefined);
      return stored;
    }
    if (result.status === 'ready' && result.session) {
      return block(plan, 'Another Active Study session was already open.');
    }
    return block(plan, 'Could not confirm the start. Check Active Study before opening another session.');
  }

  async function command(message: ScheduleCommand): Promise<ScheduledStudy | null> {
    if (message.type === 'schedule.read') return tick();
    if (message.type === 'schedule.clear') {
      const plan = await load();
      if (plan?.id === message.id) {
        await clear();
        return null;
      }
      return plan ? forPopup(plan) : null;
    }

    if (!Number.isInteger(message.minutes) || message.minutes < 1 || message.minutes > 300) {
      throw new Error('Choose a duration between 1 and 300 minutes.');
    }
    const prior = await load();
    const token = await deps.getToken();
    if (!token) throw new Error('Connect your IntelliPlan account before scheduling.');
    const accountFingerprint = await fingerprint(token);
    const now = deps.now();
    if (!Number.isSafeInteger(message.startsAt) || message.startsAt <= now + 30_000 ||
        message.startsAt - now > MAX_ADVANCE_MS) {
      throw new Error('Choose a time between one minute and 30 days from now.');
    }

    if (message.type === 'schedule.edit') {
      if (!prior || prior.id !== message.id || prior.status !== 'pending' ||
          prior.accountFingerprint !== accountFingerprint) {
        throw new Error('This scheduled session has changed.');
      }
      // Rotate the ID so an older popup cannot replace or cancel the edited start.
      const stored = await save({
        ...prior,
        id: deps.uuid(),
        startsAt: message.startsAt,
        minutes: message.minutes,
      });
      try {
        await deps.schedule(message.startsAt);
      } catch (error) {
        await save(prior);
        await deps.schedule(prior.startsAt);
        throw error;
      }
      return stored;
    }

    if (prior?.status === 'pending' || prior?.status === 'attempting') {
      throw new Error('Cancel the current schedule before making another.');
    }
    const current = await deps.command({ type: 'study.read' });
    if (current.status !== 'ready') throw new Error('Reconnect Active Study before scheduling a session.');

    const { assignment } = message;
    const stored = await save({
      id: deps.uuid(),
      accountFingerprint,
      title: message.title.trim().slice(0, MAX_TITLE_LENGTH) || 'Focus session',
      minutes: message.minutes,
      startsAt: message.startsAt,
      status: 'pending',
      assignment,
      resourceUrl: canvasAssignmentUrl(message.resourceUrl),
      openResource: message.openResource === true,
    });
    await deps.schedule(message.startsAt);
    return stored;
  }

  return { command, clear, tick };
}
