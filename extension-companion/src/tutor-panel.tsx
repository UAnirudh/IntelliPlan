import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { send, TUTOR_URL } from './protocol.ts';
import type { TutorReply } from './protocol.ts';
import { TUTOR_MAX_QUESTION } from './tutor.ts';

const errors = {
  unauthenticated: 'Reconnect your IntelliPlan account before asking the tutor.',
  restricted: 'The tutor is unavailable for this account.',
  unsupported: 'The tutor is available on the IntelliPlan website.',
  limited: 'The tutor has reached its request limit. Try again later.',
  'conversation-missing': 'This conversation is unavailable. Start a new conversation.',
  unavailable: 'The tutor could not answer right now. Try again in a moment.',
};

export function TutorPanel({ linked, onClose }: { linked: boolean; onClose: () => void }) {
  return (
    <section className="panel" aria-labelledby="tutor-heading">
      <div className="panel-heading">
        <h2 id="tutor-heading">AI Tutor</h2>
        <button type="button" className="button button-text" onClick={onClose}>Close tutor</button>
      </div>
      {linked ? <TutorForm /> : <p className="empty">Connect your IntelliPlan account from the Study view to ask a question.</p>}
      <a href={TUTOR_URL} target="_blank" rel="noopener noreferrer" className="button button-text tutor-link">
        Open Tutor on web ↗
      </a>
    </section>
  );
}

function TutorForm() {
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState<{ question: string; reply: string }[]>([]);
  const [conversationId, setConversationId] = useState<number>();
  const [status, setStatus] = useState<Exclude<TutorReply['status'], 'answered'>>();
  const [busy, setBusy] = useState(false);
  const output = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = question.trim();
    if (busy || !text) return;
    setStatus(undefined);
    setBusy(true);
    try {
      const result = await send<TutorReply>({ type: 'tutor.ask', question: text, conversationId });
      if (result.status === 'answered') {
        setTurns((history) => [...history.slice(-7), { question: text, reply: result.reply }]);
        setConversationId(result.conversationId ?? conversationId);
        setQuestion('');
        requestAnimationFrame(() => {
          const element = output.current;
          if (element) element.scrollTop = element.scrollHeight;
        });
      } else {
        setStatus(result.status);
      }
    } catch {
      setStatus('unavailable');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="tutor-form" onSubmit={(event) => void ask(event)} aria-busy={busy}>
      {turns.length > 0 && <div className="tutor-turns" role="log" aria-label="Tutor conversation" ref={output} tabIndex={0}>
        {turns.map((turn, index) => <div key={index} className="tutor-turn">
          <p className="tutor-question">{turn.question}</p>
          <p className="tutor-answer">{turn.reply}</p>
        </div>)}
      </div>}
      <label className="form-field">
        <span>Ask a study question</span>
        <textarea ref={input} value={question} rows={3} maxLength={TUTOR_MAX_QUESTION} required disabled={busy}
          onChange={(event) => setQuestion(event.target.value)} />
      </label>
      {status && <p className="notice" role="alert">{errors[status]}</p>}
      <div className="panel-actions">
        <button type="submit" className="button button-primary" disabled={busy || !question.trim()}>
          {busy ? 'Asking…' : 'Send to Tutor'}
        </button>
        {(turns.length > 0 || status === 'conversation-missing') && <button className="button button-text" type="button"
          disabled={busy} onClick={() => {
            setTurns([]);
            setConversationId(undefined);
            setStatus(undefined);
            input.current?.focus();
          }}>New conversation</button>}
      </div>
    </form>
  );
}
