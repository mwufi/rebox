/**
 * Search in this graph as the text is typed, and in the others this browser knows only when asked:
 * whoever runs a graph can read what is searched there.
 */
import { useEffect, useState } from 'react';
import { createClient, type SearchHit } from '../api';
import { useApi, useDebounced } from './hooks';
import { hostLabel, type ServerEntry } from './servers';
import { useSession } from './session';
import { checkServer } from './trust';

export interface GraphHits {
  server: ServerEntry;
  name: string;
  hits: SearchHit[];
}

/** Names that start with the text come first; the server's order holds otherwise. */
const byPrefix = (q: string, hits: SearchHit[]) => {
  const starts = (h: SearchHit) => (h.name ?? '').toLowerCase().startsWith(q.toLowerCase());
  return [...hits.filter(starts), ...hits.filter((h) => !starts(h))];
};

export interface GraphSearch {
  groups: GraphHits[];
  loading: boolean;
  /** How many other graphs have not been asked about this text. */
  others: number;
  askOthers: () => void;
}

/** Results arrive graph by graph, this one first. A graph that does not answer is left out. */
export function useGraphSearch(text: string, { here = 8, elsewhere = 4 } = {}): GraphSearch {
  const now = text.trim();
  const q = useDebounced(now, 120);
  const client = useApi();
  const { server, servers, card } = useSession();
  const [near, setNear] = useState<{ q: string; hits: SearchHit[] }>({ q: '', hits: [] });
  const [asked, setAsked] = useState('');
  const [far, setFar] = useState<{ q: string; hits: Map<string, SearchHit[]>; waiting: number }>({ q: '', hits: new Map(), waiting: 0 });

  useEffect(() => {
    if (!q) return setNear({ q, hits: [] });
    const ctl = new AbortController();
    const settle = (hits: SearchHit[]) => !ctl.signal.aborted && setNear({ q, hits: byPrefix(q, hits) });
    client.search(q, { limit: here, signal: ctl.signal }).then(settle, () => settle([]));
    return () => ctl.abort();
  }, [q, client, here]);

  useEffect(() => {
    if (!asked) return;
    const ctl = new AbortController();
    const rest = servers.filter((s) => s.key !== server.key);
    setFar({ q: asked, hits: new Map(), waiting: rest.length });
    const settle = (key: string, hits: SearchHit[]) =>
      !ctl.signal.aborted && setFar((f) => ({ ...f, hits: new Map(f.hits).set(key, byPrefix(asked, hits)), waiting: f.waiting - 1 }));
    for (const s of rest) {
      checkServer(s)
        // An address that no longer proves it is the same graph is not told anything.
        .then((trust) => (trust === 'changed' ? [] : createClient({ base: s.url, token: s.token }).search(asked, { limit: elsewhere, signal: ctl.signal })))
        .then(
          (hits) => settle(s.key, hits),
          () => settle(s.key, []),
        );
    }
    return () => ctl.abort();
  }, [asked, server.key, servers, elsewhere]);

  // Results stay while the next letters are on their way, but never under a text they were not asked for elsewhere.
  const wide = asked !== '' && asked === now;
  useEffect(() => {
    if (asked && asked !== now) setAsked('');
  }, [asked, now]);
  const order = [server, ...servers.filter((s) => s.key !== server.key)];
  const groups = order.flatMap((s) => {
    const current = s.key === server.key;
    const hits = current ? near.hits : wide && far.q === asked ? far.hits.get(s.key) : undefined;
    const name = (current ? card?.name : undefined) ?? s.name ?? hostLabel(s, window.location.host);
    return hits?.length ? [{ server: s, name, hits }] : [];
  });
  return {
    groups,
    loading: now !== near.q || (wide && (far.q !== asked || far.waiting > 0)),
    others: now && !wide ? order.length - 1 : 0,
    askOthers: () => setAsked(now),
  };
}
