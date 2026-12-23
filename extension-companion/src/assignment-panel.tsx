import type { FormEvent } from 'react';
import { SIGN_IN_URL } from './protocol.ts';
import type { AccountCommand, AccountState, Assignment } from './protocol.ts';

interface Props {
  state: AccountState | null;
  busy: boolean;
  command: (command: AccountCommand) => void;
  onSelect: (assignment: Assignment) => void;
  timerBusy: boolean;
}

function dueLabel({ group, dueDate }: Assignment) {
  if (group === 'today') return 'Due today';
  if (group === 'overdue') return 'Overdue';
  if (!dueDate) return 'No due date';

  const day = new Date(dueDate + 'T12:00:00');
  return 'Due ' + day.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function AssignmentPanel({ state, busy, command, onSelect, timerBusy }: Props) {
  const linked = state?.status === 'connected' || (state?.status === 'unavailable' && state.linked);
  const error = state?.status === 'sign-in' ? 'Check your email and password.'
    : state?.status === 'pair-incomplete' ? 'Connection was interrupted. Sign in on the web, then try again.'
    : state?.status === 'pair-unavailable' ? 'This browser installation cannot connect through the web. Try email and password.'
    : state?.status === 'restricted' ? 'Open IntelliPlan to check your account requirements.'
    : state?.status === 'unavailable' ? 'Assignments are unavailable. Check your connection and try again.' : '';

  function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const email = String(fields.get('email')).trim();
    const password = String(fields.get('password'));
    const input = form.elements.namedItem('password');
    if (input instanceof HTMLInputElement) input.value = '';
    command({ type: 'account.connect', email, password });
  }

  return (
    <section className="panel" aria-labelledby="assignments-heading" aria-busy={busy}>
      <div className="panel-heading">
        <h2 id="assignments-heading">{linked ? 'Up next' : 'Assignments'}</h2>
        {linked && <div className="panel-actions">
          <button className="button button-text" type="button" disabled={busy}
            onClick={() => command({ type: 'account.read' })}>Refresh</button>
          <button className="button button-text" type="button" disabled={busy}
            onClick={() => command({ type: 'account.disconnect' })}>Sign out</button>
        </div>}
      </div>
      {(!state || busy) && <p className="empty" role="status">
        {busy && !linked ? 'Connecting your account…' : 'Loading assignments…'}
      </p>}
      {error && !busy && <p className="notice" role="alert">{error}</p>}
      {state && !linked && <div className="account-entry">
        <p className="muted">Connect IntelliPlan for assignments and synced sessions.</p>
        <div className="panel-actions">
          <button className="button button-secondary" type="button" disabled={busy}
            onClick={() => command({ type: 'account.pair' })}>Connect account</button>
          <a href={SIGN_IN_URL} target="_blank" rel="noopener noreferrer" className="button button-text">Sign in on web ↗</a>
        </div>
        <details className="disclosure" open={state.status === 'sign-in' ? true : undefined}>
          <summary>Use email and password</summary>
          <form className="account-form" onSubmit={signIn}>
            <label className="form-field">
              <span>Email</span>
              <input name="email" type="email" autoComplete="username" required maxLength={320} disabled={busy} />
            </label>
            <label className="form-field">
              <span>Password</span>
              <input name="password" type="password" autoComplete="current-password" required maxLength={1024} disabled={busy} />
            </label>
            <button type="submit" className="button button-secondary" disabled={busy}>Sign in</button>
          </form>
        </details>
      </div>}
      {state?.status === 'connected' && (state.assignments.length ? (
        <ul className="assignment-list">
          {state.assignments.slice(0, 6).map((assignment) => <li key={assignment.id} className="assignment-row">
            <p className="assignment-title">{assignment.title}</p>
            <p className="assignment-meta">
              {assignment.course && <>{assignment.course} · </>}
              {dueLabel(assignment)}
            </p>
            <div className="panel-actions">
              <button className="button button-secondary" disabled={timerBusy} type="button"
                onClick={() => onSelect(assignment)} aria-label={`Use ${assignment.title} in timer`}>
                Use in timer
              </button>
              {assignment.url && <a className="button button-text" href={assignment.url} target="_blank"
                rel="noopener noreferrer" aria-label={`Open ${assignment.title}`}>Open assignment <span aria-hidden="true">↗</span></a>}
            </div>
          </li>)}
        </ul>
      ) : <p className="empty">No assignments need your attention.</p>)}
    </section>
  );
}
