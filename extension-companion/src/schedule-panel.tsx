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
    const startsAt = parseLocalTime(String(fields.get('synced-start')));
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
        {schedule.status === 'pending' && (
          <EditSchedule key={schedule.id} schedule={schedule} busy={busy} command={command} />
        )}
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

function localTime(timestamp: number) {
  const date = new Date(timestamp);
  return new Date(timestamp - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

// A time skipped by the spring clock change must not silently move an hour.
function parseLocalTime(value: string) {
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) && localTime(timestamp) === value ? timestamp : NaN;
}

function EditSchedule({ schedule, busy, command }: {
  schedule: ScheduledStudy;
  busy: boolean;
  command: (message: ScheduleCommand) => Promise<void>;
}) {
  const [isEditing, setIsEditing] = useState(false);
  // Keep the precise instant for shortcuts across the repeated autumn hour.
  const [startsAt, setStartsAt] = useState(schedule.startsAt);
  const [draftMinutes, setDraftMinutes] = useState(String(schedule.minutes));
  const [error, setError] = useState<string | null>(null);

  const minutes = Number(draftMinutes);
  const valid = Number.isFinite(startsAt);
  const validDuration = Number.isInteger(minutes) && minutes >= 1 && minutes <= 300;

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || !validDuration) return;
    const now = Date.now();
    if (!valid || startsAt <= now + 30_000 || startsAt - now > 30 * 24 * 60 * 60_000) {
      setError('Choose a valid local time between one minute and 30 days from now.');
      return;
    }
    setError(null);
    void command({ type: 'schedule.edit', id: schedule.id, startsAt, minutes });
  }

  if (!isEditing) {
    return <button type="button" className="button button-secondary" disabled={busy}
      onClick={() => setIsEditing(true)}>Edit time</button>;
  }

  return (
    <form className="schedule-form schedule-editor" onSubmit={handleSubmit}>
      <label className="form-field">
        <span>Start time</span>
        <input type="datetime-local" required disabled={busy} value={valid ? localTime(startsAt) : ''}
          onChange={e => setStartsAt(parseLocalTime(e.target.value))} />
      </label>
      <div className="panel-actions">
        {[15, 30].map(delta => <button key={delta} type="button" className="button button-secondary"
          disabled={busy || !valid} onClick={() => setStartsAt(startsAt + delta * 60_000)}>
          +{delta} min
        </button>)}
      </div>
      <label className="form-field">
        <span>Duration in minutes</span>
        <input type="number" min={1} max={300} required value={draftMinutes} disabled={busy}
          onChange={e => setDraftMinutes(e.target.value)} />
      </label>
      {valid && validDuration && <p className="muted" role="status">
        Ends {new Date(startsAt + minutes * 60_000).toLocaleString(undefined, {
          weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
        })}
      </p>}
      {error && <p className="notice" role="alert">{error}</p>}
      <div className="panel-actions">
        <button type="submit" className="button button-primary" disabled={busy}>Save changes</button>
        <button type="button" className="button button-text" disabled={busy} onClick={() => {
          setStartsAt(schedule.startsAt);
          setDraftMinutes(String(schedule.minutes));
          setError(null);
          setIsEditing(false);
        }}>Discard edits</button>
      </div>
    </form>
  );
}
