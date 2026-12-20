import { useEffect, useState } from 'react';
import { send } from './protocol.ts';
import type { DesktopCommand, DesktopState, WarningPlan } from './protocol.ts';

export function DesktopPairPanel() {
  const [state, setState] = useState<DesktopState | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const [reminding, setReminding] = useState(false);

  useEffect(() => {
    let isStale = false;

    // Initial read
    chrome.storage.session.get('sessionSiteWarning').then((data) => {
      if (isStale) return;
      setReminding(Boolean(data.sessionSiteWarning));
    });

    // Listener for changes
    const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === 'session' && changes.sessionSiteWarning) {
        isStale = true;
        setReminding(Boolean(changes.sessionSiteWarning.newValue));
      }
    };

    chrome.storage.onChanged.addListener(listener);

    return () => {
      isStale = true;
      chrome.storage.onChanged.removeListener(listener);
    };
  }, []);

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
      {reminding && <button className="button button-secondary"
        onClick={() => void run({ type: 'desktop.stop' })}>Stop reminders</button>}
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
