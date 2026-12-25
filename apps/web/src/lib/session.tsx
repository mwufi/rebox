import { Fragment, createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError, createClient, type Client, type ServerCard } from '../api';
import { syncGraphs, unfollow } from './follow';
import { ApiContext } from './hooks';
import { nameKinds } from './format';
import { OWN_KINDS, kindLooks, lookOf, type Look } from './kinds';
import { seeAsEveryone, seeingAsEveryone } from './see';
import { HOME, entryFor, moveServer, readServers, removeServer, saveServer, serverHref, successorOf, type ServerEntry } from './servers';
import { checkServer, followMove, noteMove, proveServer, type Trust } from './trust';
import { toast } from '../ui';

export interface Session {
  /** The server this page is browsing. */
  server: ServerEntry;
  servers: ServerEntry[];
  card: ServerCard | undefined;
  /**
   * 'private' = the server wants a token, 'denied' = it refused ours, 'unreachable' = no answer,
   * 'changed' = the address no longer proves the key pinned at sign-in, so the token was not sent.
   */
  problem: 'private' | 'denied' | 'unreachable' | 'changed' | null;
  /** The server refused the saved token but lets anyone read, so the page is shown as a visitor sees it. */
  stale: boolean;
  loading: boolean;
  /** The person is signed in, and is looking at what everyone else sees. */
  asEveryone: boolean;
  /** Starts or stops looking as everyone does. The page loads again, so nothing private is left in it. */
  seeAs(everyone: boolean): void;
  signIn(token: string): void;
  signOut(): void;
  /** Reads the server card again, after a change to what it says. */
  refresh(): void;
  /** Saves a server and opens it. One already saved under another address (same id) is re-pointed, sign-in included when it proves the pinned key. */
  open(entry: ServerEntry): void;
  forget(key: string): void;
}

const noop = () => {};
const DEFAULT: Session = {
  server: { key: HOME, url: '' },
  servers: [{ key: HOME, url: '' }],
  card: undefined,
  problem: null,
  stale: false,
  loading: false,
  asEveryone: false,
  seeAs: noop,
  signIn: noop,
  signOut: noop,
  refresh: noop,
  open: noop,
  forget: noop,
};

const SessionContext = createContext<Session>(DEFAULT);
export const useSession = () => useContext(SessionContext);

/** Kinds worth offering in pickers: the server's own without the built-in ones people keep for themselves, in the fallback's order first. */
export function useKinds(fallback: readonly string[]): string[] {
  const { card } = useSession();
  return useMemo(() => {
    if (!card) return [...fallback];
    const rank = (k: string) => (fallback.indexOf(k) + 1 || fallback.length + 1);
    return card.kinds.filter((k) => !OWN_KINDS.has(k) && !card.kind_names?.[k]?.hidden).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  }, [card, fallback]);
}

/** The built-in look (colour, shape) a kind draws with on this server. */
export function useLook(): (kind: string) => Look {
  const { card } = useSession();
  return useMemo(() => {
    const looks = kindLooks(card?.kinds ?? []);
    return (kind: string) => lookOf(kind, looks);
  }, [card]);
}

const go = (href: string) => window.location.assign(href);
/** The page now open, at the same path on another server. */
const pageAt = (from: string, to: string) =>
  serverHref(to, window.location.pathname.slice(serverHref(from, '').length) || '/') + window.location.search + window.location.hash;

