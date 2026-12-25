/** The graph menu, and the gate shown when the current server will not let us read. */
import { ChevronsUpDown, Lock, X } from 'lucide-react';
import { useState, type CSSProperties, type FormEvent } from 'react';
import { ApiError, createClient, type ServerCard } from '../api';
import { HOME, hostLabel, parseServerUrl, serverHref, type ServerEntry } from '../lib/servers';
import { initials } from '../lib/format';
import { graphColors } from '../lib/graphColor';
import { useSession } from '../lib/session';
import { Button, IconButton, Input, Popover } from '../ui';

const homeHost = () => window.location.host;

async function probe(url: string, token?: string): Promise<ServerCard> {
  try {
    return await createClient({ base: url, token }).server();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) throw new Error('That token was not accepted.');
    throw new Error('No graph answered at that address.');
  }
}

export function TokenForm({ server, label, onDone }: { server: ServerEntry; label: string; onDone: (token: string) => void }) {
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

export function AddServer() {
  const { open } = useSession();
  const [address, setAddress] = useState('');
  const [found, setFound] = useState<{ key: string; url: string; card: ServerCard } | null>(null);
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setFound(null);
    const parsed = parseServerUrl(address, window.location.origin);
    if (!parsed) return setError('Enter an address, such as books.example.com.');
    if (parsed.key === HOME) return setError('That is the graph you opened this page from.');
    setBusy(true);
    try {
      setFound({ ...parsed, card: await probe(parsed.url) });
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  };

  const finish = async (e: FormEvent) => {
    e.preventDefault();
    if (!found) return;
    const t = token.trim();
    setError(null);
    if (t) {
      setBusy(true);
      try {
        await probe(found.url, t);
      } catch (err) {
        setBusy(false);
        return setError((err as Error).message);
      }
    }
    open({ key: found.key, url: found.url, name: found.card.name, ...(found.card.id ? { id: found.card.id } : {}), ...(t ? { token: t } : {}) });
  };

  return (
    <div className="server-add">
      <form className="server-form" onSubmit={connect}>
        <Input
          placeholder="Add a graph by address"
          aria-label="Graph address"
          autoComplete="off"
          spellCheck={false}
          value={address}
          onChange={(e) => {
            setAddress(e.target.value);
            setFound(null);
          }}
        />
        <Button type="submit" disabled={busy || !address.trim()}>
          Connect
        </Button>
      </form>
      {found && (
        <form className="server-found fade-in" onSubmit={finish}>
          <p className="server-found-name">
            {found.card.name}
            <span className="server-tag">{found.card.access}</span>
          </p>
          {found.card.description && <p className="server-found-desc">{found.card.description}</p>}
          <div className="server-form">
            <Input
              type="password"
              autoComplete="off"
              placeholder={found.card.access === 'private' ? 'Your token' : 'Your token (optional)'}
              aria-label="Token for this graph"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            <Button type="submit" variant="primary" disabled={busy || (found.card.access === 'private' && !token.trim())}>
              Open
            </Button>
          </div>
        </form>
      )}
      {error && (
        <p className="server-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The graph this page is browsing. Opens the list of graphs this browser knows, and a way to add one. */
export function ServerSwitcher() {
  const session = useSession();
  const { server, servers, card } = session;
  const label = (session.problem === 'changed' ? undefined : card?.name) ?? server.name ?? hostLabel(server, homeHost());

  return (
    <Popover
      label="Graphs"
      className="graphs-pop"
      sideOffset={4}
      trigger={
        <button type="button" className="graph-name">
          <span>{label}</span>
          {card?.access === 'private' && <Lock size={13} aria-label="Private" />}
          <ChevronsUpDown size={14} aria-hidden />
        </button>
      }
    >
      <ul className="graph-list">
        {servers.map((s) => {
          const current = s.key === server.key;
          const name = (current ? label : s.name) ?? hostLabel(s, homeHost());
          const host = hostLabel(s, homeHost());
          return (
            <li key={s.key} aria-current={current ? 'true' : undefined}>
              <a href={serverHref(s.key)}>
                <GraphTile server={s} name={name} />
                <span className="graph-list-text">
                  <span>{name}</span>
                  {host !== name && <span className="muted small">{host}</span>}
                </span>
              </a>
              {s.token && <span className="server-tag">signed in</span>}
              {!current && s.key !== HOME && <IconButton size="sm" label={`Remove ${s.name ?? s.key}`} icon={<X size={14} />} onClick={() => session.forget(s.key)} />}
            </li>
          );
        })}
      </ul>
      <AddServer />
    </Popover>
  );
}

/** A graph as a square of its own colour. */
export function GraphTile({ server, name, size = 28 }: { server: ServerEntry; name: string; size?: number }) {
  const { servers } = useSession();
  const color = graphColors(servers.some((s) => s.key === server.key) ? servers : [...servers, server], homeHost()).get(server.key);
  return (
    <span className="graph-tile" style={{ '--tile': color, width: size, height: size, fontSize: Math.round(size * 0.42) } as CSSProperties} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

/** Shown in place of the page when the current server is private, refused the token, or is down. */
export function ServerGate() {
  const session = useSession();
  const { server, card, problem } = session;
  const host = hostLabel(server, homeHost());
  const name = (problem === 'changed' ? undefined : card?.name) ?? server.name ?? host;
  return (
    <div className="wrap server-gate">
      <span className="muted">{host}</span>
      {problem === 'unreachable' ? (
        <>
          <h1 className="page-title">No answer from {name}</h1>
          <p className="lede">
            It is down, or it has moved to a new address. If you know the new address, add it from the menu: a graph that proves it is the same one keeps your sign-in and saved
            items.
          </p>
        </>
      ) : problem === 'changed' ? (
        <>
          <h1 className="page-title">This address no longer proves it is {name}</h1>
          <p className="lede">
            Your token was not sent. Whoever answers at {host} now does not hold the key {name} had when you signed in. It may have moved or been rebuilt, or the address may
            belong to someone else.
          </p>
          <p className="lede">Sign in again only if whoever runs {name} told you about the change. Otherwise forget the token and browse it as a visitor.</p>
          <TokenForm server={server} label={`Token for ${name}`} onDone={session.signIn} />
          <Button variant="ghost" size="sm" onClick={session.signOut}>
            Forget the saved token
          </Button>
        </>
      ) : (
        <>
          <h1 className="page-title">{problem === 'denied' ? `${name} did not accept your token` : `${name} is private`}</h1>
          <p className="lede">
            {card?.description ? `${card.description} ` : ''}
            Sign in with the token its owner gave you. It stays in this browser.
          </p>
          <TokenForm server={server} label={`Token for ${name}`} onDone={session.signIn} />
          {problem === 'denied' && (
            <Button variant="ghost" size="sm" onClick={session.signOut}>
              Forget the saved token
            </Button>
          )}
        </>
      )}
    </div>
  );
}
