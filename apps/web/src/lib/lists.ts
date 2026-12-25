/**
 * A person's lists (CONTRACTS §16). A list lives in their own layer on a server they are signed in
 * to, and can hold things from that server (`includes` edges) and from any other (`includes_remote`).
 */
import { useCallback, useEffect, useState } from 'react';
import { ApiError, createClient, type Client, type Fact, type MyClaim, type ServerCard } from '../api';
import { useApi } from './hooks';
import { lensOn } from './see';
import { HOME, parseServerUrl, readServers, serverOfItem, type ServerEntry } from './servers';
import { useSession } from './session';
import { checkServer, followMove } from './trust';

/** A server the person is signed in to with an account, where lists can be kept. */
export interface Shelf {
  server: ServerEntry;
  client: Client;
  card: ServerCard;
  name: string;
  layer: string;
  idPrefix: string;
}

export interface ListItem {
  /** Key of the server the thing lives on. */
  server: string;
  id: string;
  kind: string;
  name: string | null;
  note?: string;
  /** For a thing on another server: the `source_ref` its claim was written with. */
  ref?: string;
  /** Copied from a private server before that was refused: its name sits where that server's owner cannot see or remove it. */
  leaked?: boolean;
}

export interface MyList {
  shelf: Shelf;
  id: string;
  name: string;
  items: ListItem[];
}

/** Something that can be saved: an entity and the server it was seen on. */
export interface Target {
  server: string;
  id: string;
  kind: string;
  name: string | null;
}

const originOf = (key: string, servers: ServerEntry[], homeOrigin: string) =>
  key === HOME ? homeOrigin : (servers.find((s) => s.key === key)?.url ?? `https://${key}`);

const shelfOf = (server: ServerEntry, client: Client, card: ServerCard): Shelf | null =>
  card.you.role === 'user' && card.you.id && card.you.local_ids
    ? { server, client, card, name: card.name, layer: `user/${card.you.id}/lists`, idPrefix: `local:list:${card.you.local_ids}` }
    : null;

/** A server that says it moved is read at its new address once that address proves it is the same server. */
async function openShelf(server: ServerEntry, hops = 1): Promise<Shelf | null> {
  const trusted = (await checkServer(server)) !== 'changed';
  const client = createClient({ base: server.url, token: trusted ? server.token : undefined });
  const card = await client.server();
  const moved = hops > 0 ? await followMove(server, card.moved_to, window.location.origin) : null;
  if (moved) return openShelf(moved, hops - 1);
  return trusted ? shelfOf(server, client, card) : null;
}

/** A signed-in server whose lists could not be read: no answer, the token was refused, or the address no longer proves its key. */
export interface Missed {
  server: ServerEntry;
  why: 'unreachable' | 'denied' | 'changed';
}

/** Every server with a saved token that answers as an account, and the ones that should have but did not. */
export async function openAll(servers: ServerEntry[], current: { key: string; client: Client; card?: ServerCard }): Promise<{ shelves: Shelf[]; missed: Missed[] }> {
  const missed: Missed[] = [];
  // Someone looking with other people's eyes is not shown their own lists, those on other graphs included.
  if (lensOn(current.key) !== 'me') return { shelves: [], missed };
  const found = await Promise.all(
    servers.map(async (server) => {
      if (server.key === current.key) return current.card ? shelfOf(server, current.client, current.card) : null;
      if (!server.token) return null;
      try {
        const shelf = await openShelf(server);
        if (!shelf && (await checkServer(server)) === 'changed') missed.push({ server, why: 'changed' });
        return shelf;
      } catch (err) {
        missed.push({ server, why: err instanceof ApiError && err.status === 401 ? 'denied' : 'unreachable' });
        return null;
      }
    }),
  );
  return { shelves: found.filter((s): s is Shelf => s !== null), missed };
}

/** A server that no longer proves its key is not sent the token. */
export const openShelves = async (servers: ServerEntry[], current: { key: string; client: Client; card?: ServerCard }) => (await openAll(servers, current)).shelves;

