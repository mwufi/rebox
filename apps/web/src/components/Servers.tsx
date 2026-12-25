/** Server switcher (header) and the gate shown when the current server will not let us read. */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, createClient, type ServerCard } from '../api';
import { HOME, hostLabel, parseServerUrl, serverHref, type ServerEntry } from '../lib/servers';
import { useSession } from '../lib/session';
import { Icon } from './bits';

const homeHost = () => window.location.host;
const whoOf = (card: ServerCard) => card.you.name || card.you.id || card.you.role;

async function probe(url: string, token?: string): Promise<ServerCard> {
  try {
    return await createClient({ base: url, token }).server();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) throw new Error('That token was not accepted.');
    throw new Error('No Rebox server answered at that address.');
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
      <input className="field" type="password" autoComplete="off" placeholder="Your token" aria-label={label} value={token} onChange={(e) => setToken(e.target.value)} />
      <button type="submit" className="btn primary sm" disabled={busy || !token.trim()}>
        Sign in
      </button>
      {error && (
        <p className="server-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

function AddServer() {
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
    if (!parsed) return setError('Enter a server address, such as books.example.com.');
    if (parsed.key === HOME) return setError('That is the server you opened this page from.');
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
        <input
          className="field"
          placeholder="Server address"
          aria-label="Server address"
          autoComplete="off"
          spellCheck={false}
          value={address}
          onChange={(e) => {
            setAddress(e.target.value);
            setFound(null);
          }}
        />
        <button type="submit" className="btn sm" disabled={busy || !address.trim()}>
          Connect
        </button>
      </form>
      {found && (
        <form className="server-found fade-in" onSubmit={finish}>
          <p className="server-found-name">
            {found.card.name}
            <span className="server-tag">{found.card.access}</span>
          </p>
          {found.card.description && <p className="server-found-desc">{found.card.description}</p>}
          <div className="server-form">
            <input
              className="field"
              type="password"
              autoComplete="off"
              placeholder={found.card.access === 'private' ? 'Your token' : 'Your token (optional)'}
              aria-label="Token for this server"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            <button type="submit" className="btn primary sm" disabled={busy || (found.card.access === 'private' && !token.trim())}>
              Open
            </button>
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

export function ServerSwitcher() {
  const session = useSession();
  const { server, servers, card } = session;
  const [open, setOpen] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const label = (session.problem === 'changed' ? undefined : card?.name) ?? server.name ?? hostLabel(server, homeHost());
  const signedIn = card && card.you.role !== 'anonymous';

  return (
    <div className="server-switch" ref={root}>
      <button type="button" className="server-btn" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="Switch server">
        <span className="server-btn-name">{label}</span>
        <Icon name="chevron" size={11} />
      </button>
      {open && (
        <div className="server-pop fade-in" role="dialog" aria-label="Servers">
          <span className="eyebrow">Servers</span>
          <ul className="server-list">
            {servers.map((s) => {
              const current = s.key === server.key;
              return (
                <li key={s.key} aria-current={current ? 'true' : undefined}>
                  <a href={serverHref(s.key)}>
                    <span className="server-name">{(current && session.problem !== 'changed' ? card?.name : undefined) ?? s.name ?? hostLabel(s, homeHost())}</span>
                    <span className="server-host">{hostLabel(s, homeHost())}</span>
                  </a>
                  {s.token && <span className="server-tag">signed in</span>}
                  {!current && s.key !== HOME && (
                    <button type="button" className="icon-btn" aria-label={`Remove ${s.name ?? s.key}`} title="Remove" onClick={() => session.forget(s.key)}>
                      <Icon name="x" size={11} />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>

          <div className="server-me">
            {signedIn ? (
              <>
                <span>
                  Signed in to {label} as <b>{whoOf(card)}</b>
                </span>
                <button type="button" className="btn ghost sm" onClick={session.signOut}>
                  Sign out
                </button>
              </>
            ) : signingIn ? (
              <TokenForm server={server} label={`Token for ${label}`} onDone={session.signIn} />
            ) : (
              <>
                <span>Not signed in to {label}</span>
                <button type="button" className="btn ghost sm" onClick={() => setSigningIn(true)}>
                  Sign in
                </button>
              </>
            )}
          </div>

          <span className="eyebrow">Add a server</span>
          <AddServer />
        </div>
      )}
    </div>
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
      <span className="eyebrow">{host}</span>
      {problem === 'unreachable' ? (
        <>
          <h1 className="page-title">No answer from {name}</h1>
          <p className="lede">
            {name} may be down, or it may have moved to a new address. If you know the new address, add it from the menu at the top: a graph that proves it is the same one keeps your
            sign-in and saved items.
          </p>
        </>
      ) : problem === 'changed' ? (
        <>
          <h1 className="page-title">This address no longer proves it is {name}</h1>
          <p className="lede">
            Your token was not sent. Whoever answers at {host} now does not hold the key {name} had when you signed in. The server may have moved or been rebuilt, or the address may
            belong to someone else.
          </p>
          <p className="lede">Sign in again only if whoever runs {name} told you about the change. Otherwise forget the token and browse it as a visitor.</p>
          <TokenForm server={server} label={`Token for ${name}`} onDone={session.signIn} />
          <button type="button" className="btn ghost sm" style={{ marginTop: 14 }} onClick={session.signOut}>
            Forget the saved token
          </button>
        </>
      ) : (
        <>
          <h1 className="page-title">{problem === 'denied' ? `${name} did not accept your token` : `${name} is private`}</h1>
          <p className="lede">
            {card?.description ? `${card.description} ` : ''}
            Reading it needs a token from whoever runs it. The token stays in this browser and is sent to this server only.
          </p>
          <TokenForm server={server} label={`Token for ${name}`} onDone={session.signIn} />
          {problem === 'denied' && (
            <button type="button" className="btn ghost sm" style={{ marginTop: 14 }} onClick={session.signOut}>
              Forget the saved token
            </button>
          )}
        </>
      )}
    </div>
  );
}