export function ServerProvider({
  serverKey,
  children,
  client: given,
}: {
  serverKey: string;
  children: ReactNode;
  /** Tests pass a client; otherwise one is made for the server's address and token. */
  client?: Client;
}) {
  const [servers, setServers] = useState(readServers);
  const server = useMemo(() => entryFor(serverKey, servers), [serverKey, servers]);
  const successor = given ? undefined : successorOf(serverKey, servers);
  useEffect(() => {
    if (successor) go(pageAt(serverKey, successor.key));
  }, [successor, serverKey]);
  const guarded = !given && server.key !== HOME && !!server.token;
  const [trust, setTrust] = useState<Trust | null>(guarded ? null : 'ok');
  useEffect(() => {
    if (!guarded) return setTrust('ok');
    let live = true;
    setTrust(null);
    void checkServer(server).then((t) => live && setTrust(t));
    return () => {
      live = false;
    };
  }, [guarded, server.key, server.url, server.token]);
  const [refused, setRefused] = useState(false);
  useEffect(() => setRefused(false), [server.key, server.token]);
  const [asEveryone, setAsEveryone] = useState(() => !!server.token && seeingAsEveryone(serverKey));
  // A public graph is read as a visitor reads it. One for members only has to be told who asks.
  const sendToken = (trust === 'ok' || trust === 'unverified') && !refused && !(asEveryone && server.access !== 'private');
  const client = useMemo(
    () => given ?? createClient({ base: server.url, token: sendToken ? server.token : undefined, asEveryone }),
    [given, server.url, server.token, sendToken, asEveryone],
  );
  const [state, setState] = useState<{ card?: ServerCard; problem: Session['problem']; loading: boolean }>({ problem: null, loading: true });

  useEffect(() => {
    if (trust === null || successor) return;
    const ctl = new AbortController();
    setState({ problem: null, loading: true });
    client
      .server({ signal: ctl.signal })
      .then(async (card) => {
        const moved = given ? null : await followMove(entryFor(serverKey), card.moved_to, window.location.origin);
        if (ctl.signal.aborted) return;
        if (moved) return go(pageAt(serverKey, moved.key));
        // A graph from before it could do this answers as itself: better to stop than to call that everyone's view.
        if (asEveryone && card.you.role !== 'anonymous') {
          seeAsEveryone(null);
          setAsEveryone(false);
          toast(`${card.name} cannot show this yet. It needs a newer version of Rebox.`, { tone: 'error' });
          return;
        }
        nameKinds(card.kind_names);
        if (trust === 'changed') return setState({ card, problem: 'changed', loading: false });
        setState({ card, problem: card.you.can_read ? null : refused ? 'denied' : 'private', loading: false });
        const known = readServers().find((e) => e.key === serverKey);
        if (!known || known.name !== card.name || known.access !== card.access || (card.id && known.id !== card.id))
          setServers(saveServer({ ...entryFor(serverKey), name: card.name, access: card.access, id: card.id ?? known?.id }));
        if (serverKey === HOME && !given)
          void syncGraphs(client, card, window.location.origin)
            .then((changed) => changed && !ctl.signal.aborted && setServers(readServers()))
            .catch(() => {});
      })
      .catch((err: unknown) => {
        if (ctl.signal.aborted) return;
        // A home server from before the server card existed still browses fine.
        if (serverKey === HOME && err instanceof ApiError && err.status === 404) setState({ problem: null, loading: false });
        else if (trust === 'changed' && err instanceof ApiError) setState({ problem: 'changed', loading: false });
        else if (!given && sendToken && server.token && err instanceof ApiError && err.status === 401) setRefused(true);
        else setState({ problem: err instanceof ApiError && err.status === 401 ? 'denied' : 'unreachable', loading: false });
      });
    return () => ctl.abort();
  }, [client, given, serverKey, trust, successor, refused, sendToken, server.token, asEveryone]);

  const session = useMemo<Session>(
    () => ({
      server,
      servers,
      card: state.card,
      problem: state.problem,
      stale: refused && state.problem === null && !state.loading,
      loading: state.loading,
      asEveryone,
      seeAs(everyone) {
        seeAsEveryone(everyone ? serverKey : null);
        window.location.reload();
      },
      signIn(token) {
        seeAsEveryone(null);
        saveServer({ ...server, token: token.trim(), pin: undefined });
        window.location.reload();
      },
      signOut() {
        saveServer({ ...server, token: undefined });
        const told = state.card?.you.role === 'user' ? client.signOut().catch(() => {}) : Promise.resolve();
        void Promise.race([told, new Promise((done) => setTimeout(done, 2000))]).then(() => window.location.reload());
      },
      refresh() {
        client.server().then(
          (card) => {
            nameKinds(card.kind_names);
            setState((s) => ({ ...s, card }));
          },
          () => {},
        );
      },
      open(entry) {
        void (async () => {
          const twin = entry.id ? readServers().find((e) => e.key !== HOME && e.key !== entry.key && e.id === entry.id) : undefined;
          const proven = twin?.pin ? await proveServer(entry.url) : null;
          if (twin && (!twin.token || proven === twin.pin)) {
            const moved = moveServer(twin.key, entry, proven ?? undefined);
            saveServer({ ...moved, name: entry.name ?? moved.name, ...(entry.token ? { token: entry.token, pin: undefined } : {}) });
            noteMove({ from: twin.key, to: entry.key, name: entry.name ?? moved.name });
          } else {
            saveServer(entry);
          }
          go(serverHref(entry.key));
        })();
      },
      forget(key) {
        void unfollow(entryFor(key));
        setServers(removeServer(key));
        if (key === serverKey) go('/');
      },
    }),
    [client, server, servers, state, serverKey, refused, asEveryone],
  );

  return (
    <SessionContext.Provider value={session}>
      <ApiContext.Provider value={client}>{trust === null || successor ? null : <Fragment key={refused ? 'visitor' : 'member'}>{children}</Fragment>}</ApiContext.Provider>
    </SessionContext.Provider>
  );
}
