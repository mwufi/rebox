/** The graph menu, and the gate shown when the current server will not let us read. */
import { ChevronsUpDown, X } from 'lucide-react';
import { useState, type CSSProperties, type FormEvent } from 'react';
import type { ServerCard } from '../api';
import { HOME, hostLabel, parseServerUrl, serverHref, type ServerEntry } from '../lib/servers';
import { initials } from '../lib/format';
import { graphColors } from '../lib/graphColor';
import { useSession } from '../lib/session';
import { Button, IconButton, Input, Popover } from '../ui';
import { AccessIcon, accessName } from './Audience';
import { SignIn, probe } from './SignIn';

const homeHost = () => window.location.host;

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
            <span className="server-tag">
              <AccessIcon access={found.card.access} size={12} />
              {accessName(found.card.access)}
            </span>
          </p>
          {found.card.description && <p className="server-found-desc">{found.card.description}</p>}
          <div className="server-form">
            {!found.card.sign_in?.length && (
              <Input
                type="password"
                autoComplete="off"
                placeholder={found.card.access === 'private' ? 'Your token' : 'Your token (optional)'}
                aria-label="Token for this graph"
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            )}
            <Button type="submit" variant="primary" disabled={busy || (found.card.access === 'private' && !found.card.sign_in?.length && !token.trim())}>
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
  const access = session.problem === 'changed' ? null : accessName(card?.access);
  const label = (session.problem === 'changed' ? undefined : card?.name) ?? server.name ?? hostLabel(server, homeHost());

  return (
    <Popover
      label="Graphs"
      className="graphs-pop"
      sideOffset={4}
      trigger={
        <button type="button" className="graph-name" aria-label={[label, access].filter(Boolean).join(', ')}>
          <span className="graph-name-text">
            <span>{label}</span>
            {access && (
              <span className="graph-name-access">
                <AccessIcon access={card?.access} size={11} />
                {access}
              </span>
            )}
          </span>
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
                  <span className="muted small">{[host !== name && host, !s.token && 'not signed in'].filter(Boolean).join(' · ')}</span>
                </span>
              </a>
              {accessName(s.access) && (
                <span className="server-tag">
                  <AccessIcon access={s.access} size={12} />
                  {accessName(s.access)}
                </span>
              )}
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

/** Shown in place of the page when the current graph is private, refused the token, or is down. */
export function ServerGate() {
  const session = useSession();
  const { server, card, problem } = session;
  const host = hostLabel(server, homeHost());
  const name = (problem === 'changed' ? undefined : card?.name) ?? server.name ?? host;
  return (
    <div className="server-gate">
      <div className="full-sheet">
        {problem === 'unreachable' ? (
          <>
            <h1>No answer from {name}</h1>
            <p>
              It is down, or it has moved to a new address. If you know the new address, add it: when it proves it is the same graph, your sign-in and saved items carry
              over.
            </p>
            <Button size="lg" onClick={session.refresh}>
              Try again
            </Button>
          </>
        ) : problem === 'changed' ? (
          <>
            <h1>This address no longer proves it is {name}</h1>
            <p>
              Your token was not sent. Whoever answers at {host} now does not hold the key {name} had when you signed in. It may have moved or been rebuilt, or the address
              may belong to someone else.
            </p>
            <p>Sign in again only if whoever runs {name} told you about the change. Otherwise forget the token and browse it as a visitor.</p>
            <SignIn />
            <Button variant="ghost" size="sm" onClick={session.signOut}>
              Forget the saved token
            </Button>
          </>
        ) : (
          <>
            <h1>{problem === 'denied' ? `Your sign-in to ${name} has ended` : `${name} is private`}</h1>
            {card?.description && <p>{card.description}</p>}
            <SignIn />
          </>
        )}
      </div>
    </div>
  );
}
