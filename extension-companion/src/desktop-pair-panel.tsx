import { useState } from 'react';
import { send } from './protocol.ts';
import type { DesktopCommand, DesktopState } from './protocol.ts';

export function DesktopPairPanel() {
  const [state, setState] = useState<DesktopState | null>(null);
  const [isBusy, setIsBusy] = useState(false);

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
            <button className="button button-secondary" onClick={() => void run({ type: 'desktop.disconnect', pairId: state.pairId })}>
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
      <div role="status" className="synced-content">{isBusy ? 'Checking…' : renderContent()}</div>
    </section>
  );
}
