import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError, createClient, type Client, type ServerCard } from '../api';
import { ApiContext } from './hooks';
import { kindLooks, lookOf, type Look } from './kinds';
import { HOME, entryFor, readServers, removeServer, saveServer, serverHref, type ServerEntry } from './servers';

export interface Session {
  /** The server this page is browsing. */
  server: ServerEntry;
  servers: ServerEntry[];
  card: ServerCard | undefined;
  /** 'private' = the server wants a token, 'denied' = it refused ours, 'unreachable' = no answer. */
  problem: 'private' | 'denied' | 'unreachable' | null;
  loading: boolean;
  signIn(token: string): void;
  signOut(): void;
  /** Saves a server and opens it. */
  open(entry: ServerEntry): void;
  forget(key: string): void;
}

const noop = () => {};
const DEFAULT: Session = {
  server: { key: HOME, url: '' },
  servers: [{ key: HOME, url: '' }],
  card: undefined,
  problem: null,
  loading: false,
  signIn: noop,
  signOut: noop,
  open: noop,
  forget: noop,
};

const SessionContext = createContext<Session>(DEFAULT);
export const useSession = () => useContext(SessionContext);

/** Kinds worth offering in pickers: the server's own without the built-in `list`, in the fallback's order first. */
export function useKinds(fallback: readonly string[]): string[] {
  const { card } = useSession();
  return useMemo(() => {
    if (!card) return [...fallback];
    const rank = (k: string) => (fallback.indexOf(k) + 1 || fallback.length + 1);
    return card.kinds.filter((k) => k !== 'list').sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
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
  const client = useMemo(() => given ?? createClient({ base: server.url, token: server.token }), [given, server.url, server.token]);
  const [state, setState] = useState<{ card?: ServerCard; problem: Session['problem']; loading: boolean }>({ problem: null, loading: true });

  useEffect(() => {
    const ctl = new AbortController();
    setState({ problem: null, loading: true });
    client
      .server({ signal: ctl.signal })
      .then((card) => {
        setState({ card, problem: card.you.can_read ? null : 'private', loading: false });
        const known = readServers().find((e) => e.key === serverKey);
        if (!known || known.name !== card.name) setServers(saveServer({ ...entryFor(serverKey), name: card.name }));
      })
      .catch((err: unknown) => {
        if (ctl.signal.aborted) return;
        // A home server from before the server card existed still browses fine.
        if (serverKey === HOME && err instanceof ApiError && err.status === 404) setState({ problem: null, loading: false });
        else setState({ problem: err instanceof ApiError && err.status === 401 ? 'denied' : 'unreachable', loading: false });
      });
    return () => ctl.abort();
  }, [client, serverKey]);

  const session = useMemo<Session>(
    () => ({
      server,
      servers,
      card: state.card,
      problem: state.problem,
      loading: state.loading,
      signIn(token) {
        saveServer({ ...server, token: token.trim() });
        window.location.reload();
      },
      signOut() {
        saveServer({ ...server, token: undefined });
        window.location.reload();
      },
      open(entry) {
        saveServer(entry);
        go(serverHref(entry.key));
      },
      forget(key) {
        setServers(removeServer(key));
        if (key === serverKey) go('/');
      },
    }),
    [server, servers, state, serverKey],
  );

  return (
    <SessionContext.Provider value={session}>
      <ApiContext.Provider value={client}>{children}</ApiContext.Provider>
    </SessionContext.Provider>
  );
}
