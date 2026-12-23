import type { FocusSession } from './clock.ts';

export const ORIGIN = 'https://intelliplan.tech';
export const ACTIVE_STUDY_URL = ORIGIN + '/active';
export const TUTOR_URL = ORIGIN + '/tutor';
export const SIGN_IN_URL = ORIGIN + '/login';

export const TIMER_KEY = 'focusSession';
export const SETTINGS_KEY = 'timerSettings';

export interface TimerSettings {
  minutes: number;
  remind: boolean;
}

export const DEFAULT_SETTINGS: TimerSettings = { minutes: 25, remind: true };

export interface Assignment {
  id: string;
  title: string;
  course: string;
  dueDate: string;
  group: 'today' | 'overdue' | 'upcoming';
  url?: string;
  taskId?: string;
}

export type AccountState =
  | { status: 'disconnected' | 'sign-in' | 'restricted' | 'pair-incomplete' | 'pair-unavailable' }
  | { status: 'unavailable'; linked: boolean }
  | { status: 'connected'; assignments: Assignment[] };

export type TimerCommand =
  | { type: 'timer.read' }
  | { type: 'timer.start'; title: string; minutes: number; remind: boolean; startsAt: number | null }
  | { type: 'timer.pause' | 'timer.resume' | 'timer.finish' | 'timer.clear' | 'timer.cancel'; id: string };

export type AccountCommand =
  | { type: 'account.read' | 'account.disconnect' | 'account.pair' }
  | { type: 'account.connect'; email: string; password: string };
export interface TimerState {
  session: FocusSession | null;
  settings: TimerSettings;
}

export interface StudySession {
  taskId?: string;
  course?: string;
  id: number;
  title: string;
  state: 'running' | 'paused';
  plannedMinutes: number;
  activeSeconds: number;
  pausedSeconds: number;
  pauseCount: number;
  pausedAt: string | null;
}

export type StudyState =
  | { status: 'ready'; session: StudySession | null; notice?: string; created?: boolean }
  | { status: 'unauthenticated' | 'restricted' | 'unsupported' | 'unavailable' };

export type StudyCommand =
  | { type: 'study.read' }
  | { type: 'study.start'; title: string; minutes: number; assignment?: Pick<Assignment, 'taskId' | 'course' | 'dueDate'> }
  | { type: 'study.pause' | 'study.resume'; id: number }
  | { type: 'study.finish'; id: number; completed: boolean };

export interface ScheduledStudy {
  id: string;
  title: string;
  minutes: number;
  startsAt: number;
  status: 'pending' | 'attempting' | 'fired' | 'blocked';
  assignment?: Pick<Assignment, 'taskId' | 'course' | 'dueDate'>;
  resourceUrl?: string;
  openResource?: boolean;
  message?: string;
}

export type ScheduleCommand =
  | { type: 'schedule.read' }
  | { type: 'schedule.edit'; id: string; startsAt: number; minutes: number }
  | { type: 'schedule.clear'; id: string }
  | { type: 'schedule.create'; title: string; minutes: number; startsAt: number;
      assignment?: ScheduledStudy['assignment']; resourceUrl?: string; openResource?: boolean };

export type TutorCommand = { type: 'tutor.ask'; question: string; conversationId?: number };

export type TutorReply =
  | { status: 'answered'; reply: string; conversationId?: number }
  | { status: 'unauthenticated' | 'restricted' | 'unsupported' | 'conversation-missing' | 'limited' | 'unavailable' };

export type WarningPlan = { sessionRef: string; targets: string[] };

export type DesktopCommand =
  | { type: 'desktop.warn' | 'desktop.closeTabs'; pairId: string; sessionRef: string; host: string }
  | { type: 'desktop.stop' }
  | { type: 'desktop.read' }
  | { type: 'desktop.claim'; requestId: string }
  | { type: 'desktop.disconnect'; pairId: string };

export type DesktopState =
  | { status: 'paired'; label: string; pairId: string; plan: WarningPlan | null }
  | { status: 'available'; requests: { requestId: string; label: string }[] }
  | { status: 'waiting' | 'error' };

export type WorkerResponse<T> = { ok: true; data: T } | { ok: false; message: string };

type ReminderCommand = { type: 'reminder.pause'; key: string; resume: boolean };

export async function send<T>(command: ReminderCommand | TimerCommand | AccountCommand | StudyCommand | ScheduleCommand | TutorCommand | DesktopCommand): Promise<T> {
  const response = await chrome.runtime.sendMessage(command) as WorkerResponse<T> | undefined;
  if (!response?.ok) throw new Error(response?.message ?? 'The companion is unavailable. Reopen the popup to retry.');
  return response.data;
}
