/** Search in this graph and in every other one this browser knows. */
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

const HERE = 8;
const ELSEWHERE = 4;

/** Results arrive graph by graph, this one first. A graph that does not answer is left out. */
export function useGraphSearch(text: string): { groups: GraphHits[]; loading: boolean } {
  const q = useDebounced(text.trim(), 120);
  const client = useApi();
  const { server, servers, card } = useSession();
  const [found, setFound] = useState<{ q: string; hits: Map<string, SearchHit[]>; waiting: number }>({ q: '', hits: new Map(), waiting: 0 });

  useEffect(() => {
    if (!q) return setFound({ q, hits: new Map(), waiting: 0 });
    const ctl = new AbortController();
    const others = servers.filter((s) => s.key !== server.key);
    setFound({ q, hits: new Map(), waiting: 1 + others.length });
    const settle = (key: string, hits: SearchHit[]) =>
      !ctl.signal.aborted && setFound((f) => ({ ...f, hits: new Map(f.hits).set(key, byPrefix(q, hits)), waiting: f.waiting - 1 }));
    client.search(q, { limit: HERE, signal: ctl.signal }).then(
      (hits) => settle(server.key, hits),
      () => settle(server.key, []),
    );
    for (const s of others) {
      checkServer(s)
        .then((trust) => createClient({ base: s.url, token: trust === 'changed' ? undefined : s.token }).search(q, { limit: ELSEWHERE, signal: ctl.signal }))
        .then(
          (hits) => settle(s.key, hits),
          () => settle(s.key, []),
        );
    }
    return () => ctl.abort();
  }, [q, client, server.key, servers]);

  const order = [server, ...servers.filter((s) => s.key !== server.key)];
  const groups = order.flatMap((s) => {
    const hits = found.hits.get(s.key);
    const name = (s.key === server.key ? card?.name : undefined) ?? s.name ?? hostLabel(s, window.location.host);
    return hits?.length ? [{ server: s, name, hits }] : [];
  });
  return { groups, loading: text.trim() !== found.q || found.waiting > 0 };
}
