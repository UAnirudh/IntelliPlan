import { sessionAssignment } from './account.ts';
import { formatClock } from './clock.ts';
import { SchedulePanel } from './schedule-panel.tsx';
import { ACTIVE_STUDY_URL } from './protocol.ts';
import type { Assignment, ScheduleCommand, ScheduledStudy, StudyCommand, StudyState } from './protocol.ts';

export function SyncedStudyPanel({ state, busy, command, title, assignment, assignments, minutes,
  schedule, scheduleBusy, scheduleError, scheduleCommand }: {
  state: StudyState | null;
  busy: boolean;
  command: (command: StudyCommand) => Promise<void>;
  title: string;
  assignment?: Assignment;
  assignments: Assignment[];
  minutes: number;
  schedule: ScheduledStudy | null;
  scheduleBusy: boolean;
  scheduleError: string;
  scheduleCommand: (message: ScheduleCommand) => Promise<void>;
}) {
  const session = state?.status === 'ready' ? state.session : null;
  const resource = sessionAssignment(session, assignments);
  const message = state?.status === 'restricted' ? 'Active Study is unavailable for this account.'
    : state?.status === 'unsupported' ? 'This IntelliPlan server has not enabled companion sync.'
    : state?.status === 'unauthenticated' ? 'Sign out and sign in again to reconnect Active Study.'
    : state?.status === 'unavailable' ? 'Could not sync with Active Study. Refresh when you’re online.' : '';

  return (
    <section className="panel" aria-labelledby="synced-study-heading" aria-busy={busy}>
      <div className="panel-heading">
        <h2 id="synced-study-heading">Synced Active Study</h2>
        <button className="button button-text" type="button" disabled={busy}
          onClick={() => void command({ type: 'study.read' })}>Refresh</button>
      </div>
      <div className="synced-content">
        {!state && <p className="muted" role="status">Checking for an open session…</p>}
        {message && <>
          <p className="notice" role="alert">{message}</p>
          <a className="button button-secondary" href={ACTIVE_STUDY_URL} target="_blank" rel="noopener noreferrer">Open Active Study</a>
        </>}
        {state?.status === 'ready' && state.notice && <p className="muted" role="status">{state.notice}</p>}
        {state?.status === 'ready' && !session && <>
          {title.trim() && <p className="session-title">{title.trim()}</p>}
          <p className="muted">Saves to IntelliPlan while your browser is open.</p>
          <button className="button button-secondary" type="button" disabled={busy}
            onClick={() => void command({ type: 'study.start', title, minutes, assignment })}>
            Start {minutes} min synced session
          </button>
        </>}
        {session && <>
          <p className="session-title">{session.title}</p>
          {resource && <a className="button button-secondary" href={resource.url} target="_blank"
            rel="noopener noreferrer">Return to Canvas assignment ↗</a>}
          <div className="synced-progress">
            <span className="timer-state" role="status">{session.state === 'running' ? 'Running' : 'Paused'}</span>
            <span className="muted">{formatClock(session.activeSeconds * 1000)} recorded · {session.plannedMinutes} min planned</span>
          </div>
          <div className="panel-actions">
            <button className="button button-secondary" type="button" disabled={busy}
              onClick={() => void command({ type: session.state === 'running' ? 'study.pause' : 'study.resume', id: session.id })}>
              {session.state === 'running' ? 'Pause' : 'Resume'}
            </button>
            <button className="button button-secondary" type="button" disabled={busy}
              onClick={() => void command({ type: 'study.finish', id: session.id, completed: true })}>Mark done</button>
            <button className="button button-text" type="button" disabled={busy}
              onClick={() => void command({ type: 'study.finish', id: session.id, completed: false })}>End session</button>
          </div>
        </>}
        {(state?.status === 'ready' || schedule) && <SchedulePanel
          schedule={schedule} busy={scheduleBusy || busy} error={scheduleError} command={scheduleCommand}
          title={title} minutes={minutes} assignment={assignment}
        />}
      </div>
    </section>
  );
}
