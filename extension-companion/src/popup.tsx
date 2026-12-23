import { createStudyReturn } from './return-study.ts';
import { DesktopPairPanel } from './desktop-pair-panel.tsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { DURATIONS, elapsedMs, formatClock, MAX_TITLE_LENGTH } from './clock.ts';
import { AssignmentPanel } from './assignment-panel.tsx';
import { SyncedStudyPanel } from './synced-study-panel.tsx';
import { TutorPanel } from './tutor-panel.tsx';
import { watchStudy } from './study-watch.ts';
import { SCHEDULE_KEY } from './study-schedule.ts';
import {
  ACTIVE_STUDY_URL, DEFAULT_SETTINGS, send, TIMER_KEY,
} from './protocol.ts';
import type { AccountCommand, AccountState, Assignment, ScheduleCommand, ScheduledStudy, StudyCommand, StudyState, TimerCommand, TimerState } from './protocol.ts';
import { TOKEN_KEY } from './account.ts';
import './popup.css';

const returnToStudy = createStudyReturn(chrome.tabs);

function TimerPanel({ timer, busy, error, run, title, setTitle, titleRef, minutes, setMinutes }: {
  timer: TimerState | null;
  busy: boolean;
  error: string;
  run: (command: TimerCommand) => Promise<void>;
  title: string;
  setTitle: (title: string) => void;
  titleRef: React.RefObject<HTMLInputElement | null>;
  minutes: number;
  setMinutes: (minutes: number) => void;
}) {
  const [now, setNow] = useState(Date.now);
  const [startLater, setStartLater] = useState(false);
  const [startError, setStartError] = useState('');
  const session = timer?.session;
  const runningSince = session?.runningSince;
  const running = runningSince != null && !session?.endedAs;
  const scheduled = running && runningSince > now;
  const remaining = session ? session.durationMs - elapsedMs(session, now) : 0;

  useEffect(() => {
    if (!running) return;
    const interval = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(interval);
  }, [running]);

  useEffect(() => {
    if (running && remaining <= 0) void run({ type: 'timer.read' });
  }, [remaining, run, running]);

  function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const startsAt = startLater ? new Date(String(fields.get('start-time'))).getTime() : null;
    const now = Date.now();
    if (startsAt !== null && (!Number.isFinite(startsAt) || startsAt <= now ||
        startsAt - now > 30 * 24 * 60 * 60_000)) {
      setStartError('Choose a future start time within 30 days.');
      return;
    }
    setStartError('');
    setNow(now);
    void run({
      type: 'timer.start',
      title,
      minutes: Number(fields.get('minutes')),
      remind: fields.has('remind'),
      startsAt,
    });
  }

  const settings = timer?.settings ?? DEFAULT_SETTINGS;
  const stateLabel = !session ? 'Ready' : session.endedAs === 'elapsed' ? 'Time’s up'
    : session.endedAs === 'finished' ? 'Finished' : scheduled ? 'Scheduled'
    : running ? 'Running' : 'Paused';

  return (
    <section className="panel timer-panel" aria-labelledby="timer-heading">
      <div className="panel-heading">
        <h2 id="timer-heading">Focus timer</h2>
        {timer && <span className="timer-state" data-active={running && !scheduled} role="status">{stateLabel}</span>}
      </div>
      <p className="muted section-description">Local to this browser</p>
      {error && <p className="notice" role="alert">{error}</p>}
      {!timer && <div className="empty">
        {error
          ? <button className="button button-secondary" type="button" onClick={() => void run({ type: 'timer.read' })}>Retry</button>
          : <p role="status">Loading timer…</p>}
      </div>}
      {timer && !session && <form className="timer-form" onSubmit={start} aria-busy={busy}>
        <div className="clock-face">
          <span className="clock" aria-label={minutes + ' minutes'}>{formatClock(minutes * 60_000)}</span>
          <label className="form-field time-length">
            <span>Duration</span>
            <select name="minutes" value={minutes} onChange={(event) => setMinutes(Number(event.target.value))} disabled={busy}>
              {DURATIONS.map((duration) => <option value={duration} key={duration}>{duration} min</option>)}
            </select>
          </label>
        </div>
        <div className="timer-fields">
          <label className="form-field">
            <span>Study topic <span className="muted">(optional)</span></span>
            <input ref={titleRef} value={title} onChange={(event) => setTitle(event.target.value)}
              maxLength={MAX_TITLE_LENGTH} name="topic" placeholder="Read chapter 4" disabled={busy} />
          </label>
        </div>
        <button type="submit" disabled={busy} className="button button-primary">
          {busy ? 'Saving…' : startLater ? 'Schedule timer' : 'Start focus timer'}
        </button>
        <details className="disclosure timer-options" open={startLater ? true : undefined}>
          <summary>Timer options</summary>
          <div className="timer-options-content">
        <label className="check-field">
          <input type="checkbox" name="remind" defaultChecked={settings.remind} disabled={busy} />
          Notify me when time is up
        </label>
        <label className="check-field">
          <input type="checkbox" checked={startLater} onChange={(event) => setStartLater(event.target.checked)} disabled={busy} />
          Start automatically later
        </label>
        {startLater && <>
          <label className="form-field">
            <span>Start time</span>
            <input type="datetime-local" name="start-time" aria-invalid={!!startError} required disabled={busy} />
          </label>
          <p className="muted">Uses your local time. Alerts wait while the browser is closed or asleep.</p>
        </>}
          {startError && <p className="notice" role="alert">{startError}</p>}
          </div>
        </details>
      </form>}
      {session && <div className="timer-details">
        <p className="session-title">{session.title}</p>
        <div className="clock-face">
          <span className="clock" role="timer" aria-label={session.endedAs ? 'Elapsed time' : 'Time remaining'} aria-live="off">
            {formatClock(session.endedAs ? session.elapsedMs : remaining)}
          </span>
          <span className="muted">{session.endedAs ? 'Elapsed' : 'Remaining'}</span>
        </div>
        {scheduled && <p className="muted">Starts {new Date(runningSince).toLocaleString(undefined, {
          month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
        })}</p>}
        <div className="timer-actions">
          {session.endedAs ? <button className="button button-primary" type="button" disabled={busy}
            onClick={() => { setStartLater(false); void run({ type: 'timer.clear', id: session.id }); }}>New timer</button>
            : <>
              {!scheduled && <button className="button button-primary" type="button" disabled={busy}
                onClick={() => void run({ type: running ? 'timer.pause' : 'timer.resume', id: session.id })}>
                {running ? 'Pause' : 'Resume'}
              </button>}
              <button className="button button-secondary" type="button" disabled={busy}
                onClick={() => {
                  if (scheduled) setStartLater(false);
                  void run({ type: scheduled ? 'timer.cancel' : 'timer.finish', id: session.id });
                }}>
                {scheduled ? 'Cancel scheduled timer' : 'Finish'}
              </button>
            </>}
        </div>
      </div>}
    </section>
  );
}

