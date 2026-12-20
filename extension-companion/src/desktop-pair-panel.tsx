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
      {reminding && <ReminderStatus closing={reminding.closing} host={reminding.host} until={reminding.until}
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

  const handleEnable = async (host: string, closing = false) => {
    if (!plan || !plan.targets.includes(host)) return;
    setError(null);
    try {
      const permission = await chrome.permissions.request({
        origins: [`https://*.${host}/*`],
      });

      if (permission) {
        await run({
          type: closing ? 'desktop.closeTabs' : 'desktop.warn',
          pairId,
          sessionRef: plan.sessionRef, host,
        });
      } else {
        throw new Error("Permission denied");
      }
    } catch (err) {
      setError("Site access wasn’t granted. Site checks are off.");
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
        Focus site
        <select
          aria-label="Focus site"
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
        URLs stay in this browser. Reminders leave tabs open.
      </p>
      <ClosingConsent key={selectedHost} host={selectedHost} enable={() => void handleEnable(selectedHost, true)} />
    </div>
  );
}

type Reminder = { closing: boolean; key: string; host: string; until: number } | null;

function useReminder() {
  const [reminder, setReminder] = useState<Reminder>(null);

  useEffect(() => {
    let generation = 0;

    const fetchReminder = async () => {
      const currentGen = ++generation;
      try {
        const data = await chrome.storage.session.get(['sessionSiteWarning', 'sitePause']);
        if (currentGen !== generation) return;
        const warning = data.sessionSiteWarning as { closing?: boolean; key?: string; host?: string } | undefined;
        if (!warning?.key || !warning.host) return setReminder(null);
        const { key, host } = warning;
        setReminder({ closing: warning.closing === true, key, host, until: pauseUntil(data.sitePause, key, Date.now()) });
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

function ReminderStatus({ closing, host, until, onStop, onToggle }: { closing: boolean; host: string; until: number; onStop: () => void; onToggle: (resume: boolean) => void }) {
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
          : closing ? `Auto-close on · ${host} and www.${host}` : `Reminders for ${host}`}
      </p>
      <div className="panel-actions">
        <button
          type="button" className="button button-secondary"
          onClick={() => onToggle(isPaused)}
        >
          {isPaused ? (closing ? 'Resume closing' : 'Resume reminders') : 'Pause 10 min'}
        </button>
        <button
          type="button" className="button button-text"
          onClick={onStop}
        >
          {closing ? 'Stop closing' : 'Stop reminders'}
        </button>
      </div>
    </div>
  );
}

function ClosingConsent({ host, enable }: { host: string; enable: () => void }) {
  const [showDetails, setShowDetails] = useState(false);

  const handleEnable = (event: React.MouseEvent) => {
    if (!event.isTrusted) return;
    enable();
    setShowDetails(false);
  };

  const handleCancel = () => {
    setShowDetails(false);
  };

  return (
    <div className="closing-consent">
      {!showDetails ? (
        <button type="button"
          className="button button-text"
          onClick={() => setShowDetails(true)}
        >
          Set up automatic tab closing
        </button>
      ) : (
        <div>
          <div className="synced-content">
            <strong>Matching tabs will close automatically. Unsaved work may be lost.</strong>
            <p className="muted">
              Only {host} and www.{host} over HTTPS in this paired browser profile, for this study session.
              Every 30 seconds, check the focused tab. Pinned tabs, tabs playing audio and the last tab in a window stay open.
            </p>
          </div>
          <button type="button"
            className="button button-primary"
            onClick={handleEnable}
          >
            Enable automatic tab closing
          </button>
          <button type="button" className="button button-text" onClick={handleCancel}>
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}
