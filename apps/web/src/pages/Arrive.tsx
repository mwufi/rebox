/** /setup makes the first owner; /join opens an invite or a sign-in link (CONTRACTS §18). */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, createClient, type GraphRole, type InviteOffer, type SignedIn } from '../api';
import { SignIn } from '../components/SignIn';
import { FullPage } from '../frame/FullPage';
import { useApi, useTitle } from '../lib/hooks';
import { saveServer, serverHref, type ServerEntry } from '../lib/servers';
import { useSession } from '../lib/session';
import { frontPage, sentence } from '../lib/signin';
import { Button, Input, Labeled, Select } from '../ui';

function enter(server: ServerEntry, done: SignedIn, path = '/') {
  saveServer({ ...server, token: done.token, pin: undefined });
  window.location.assign(serverHref(server.key, path));
}

const secretInAddress = () => window.location.hash.slice(1);

function Notice({ title, children }: { title: string; children?: ReactNode }) {
  const { server } = useSession();
  return (
    <FullPage>
      <h1>{title}</h1>
      {children && <p>{children}</p>}
      <Button size="lg" onClick={() => window.location.assign(serverHref(server.key))}>
        Open the graph
      </Button>
    </FullPage>
  );
}

export function SetupPage() {
  useTitle('Set up');
  const { card, server, loading, problem } = useSession();
  const client = useApi();
  const [token] = useState(secretInAddress);
  const [graph, setGraph] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [access, setAccess] = useState<'public' | 'private'>('public');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (loading) return <FullPage>{null}</FullPage>;
  if (problem === 'unreachable') return <Notice title="No answer from this address" />;
  if (!card?.setup) return <Notice title={`${card?.name ?? 'This graph'} is already set up`}>Ask its owner for an invite.</Notice>;
  if (!token) return <Notice title="This setup link is incomplete">Copy the whole link from the installation, including the part after the # sign.</Notice>;

  // A graph that starts members-only is not asked about, so it stays that way.
  const asksAccess = card.access === 'public';
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const owner = await client.setup({ token, name: name.trim() });
      const called = (graph ?? card.name).trim();
      const settings = { ...(called && called !== card.name ? { name: called } : {}), ...(asksAccess ? { access } : {}) };
      if (Object.keys(settings).length)
        await createClient({ base: server.url, token: owner.token })
          .saveSettings(settings)
          .catch(() => {});
      enter(server, owner, card.needs_template ? '/start' : '/settings/people');
    } catch (err) {
      setError(sentence(err));
      setBusy(false);
    }
  };

  return (
    <FullPage>
      <h1>Set up your graph</h1>
      <form onSubmit={submit}>
        <Labeled label="Name of the graph">{(id) => <Input id={id} required maxLength={100} value={graph ?? card.name} onChange={(e) => setGraph(e.target.value)} />}</Labeled>
        <Labeled label="Your name">{(id) => <Input id={id} required maxLength={200} autoComplete="name" autoFocus value={name} onChange={(e) => setName(e.target.value)} />}</Labeled>
        {asksAccess && (
          <Labeled label="Who can read it">
            {(id) => (
              <Select
                id={id}
                label="Who can read it"
                value={access}
                onChange={(v) => setAccess(v as 'public' | 'private')}
                options={[
                  { value: 'public', label: 'Everyone' },
                  { value: 'private', label: 'Members only' },
                ]}
              />
            )}
          </Labeled>
        )}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" size="lg" disabled={busy || !name.trim() || !(graph ?? card.name).trim()}>
          Create graph
        </Button>
      </form>
    </FullPage>
  );
}

const AS: Record<GraphRole, string> = { member: 'a member', editor: 'an editor', steward: 'a steward', owner: 'an owner' };

export function JoinPage() {
  const { card, server, loading } = useSession();
  const client = useApi();
  const [code] = useState(secretInAddress);
  const [offer, setOffer] = useState<InviteOffer | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const graph = card?.name ?? 'this graph';
  useTitle(card ? `Join ${graph}` : 'Join');

  useEffect(() => {
    if (loading) return;
    const ctl = new AbortController();
    if (!/^[0-9a-f]{32}$/.test(code)) setGone('Copy the whole link, including the part after the # sign.');
    else
      client
        .invite(code, { signal: ctl.signal })
        .then(setOffer)
        .catch((err: unknown) => {
          if (ctl.signal.aborted) return;
          setGone(err instanceof ApiError && err.status === 404 ? 'It has been used or has expired. Ask for a new one.' : sentence(err));
        });
    return () => ctl.abort();
  }, [client, code, loading]);

  if (gone) return <Notice title="This link does not work">{gone}</Notice>;
  if (!offer) return <FullPage>{null}</FullPage>;

  const join = async (e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      enter(server, await client.join({ code, ...(name.trim() ? { name: name.trim() } : {}) }));
    } catch (err) {
      setError(sentence(err));
      setBusy(false);
    }
  };
  const problem = error && (
    <p className="field-error" role="alert">
      {error}
    </p>
  );

  if (offer.account)
    return (
      <FullPage>
        <h1>{graph}</h1>
        <p>This link signs you in as {offer.account.name ?? offer.account.id}. It works once.</p>
        {problem}
        <Button variant="primary" size="lg" disabled={busy} onClick={() => void join()}>
          Sign in
        </Button>
      </FullPage>
    );

  return (
    <FullPage>
      <h1>{offer.invited_by ? `${offer.invited_by} invited you to ${graph}` : `You are invited to ${graph}`}</h1>
      <p>
        You will be {AS[offer.role]}.{offer.for_email && ' Sign in with the email address this invite was sent to.'}
      </p>
      {card?.sign_in?.length ? (
        <SignIn invite={code} returnTo={frontPage(server.key)} />
      ) : (
        <form onSubmit={join}>
          <Labeled label="Your name">{(id) => <Input id={id} required maxLength={200} autoComplete="name" autoFocus value={name} onChange={(e) => setName(e.target.value)} />}</Labeled>
          {problem}
          <Button type="submit" variant="primary" size="lg" disabled={busy || !name.trim()}>
            Join
          </Button>
        </form>
      )}
    </FullPage>
  );
}