function Popup() {
  const [timer, setTimer] = useState<TimerState | null>(null);
  const [account, setAccount] = useState<AccountState | null>(null);
  const [timerBusy, setTimerBusy] = useState(false);
  const [accountBusy, setAccountBusy] = useState(false);
  const [timerError, setTimerError] = useState('');
  const [title, setTitle] = useState('');
  const [minutes, setMinutes] = useState<number>();
  const [windowId, setWindowId] = useState<number>();
  const [panelError, setPanelError] = useState('');

  const [tutorOpen, setTutorOpen] = useState(false);
  const [studyMode, setStudyMode] = useState<'local' | 'synced'>('local');
  const isSidePanel = location.pathname === '/sidepanel.html';
  const [selected, setSelected] = useState<Assignment>();
  const [study, setStudy] = useState<StudyState | null>(null);
  const [studyBusy, setStudyBusy] = useState(false);
  const [schedule, setSchedule] = useState<ScheduledStudy | null>(null);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [scheduleError, setScheduleError] = useState('');
  const titleRef = useRef<HTMLInputElement>(null);

  const timerCommand = useCallback(async (command: TimerCommand) => {
    if (command.type !== 'timer.read') setTimerBusy(true);
    setTimerError('');
    try {
      setTimer(await send<TimerState>(command));
    } catch {
      setTimerError('The timer could not save that change. Try again.');
    } finally {
      if (command.type !== 'timer.read') setTimerBusy(false);
    }
  }, []);

  const studyVersion = useRef(0);
  const studyPending = useRef(false);
  const studyCommand = useCallback(async (command: StudyCommand) => {
    const version = ++studyVersion.current;
    studyPending.current = true;
    setStudyBusy(true);
    try {
      const result = await send<StudyState>(command);
      if (version === studyVersion.current) setStudy(result);
    } catch {
      if (version === studyVersion.current) setStudy({ status: 'unavailable' });
    } finally {
      if (version === studyVersion.current) {
        studyPending.current = false;
        setStudyBusy(false);
      }
    }
  }, []);

  const scheduleCommand = useCallback(async (command: ScheduleCommand) => {
    setScheduleBusy(true);
    setScheduleError('');
    try {
      const plan = await send<ScheduledStudy | null>(command);
      setSchedule(plan);
      if (plan?.status === 'fired') void studyCommand({ type: 'study.read' });
    } catch {
      setScheduleError(command.type === 'schedule.edit'
        ? 'Could not update this session. Reopen Study to check its current time.'
        : 'Could not save the schedule. Check your internet connection and try again.');
    } finally {
      setScheduleBusy(false);
    }
  }, [studyCommand]);

  const linked = account?.status === 'connected' ||
    (account?.status === 'unavailable' && account.linked);

  useEffect(() => {
    if (linked) {
      void scheduleCommand({ type: 'schedule.read' });
    } else {
      setStudy(null);
      setSchedule(null);
    }
  }, [linked, scheduleCommand]);

  useEffect(() => {
    if (!linked || accountBusy || tutorOpen || studyMode !== 'synced') return;
    let cancelled = false;
    const cleanup = watchStudy(async () => {
      if (studyPending.current) return;
      const version = studyVersion.current;
      const result = await send<StudyState>({ type: 'study.read' })
        .catch(() => ({ status: 'unavailable' } as const));
      if (cancelled || version !== studyVersion.current) return;
      setStudy(result);
    });
    return () => {
      cancelled = true;
      cleanup();
    };
  }, [linked, accountBusy, tutorOpen, studyMode]);

  async function accountCommand(command: AccountCommand) {
    setAccountBusy(true);
    try {
      setAccount(await send<AccountState>(command));
    } catch {
      setAccount({ status: 'unavailable', linked: account?.status === 'connected' ||
        (account?.status === 'unavailable' && account.linked) });
    } finally {
      setAccountBusy(false);
    }
  }

  useEffect(() => {
    if (isSidePanel || !chrome.sidePanel) return;
    void chrome.windows.getCurrent().then((window) => setWindowId(window.id), () => undefined);
  }, [isSidePanel]);

  useEffect(() => {
    void send<TimerState>({ type: 'timer.read' }).then(setTimer, () => {
      setTimerError('The timer could not load. Try again.');
    });
    void send<AccountState>({ type: 'account.read' }).then(setAccount, () => {
      setAccount({ status: 'unavailable', linked: false });
    });
  }, []);

  useEffect(() => {
    const receiveTimer = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area !== 'local') return;
      if (TOKEN_KEY in changes) {
        studyVersion.current++;
        studyPending.current = false;
        setStudyBusy(false);
        setStudy(null);
        setAccount(null);
        void send<AccountState>({ type: 'account.read' }).then(setAccount, () => {
          setAccount({ status: 'unavailable', linked: false });
        });
      }
      if (SCHEDULE_KEY in changes && linked) void scheduleCommand({ type: 'schedule.read' });
      if (!(TIMER_KEY in changes)) return;
      void send<TimerState>({ type: 'timer.read' }).then(setTimer, () => {
        setTimerError('The timer could not refresh. Try again.');
      });
    };
    chrome.storage.onChanged.addListener(receiveTimer);
    return () => chrome.storage.onChanged.removeListener(receiveTimer);
  }, [linked, scheduleCommand]);

  function useAssignment(assignment: Assignment) {
    setSelected(assignment);
    setTitle(assignment.title.slice(0, MAX_TITLE_LENGTH));
    if (!linked || studyMode === 'local') titleRef.current?.focus();
  }

  return (
    <main className="popup" data-side-panel={isSidePanel}>
      <header className="popup-header">
        <div className="brand-lockup">
          <img className="brand-icon" src="icons/icon-32.png" alt="" width="24" height="24" />
          <div className="brand-copy">
            <span className="brand-name">IntelliPlan</span>
            <h1>Study Companion</h1>
          </div>
        </div>
        {!isSidePanel && windowId !== undefined && <button type="button" className="button button-secondary web-link"
          onClick={() => void chrome.sidePanel.open({ windowId }).catch(() => setPanelError('Open the companion from your browser’s side panel menu.'))}>
          Side panel
        </button>}
      </header>
      <nav className="quick-links" aria-label="IntelliPlan tools">
        <button type="button" className="button button-text" aria-pressed={!tutorOpen}
          onClick={() => setTutorOpen(false)}>Study</button>
        <button type="button" className="button button-text" aria-pressed={tutorOpen}
          onClick={() => setTutorOpen(true)}>AI Tutor</button>
        <a className="button button-text web-shortcut" href={ACTIVE_STUDY_URL}
          onClick={event => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            setPanelError('');
            void returnToStudy().catch(() => setPanelError('Could not open Active Study. Try again.'));
          }} target="_blank" rel="noopener noreferrer">
          Active Study ↗
        </a>
      </nav>
      <div className="content-view" hidden={!tutorOpen}>
        <TutorPanel linked={linked} onClose={() => setTutorOpen(false)} />
      </div>
      {panelError && <p className="notice" role="alert">{panelError}</p>}
      <div className="content-view" hidden={tutorOpen}>
      {linked && <div className="study-modes" role="group" aria-label="Study mode">
        <button type="button" className="button button-text" aria-pressed={studyMode === 'local'}
          onClick={() => setStudyMode('local')}>Local timer</button>
        <button type="button" className="button button-text" aria-pressed={studyMode === 'synced'}
          onClick={() => setStudyMode('synced')}>Synced session</button>
      </div>}
      <div hidden={linked && studyMode === 'synced'}>
      <TimerPanel timer={timer} busy={timerBusy} error={timerError} run={timerCommand}
        title={title} setTitle={(value) => { setSelected(undefined); setTitle(value); }} titleRef={titleRef}
        minutes={minutes ?? timer?.settings.minutes ?? DEFAULT_SETTINGS.minutes} setMinutes={setMinutes} />
      </div>
      {linked && <div hidden={studyMode !== 'synced'}><SyncedStudyPanel
        state={study}
        assignments={account?.status === 'connected' && !accountBusy ? account.assignments : []}
        busy={studyBusy || accountBusy}
        command={studyCommand}
        title={title}
        assignment={selected}
        schedule={schedule}
        scheduleBusy={scheduleBusy}
        scheduleError={scheduleError}
        scheduleCommand={scheduleCommand}
        minutes={minutes ?? timer?.settings.minutes ?? DEFAULT_SETTINGS.minutes}
      /></div>}
      {linked && <DesktopPairPanel />}
      <AssignmentPanel state={account} busy={accountBusy} command={accountCommand} onSelect={useAssignment}
        timerBusy={studyMode === 'local' && (!timer || !!timer.session || timerBusy)} />
      </div>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Popup />);