async function allIncluded(client: Client, id: string): Promise<Fact[]> {
  const all: Fact[] = [];
  let cursor: string | null = null;
  do {
    const page: { edges: Fact[]; next: string | null } = await client.edges(id, { predicate: 'includes', dir: 'out', limit: 200, cursor });
    all.push(...page.edges);
    cursor = page.next;
  } while (cursor);
  return all;
}

export async function readLists(shelf: Shelf, homeOrigin: string, servers: ServerEntry[] = readServers()): Promise<MyList[]> {
  const found = await shelf.client.query({ find: 'list', where: [], limit: 100 });
  const own = found.results.filter((r) => r.id.startsWith(shelf.idPrefix));
  return Promise.all(
    own.map(async (r) => {
      const [view, edges] = await Promise.all([shelf.client.entity(r.id), allIncluded(shelf.client, r.id)]);
      const facts = 'redirect' in view ? view.entity.facts : view.facts;
      const local: ListItem[] = edges.flatMap((f) =>
        f.object ? [{ server: shelf.server.key, id: f.object.id, kind: f.object.kind, name: f.object.name, note: noteOf(f.value) }] : [],
      );
      const remote: ListItem[] = facts.flatMap((f) => {
        if (f.predicate !== 'includes_remote') return [];
        const v = f.value as { server?: unknown; server_id?: unknown; id?: unknown; kind?: unknown; name?: unknown } | null;
        const at = typeof v?.server === 'string' ? parseServerUrl(v.server, homeOrigin) : null;
        const server = serverOfItem({ serverId: typeof v?.server_id === 'string' ? v.server_id : undefined, key: at?.key }, servers);
        if (!server || typeof v?.id !== 'string') return [];
        const leaked = servers.find((s) => s.key === server)?.access === 'private';
        return [{ server, id: v.id, kind: typeof v.kind === 'string' ? v.kind : 'other', name: typeof v.name === 'string' ? v.name : null, ref: f.source_ref, ...(leaked ? { leaked } : {}) }];
      });
      return { shelf, id: r.id, name: r.name ?? 'Untitled list', items: [...local, ...remote] };
    }),
  );
}

const noteOf = (value: unknown) => {
  const note = (value as { note?: unknown } | null)?.note;
  return typeof note === 'string' && note ? note : undefined;
};

export const holds = (list: MyList, t: Pick<Target, 'server' | 'id'>) => list.items.some((i) => i.server === t.server && i.id === t.id);

const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');

export async function createList(shelf: Shelf, name: string): Promise<MyList> {
  const id = `${shelf.idPrefix}${newId()}`;
  await shelf.client.writeMine(shelf.layer, [{ subject: { mint: { id, kind: 'list' } }, predicate: 'name', value: name.trim(), source_ref: id }]);
  return { shelf, id, name: name.trim(), items: [] };
}

export function deleteList(list: MyList) {
  return list.shelf.client.forgetMine(list.shelf.layer, [{ subject: list.id }]);
}

const remoteRef = (origin: string, id: string) => `${origin}|${id}`;

/** What a visitor with no sign-in sees of a thing; null when they cannot read it. */
export interface PublicView {
  kind: string;
  name: string | null;
}

const views = new Map<string, Promise<PublicView | null>>();
export const clearPublicViews = () => views.clear();

/**
 * Only what anyone can read may be copied into a list kept on another server, so the copy is
 * taken from an unsigned request. A private server, or a private entry on a public one, gives null.
 */
export function publicView(t: Pick<Target, 'server' | 'id'>, servers: ServerEntry[], homeOrigin: string): Promise<PublicView | null> {
  if (servers.find((s) => s.key === t.server)?.access === 'private') return Promise.resolve(null);
  const origin = originOf(t.server, servers, homeOrigin);
  const key = remoteRef(origin, t.id);
  let view = views.get(key);
  if (!view) {
    view = createClient({ base: origin })
      .entity(t.id)
      .then((v) => ('redirect' in v ? v.entity : v))
      .then((e) => ({ kind: e.kind, name: e.name }))
      .catch(() => null);
    views.set(key, view);
  }
  return view;
}

