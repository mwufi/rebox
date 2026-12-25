/** Ways into a graph: its providers, or a token. */
import { KeyRound } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, createClient, type ServerCard } from '../api';
import type { ServerEntry } from '../lib/servers';
import { useSession } from '../lib/session';
import { clearArrival, lastArrival, sentence, startSignIn } from '../lib/signin';
import { Button, Dialog, Input, toast } from '../ui';

export async function probe(url: string, token?: string): Promise<ServerCard> {
  try {
    return await createClient({ base: url, token }).server();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) throw new Error('That token was not accepted.');
    throw new Error('No graph answered at that address.');
  }
}

function TokenForm({ server, label, onDone }: { server: ServerEntry; label: string; onDone: (token: string) => void }) {
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const t = token.trim();
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      await probe(server.url, t);
      onDone(t);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <form className="server-form" onSubmit={submit}>
      <Input type="password" autoComplete="off" placeholder="Your token" aria-label={label} value={token} onChange={(e) => setToken(e.target.value)} />
      <Button type="submit" variant="primary" disabled={busy || !token.trim()}>
        Sign in
      </Button>
      {error && (
        <p className="server-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

export function ProviderMark({ id }: { id: string }) {
  if (id === 'google')
    return (
      <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true">
        <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z" />
        <path fill="#4285F4" d="M47 24.6c0-1.6-.2-3.1-.4-4.6H24v9h12.9a11 11 0 0 1-4.8 7.3l7.7 6C44.4 38 47 31.9 47 24.6z" />
        <path fill="#FBBC05" d="M10.5 28.7a14.5 14.5 0 0 1 0-9.3l-7.9-6.2a24 24 0 0 0 0 21.6z" />
        <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.2 1.4-4.9 2.3-8.2 2.3-6.3 0-11.6-4.2-13.5-9.9l-7.9 6.2C6.5 42.6 14.6 48 24 48z" />
      </svg>
    );
  if (id === 'x')
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
      </svg>
    );
  return <KeyRound size={16} aria-hidden="true" />;
}

export function SignIn({ invite, returnTo, problem }: { invite?: string; returnTo?: string; problem?: string | null }) {
  const { card, server, signIn } = useSession();
  const providers = card?.sign_in ?? [];
  const [error, setError] = useState(problem ?? null);
  const [leaving, setLeaving] = useState(false);
  const [byToken, setByToken] = useState(false);
  const name = card?.name ?? 'this graph';

  const go = async (provider: string) => {
    setLeaving(true);
    setError(null);
    try {
      await startSignIn(server, provider, { invite, returnTo });
    } catch (err) {
      setError(sentence(err));
      setLeaving(false);
    }
  };

  return (
    <div className="sign-in">
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {providers.map((p) => (
        <Button key={p.id} size="lg" icon={<ProviderMark id={p.id} />} disabled={leaving} onClick={() => void go(p.id)}>
          Continue with {p.name}
        </Button>
      ))}
      {!invite && (providers.length === 0 || byToken) && <TokenForm server={server} label={`Token for ${name}`} onDone={signIn} />}
      {!invite && providers.length > 0 && !byToken && (
        <Button variant="ghost" size="sm" onClick={() => setByToken(true)}>
          Use a token
        </Button>
      )}
      {providers.length === 0 && !invite && <p className="muted small">{card?.setup ? 'This graph has no owner yet. Open the setup link from its installation.' : 'No token? Ask an owner for a sign-in link.'}</p>}
    </div>
  );
}

export function SignInDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { card } = useSession();
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={`Sign in to ${card?.name ?? 'this graph'}`} width={380}>
      <SignIn />
    </Dialog>
  );
}

/** What came of a trip to a provider, over whatever page it returned to. */
export function SignInReturn() {
  const { card } = useSession();
  const [arrival, setArrival] = useState(lastArrival);
  const provider = card?.sign_in?.find((p) => p.id === arrival?.connected)?.name;
  useEffect(() => {
    if (!arrival || !card) return;
    clearArrival();
    if (!arrival.connected && !arrival.connect) return;
    if (arrival.connected) toast(`${provider ?? 'Sign-in'} connected`);
    else toast(arrival.error!, { tone: 'error' });
    setArrival(null);
  }, [arrival, card, provider]);
  if (!arrival?.error || arrival.connect || !card) return null;
  return (
    <Dialog open onOpenChange={() => setArrival(null)} title={`Sign in to ${card.name}`} width={380}>
      <SignIn invite={arrival.invite} problem={arrival.error} />
    </Dialog>
  );
}
