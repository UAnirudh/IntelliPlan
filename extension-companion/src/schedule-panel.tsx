import { useState } from 'react';
import type { FormEvent } from 'react';
import type { Assignment, ScheduleCommand, ScheduledStudy } from './protocol.ts';

export function SchedulePanel({ schedule, busy, error, command, title, minutes, assignment }: {
  schedule: ScheduledStudy | null;
  busy: boolean;
  error: string;
  command: (message: ScheduleCommand) => Promise<void>;
  title: string;
  minutes: number;
  assignment?: Assignment;
}) {
  const [errorMessage, setErrorMessage] = useState('');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const startsAt = new Date(String(fields.get('synced-start'))).getTime();
    const now = Date.now();
    if (!Number.isFinite(startsAt) || startsAt <= now + 30_000 || startsAt - now > 30 * 24 * 60 * 60_000) {
      setErrorMessage('Choose a time between one minute and 30 days from now.');
      return;
    }
    setErrorMessage('');
    void command({
      type: 'schedule.create',
      title,
      minutes,
      startsAt,
      assignment,
      resourceUrl: assignment?.url,
      openResource: fields.has('open-resource'),
    });
  }

  if (schedule) {
    const pending = schedule.status === 'pending' || schedule.status === 'attempting';
    const when = new Date(schedule.startsAt).toLocaleString(undefined, {
      weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    });
    const label = schedule.status === 'fired' ? 'Session started'
      : schedule.status === 'blocked' ? 'Scheduled start needs attention'
      : schedule.status === 'attempting' ? 'Starting session…' : 'Scheduled session';
    return (
      <div className="schedule-summary">
        <p className="session-title" role="status">{label}</p>
        <p className="muted">{schedule.title} · {schedule.minutes} min · {when}</p>
        {schedule.message && <p role="status">{schedule.message}</p>}
        {error && <p className="notice" role="alert">{error}</p>}
        <div className="panel-actions">
          {schedule.resourceUrl && <a className="button button-text" href={schedule.resourceUrl} target="_blank"
            rel="noopener noreferrer">Open assignment ↗</a>}
          <button type="button" className="button button-text" disabled={busy}
            onClick={() => void command({ type: 'schedule.clear', id: schedule.id })}>
            {pending ? 'Cancel scheduled session' : 'Dismiss'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <details className="disclosure">
      <summary>Schedule a synced session</summary>
      <form className="schedule-form" onSubmit={submit}>
        <p className="muted">{title.trim() || 'Focus session'} · {minutes} min</p>
        <label className="form-field">
          <span>Sync start time</span>
          <input type="datetime-local" name="synced-start" required disabled={busy} />
        </label>
        {assignment?.url && <label className="check-field">
          <input type="checkbox" name="open-resource" disabled={busy} />
          Open the selected assignment in a background tab
        </label>}
        <p className="muted">Uses your local time. Keep this browser open and online when the session is due.</p>
        {(errorMessage || error) && <p className="notice" role="alert">{errorMessage || error}</p>}
        <button type="submit" className="button button-secondary" disabled={busy}>Schedule synced start</button>
      </form>
    </details>
  );
}
