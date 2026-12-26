/** /connect: a program such as Claude asks to read this graph for the person, who says how much of it (CONTRACTS §23). */
import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { AssistantRequest } from '../api';
import { SignIn } from '../components/SignIn';
import { FullPage } from '../frame/FullPage';
import { useApi, useTitle } from '../lib/hooks';
import { useSession } from '../lib/session';
import { sentence } from '../lib/signin';
import { Button } from '../ui';
import { AssistantFields, FIRST_CHOICE, tidy } from './settings/Assistants';

export function ConnectPage() {
  const { card, loading } = useSession();
  const client = useApi();
  const [params] = useSearchParams();
  const [asked] = useState(() => Object.fromEntries(params));
  const [from, setFrom] = useState<AssistantRequest | null>(null);
  const [choice, setChoice] = useState(FIRST_CHOICE);
  const [refused, setRefused] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const graph = card?.name ?? 'this graph';
  const you = card?.you.role === 'user' ? card.you : null;
  useTitle(card ? `Connect to ${graph}` : 'Connect');

  const known = Boolean(you);
  useEffect(() => {
    if (!known) return;
    const ctl = new AbortController();
    client
      .assistantRequest(asked, { signal: ctl.signal })
      .then((r) => {
        setFrom(r);
        setChoice((c) => ({ ...c, name: r.name }));
      })
      .catch((err: unknown) => !ctl.signal.aborted && setRefused(sentence(err)));
    return () => ctl.abort();
  }, [client, asked, known]);

  if (loading) return <FullPage>{null}</FullPage>;
  if (!you)
    return (
      <FullPage>
        <h1>Sign in to connect an assistant</h1>
        <p>It asks to read {graph} for you. You choose what it can see next.</p>
        <SignIn />
      </FullPage>
    );
  if (refused)
    return (
      <FullPage>
        <h1>This cannot be connected</h1>
        <p>{refused}</p>
      </FullPage>
    );
  if (!from) return <FullPage>{null}</FullPage>;

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      window.location.assign((await client.approveAssistant(asked, tidy(choice))).go);
    } catch (err) {
      setError(sentence(err));
      setBusy(false);
    }
  };
  return (
    <FullPage>
      <h1>
        {from.local ? 'Let a program on this computer' : `Let ${from.from}`} read {graph}?
      </h1>
      <p>
        {from.local
          ? `It says it is ${from.name}. Any program here can say that, so continue only if you just started it yourself.`
          : 'Continue only if you just came from there.'}{' '}
        It reads as you, {you.name ?? you.id}, until you end it in Settings.
      </p>
      <form onSubmit={connect}>
        <AssistantFields value={choice} onChange={setChoice} />
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <Button type="button" onClick={() => window.location.assign(from.decline)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={busy || !choice.name.trim()}>
            Connect
          </Button>
        </div>
      </form>
    </FullPage>
  );
}
