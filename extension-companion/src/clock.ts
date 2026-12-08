export const MINUTE_MS = 60_000;
export const DURATIONS = [5, 15, 25, 45, 60] as const;
export const MAX_TITLE_LENGTH = 120;

export interface FocusSession {
  id: string;
  title: string;
  durationMs: number;
  elapsedMs: number;
  runningSince: number | null;
  endedAs: 'elapsed' | 'finished' | null;
  remind: boolean;
}

export function startSession(input: {
  title: string;
  minutes: number;
  remind: boolean;
  startsAt?: number | null;
}, now: number, id: string): FocusSession {
  if (!DURATIONS.some((minutes) => minutes === input.minutes)) {
    throw new Error('Choose one of the available timer lengths.');
  }
  if (input.startsAt != null && (
    !Number.isFinite(input.startsAt) || input.startsAt <= now || input.startsAt - now > 30 * 24 * 60 * MINUTE_MS
  )) {
    throw new Error('Choose a future start time within 30 days.');
  }
  const title = input.title.trim().slice(0, MAX_TITLE_LENGTH);
  return {
    id,
    title: title || 'Focus session',
    durationMs: input.minutes * MINUTE_MS,
    elapsedMs: 0,
    runningSince: input.startsAt ?? now,
    endedAs: null,
    remind: input.remind,
  };
}

export function elapsedMs(session: FocusSession, now: number): number {
  const runningMs = session.runningSince === null ? 0 : Math.max(0, now - session.runningSince);
  return Math.min(session.durationMs, session.elapsedMs + runningMs);
}

export function deadline(session: FocusSession): number | null {
  if (session.runningSince === null) return null;
  return session.runningSince + session.durationMs - session.elapsedMs;
}

export function reconcile(session: FocusSession, now: number): FocusSession {
  const endsAt = deadline(session);
  if (endsAt === null || now < endsAt) return session;
  return { ...session, elapsedMs: session.durationMs, runningSince: null, endedAs: 'elapsed' };
}

export function changeSession(
  session: FocusSession,
  action: 'pause' | 'resume' | 'finish',
  now: number,
): FocusSession {
  if (session.endedAs) return session;
  switch (action) {
    case 'pause':
      return { ...session, elapsedMs: elapsedMs(session, now), runningSince: null };
    case 'resume':
      return { ...session, runningSince: session.runningSince ?? now };
    case 'finish':
      return { ...session, elapsedMs: elapsedMs(session, now), runningSince: null, endedAs: 'finished' };
  }
}

export function formatClock(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return [Math.floor(seconds / 60), seconds % 60].map((part) => String(part).padStart(2, '0')).join(':');
}
