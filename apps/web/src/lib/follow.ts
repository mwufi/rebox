/**
 * The graphs a person follows, kept in their account on the server that serves the explorer
 * (CONTRACTS §16), so the list comes back in another browser or after the explorer moves.
 * Only public graphs are kept there, and never a token.
 */
import { createClient, type Client, type Query, type QueryResult, type ServerCard } from '../api';
import { HOME, parseServerUrl, readServers, removeServer, saveServer, type ServerEntry } from './servers';

interface Followed {
  entity: string;
  url: string;
  id?: string;
  name?: string;
}

type Rows = { results: (QueryResult['results'][number] & { cells?: Record<string, { items: { value?: unknown }[] }> })[] };

const account = (card: ServerCard) =>
  card.you.role === 'user' && card.you.id && card.you.local_ids && card.kinds.includes('graph')
    ? { layer: `user/${card.you.id}/graphs`, prefix: `local:graph:${card.you.local_ids}` }
    : null;

async function entityOf(prefix: string, e: Pick<ServerEntry, 'id' | 'url'>) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(e.id ?? e.url));
  return prefix + Array.from(new Uint8Array(digest).slice(0, 6), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function readFollowed(client: Client, prefix: string): Promise<Followed[]> {
  const columns = ['graph_address', 'graph_id', 'graph_name'].map((predicate) => ({ predicate }));
  const found = (await client.query({ find: 'graph', where: [], limit: 100, columns } as Query)) as unknown as Rows;
  return found.results.flatMap((r) => {
    const text = (p: string) => {
      const v = r.cells?.[p]?.items[0]?.value;
      return typeof v === 'string' && v ? v : undefined;
    };
    const url = text('graph_address');
    return r.id.startsWith(prefix) && url ? [{ entity: r.id, url, id: text('graph_id'), name: text('graph_name') }] : [];
  });
}

async function follow(client: Client, at: { layer: string; prefix: string }, e: ServerEntry) {
  const id = await entityOf(at.prefix, e);
  const claim = (predicate: string, value: string) => ({ subject: { mint: { id, kind: 'graph' } }, predicate, value, source_ref: id });
  await client.writeMine(at.layer, [claim('graph_address', e.url), ...(e.id ? [claim('graph_id', e.id)] : []), ...(e.name ? [claim('graph_name', e.name)] : [])]);
}

const same = (e: ServerEntry, r: Followed, homeOrigin: string) => (e.id && r.id ? e.id === r.id : parseServerUrl(r.url, homeOrigin)?.key === e.key);

/**
 * Brings the browser's list and the account's list together. Returns true when the browser's list
 * changed. A graph removed in another browser goes from this one too, unless it is signed in here.
 */
export async function syncGraphs(client: Client, card: ServerCard, homeOrigin: string): Promise<boolean> {
  const at = account(card);
  if (!at) return false;
  const remote = await readFollowed(client, at.prefix);
  const local = readServers().filter((e) => e.key !== HOME);
  let changed = false;
  for (const e of local) {
    const r = remote.find((f) => same(e, f, homeOrigin));
    if (r) {
      if (r.url !== e.url || (e.name && r.name !== e.name)) await follow(client, at, e);
      if (!e.synced) saveServer({ ...e, synced: true });
    } else if (e.synced && !e.token) {
      removeServer(e.key);
      changed = true;
    } else if (e.access === 'public') {
      await follow(client, at, e);
      saveServer({ ...e, synced: true });
    }
  }
  for (const r of remote) {
    const to = parseServerUrl(r.url, homeOrigin);
    if (!to || to.key === HOME || local.some((e) => same(e, r, homeOrigin) || e.key === to.key)) continue;
    saveServer({ key: to.key, url: to.url, ...(r.id ? { id: r.id } : {}), ...(r.name ? { name: r.name } : {}), synced: true });
    changed = true;
  }
  return changed;
}

/** Takes a removed graph out of the account too. Without a sign-in on the home server there is nothing to do. */
export async function unfollow(entry: ServerEntry): Promise<void> {
  const home = readServers()[0];
  if (!entry.synced || !home?.token) return;
  try {
    const client = createClient({ base: '', token: home.token });
    const at = account(await client.server());
    if (at) await client.forgetMine(at.layer, [{ subject: await entityOf(at.prefix, entry) }]);
  } catch {
    // it stays in the account and comes back on the next visit
  }
}
