import { useEffect, useState } from 'react';
import { pauseUntil } from './focus-warnings.ts';
import { send } from './protocol.ts';
import type { DesktopCommand, DesktopState, WarningPlan } from './protocol.ts';

export function DesktopPairPanel() {
  const [state, setState] = useState<DesktopState | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const reminding = useReminder();
  async function togglePause(resume: boolean) {
    if (!reminding) return;
    try {
      await send<boolean>({ type: 'reminder.pause', key: reminding.key, resume });
    } catch {
      setState({ status: 'error' });
    }
  }

  async function run(command: DesktopCommand) {
    setIsBusy(true);
    try {
      const result = await send<DesktopState>(command);
      setState(result);
    } catch {
      setState({ status: 'error' });
    } finally {
      setIsBusy(false);
    }
  }

  const renderContent = () => {
    if (!state) return null;
    switch (state.status) {
      case 'paired':
        return (
          <>
            <span className="muted">Connected to {state.label}</span>
            {!reminding && <WarningControls pairId={state.pairId} plan={state.plan} run={run} />}
            <button className="button button-text" onClick={() => void run({ type: 'desktop.disconnect', pairId: state.pairId })}>
              Disconnect
            </button>
          </>
        );
      case 'available':
        return (
          <div className="synced-content">
            {!state.requests.length && <p className="muted">Choose Connect browser in the IntelliPlan desktop tray menu, then check again.</p>}
            {state.requests.map((req) => (
              <button
                key={req.requestId}
                className="button button-text"
                onClick={() => void run({ type: 'desktop.claim', requestId: req.requestId })}
              >
                Pair with {req.label}
              </button>
            ))}
          </div>
        );
      case 'waiting':
        return (
          <div className="muted">
            <p>Compare the code in the new tab with the desktop code before confirming.</p>
          </div>
        );
      case 'error':
        return <div className="muted">Connection error. Please retry.</div>;
    }
  };

  return (
    <section className="panel" aria-labelledby="desktop-title" aria-busy={isBusy}>
      <div className="panel-heading">
        <h2 id="desktop-title">Desktop connection</h2>
        <button type="button" className="button button-text" disabled={isBusy}
          onClick={() => void run({ type: 'desktop.read' })}>
          {state ? 'Check connection' : 'Pair desktop'}
        </button>
      </div>
      {reminding && <ReminderStatus host={reminding.host} until={reminding.until}
        onToggle={togglePause} onStop={() => void run({ type: 'desktop.stop' })} />}
      <div role="status" className="synced-content">{isBusy ? 'Checking…' : renderContent()}</div>
    </section>
  );
}

function WarningControls({ pairId, plan, run }: {
  pairId: string; plan: WarningPlan | null;
  run: (command: DesktopCommand) => Promise<void>;
}) {
  const [selectedHost, setSelectedHost] = useState(plan?.targets[0] ?? '');
  const [error, setError] = useState<string | null>(null);

  const handleEnable = async (host: string) => {
    if (!plan || !plan.targets.includes(host)) return;
    setError(null);
    try {
      const permission = await chrome.permissions.request({
        origins: [`https://*.${host}/*`],
      });

      if (permission) {
        await run({
          type: "desktop.warn",
          pairId,
          sessionRef: plan.sessionRef, host,
        });
      } else {
        throw new Error("Permission denied");
      }
    } catch (err) {
      setError("Site access wasn’t granted. Reminders are off.");
    }
  };

  if (!plan) {
    return (
      <div className="muted synced-content">
        Site reminders need a running session and Focus Shield sites.
      </div>
    );
  }

  return (
    <div className="site-reminder">
      <label className="form-field">
        Remind me on
        <select
          aria-label="Remind me on"
          value={selectedHost}
          onChange={(e) => setSelectedHost(e.target.value)}
        >
          {plan.targets.map((host) => (
            <option key={host} value={host}>
              {host}
            </option>
          ))}
        </select>
      </label>
      <button
        className="button button-primary"
        onClick={() => handleEnable(selectedHost)}
      >
        Enable reminders
      </button>
      {error && <div role="alert">{error}</div>}
      <p className="muted">
        During this session, check the active tab every 30 seconds for this site and its subdomains.
        URLs stay in this browser. Tabs stay open.
      </p>
    </div>
  );
}

type Reminder = { key: string; host: string; until: number } | null;

function useReminder() {
  const [reminder, setReminder] = useState<Reminder>(null);

  useEffect(() => {
    let generation = 0;

    const fetchReminder = async () => {
      const currentGen = ++generation;
      try {
        const data = await chrome.storage.session.get(['sessionSiteWarning', 'sitePause']);
        if (currentGen !== generation) return;
        const warning = data.sessionSiteWarning as { key?: string; host?: string } | undefined;
        if (!warning?.key || !warning.host) return setReminder(null);
        const { key, host } = warning;
        setReminder({ key, host, until: pauseUntil(data.sitePause, key, Date.now()) });
      } catch {
        if (currentGen === generation) setReminder(null);
      }
    };
    const handleChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'session' && (changes.sessionSiteWarning || changes.sitePause)) void fetchReminder();
    };
    void fetchReminder();
    chrome.storage.onChanged.addListener(handleChanged);

    return () => {
      chrome.storage.onChanged.removeListener(handleChanged);
      generation++; // Invalidate any pending async reads
    };
  }, []);

  return reminder;
}

function ReminderStatus({ host, until, onStop, onToggle }: { host: string; until: number; onStop: () => void; onToggle: (resume: boolean) => void }) {
  const [, refresh] = useState(0);
  const isPaused = until > Date.now();
  useEffect(() => {
    if (until <= Date.now()) return;
    const timeout = window.setTimeout(() => refresh(tick => tick + 1), until - Date.now() + 1);
    return () => window.clearTimeout(timeout);
  }, [until]);

  const time = new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return (
    <div className="synced-content">
      <p className="muted" role="status">
        {isPaused
          ? `Paused until ${time} · ${host}`
          : `Reminders for ${host}`}
      </p>
      <div className="panel-actions">
        <button
          type="button" className="button button-secondary"
          onClick={() => onToggle(isPaused)}
        >
          {isPaused ? 'Resume reminders' : 'Pause 10 min'}
        </button>
        <button
          type="button" className="button button-text"
          onClick={onStop}
        >
          Stop reminders
        </button>
      </div>
    </div>
  );
}