/** A thing on another server is filed under that server's permanent id, so it is the same item after the server moves. */
const refFor = (t: Pick<Target, 'server' | 'id'>, servers: ServerEntry[], homeOrigin: string) =>
  remoteRef(servers.find((s) => s.key === t.server)?.id ?? originOf(t.server, servers, homeOrigin), t.id);

export async function addItem(list: MyList, t: Target, servers: ServerEntry[], homeOrigin: string) {
  if (t.server === list.shelf.server.key)
    return list.shelf.client.writeMine(list.shelf.layer, [{ subject: { id: list.id }, predicate: 'includes', object: { id: t.id }, value: null, source_ref: list.id }]);
  const seen = await publicView(t, servers, homeOrigin);
  if (!seen) throw new Error('This is private to the graph it is on, so it can only be saved to a list kept there.');
  const serverId = servers.find((s) => s.key === t.server)?.id;
  const claim: MyClaim = {
    subject: { id: list.id },
    predicate: 'includes_remote',
    value: { server: originOf(t.server, servers, homeOrigin), ...(serverId ? { server_id: serverId } : {}), id: t.id, kind: seen.kind, name: seen.name },
    source_ref: refFor(t, servers, homeOrigin),
  };
  return list.shelf.client.writeMine(list.shelf.layer, [claim]);
}

/** Adds many entries of the graph the list is kept on. */
export async function addMany(list: MyList, ids: string[]) {
  for (let i = 0; i < ids.length; i += 200)
    await list.shelf.client.writeMine(
      list.shelf.layer,
      ids.slice(i, i + 200).map((id) => ({ subject: { id: list.id }, predicate: 'includes', object: { id }, value: null, source_ref: list.id })),
    );
}

export function removeItem(list: MyList, t: Pick<Target, 'server' | 'id'>, servers: ServerEntry[], homeOrigin: string) {
  const held = list.items.find((i) => i.server === t.server && i.id === t.id);
  const remote = held ? held.ref !== undefined : t.server !== list.shelf.server.key;
  return list.shelf.client.forgetMine(list.shelf.layer, [
    remote
      ? { subject: list.id, predicate: 'includes_remote', source_ref: held?.ref ?? refFor(t, servers, homeOrigin) }
      : { subject: list.id, predicate: 'includes', object: t.id },
  ]);
}

export interface Lists {
  shelves: Shelf[];
  missed: Missed[];
  lists: MyList[];
  loading: boolean;
  error: Error | undefined;
  reload(): void;
  setLists(next: (lists: MyList[]) => MyList[]): void;
}

/** Shelves and lists across every signed-in server; `enabled` false leaves it idle. */
export function useLists(enabled = true): Lists {
  const { servers, server, card, loading: cardLoading } = useSession();
  const client = useApi();
  const [state, setState] = useState<{ shelves: Shelf[]; missed: Missed[]; lists: MyList[]; loading: boolean; error?: Error }>({ shelves: [], missed: [], lists: [], loading: true });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!enabled || cardLoading) return;
    let live = true;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    (async () => {
      const { shelves, missed } = await openAll(servers, { key: server.key, client, card });
      const perShelf = await Promise.all(shelves.map((s) => readLists(s, window.location.origin, servers)));
      return { shelves, missed, lists: perShelf.flat().sort((a, b) => a.name.localeCompare(b.name)) };
    })()
      .then((r) => live && setState({ ...r, loading: false }))
      .catch((error: Error) => live && setState((s) => ({ ...s, loading: false, error })));
    return () => {
      live = false;
    };
  }, [enabled, cardLoading, servers, server.key, client, card, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const setLists = useCallback((next: (lists: MyList[]) => MyList[]) => setState((s) => ({ ...s, lists: next(s.lists) })), []);
  return { shelves: state.shelves, missed: state.missed, lists: state.lists, loading: state.loading, error: state.error, reload, setLists };
}
