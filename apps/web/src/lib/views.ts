/**
 * Saved views: a table's filters, order and fields under a name (CONTRACTS §16). Someone signed in
 * keeps them in their account on the graph, or in the Team's space; a visitor in this browser.
 */
import { useMemo, useSyncExternalStore } from 'react';
import type { Client, Query, QueryResult, ServerCard } from '../api';
import { updateCache, useApi, useAsync } from './hooks';
import { useSession } from './session';

export interface View {
  id: string;
  kind: string;
  name: string;
  /** The table's address after `?`, without the view's own id. */
  params: string;
  /** Everyone in the Team has it. */
  shared?: boolean;
}
interface Kept extends View {
  /** Key of the graph it belongs to. */
  server: string;
}
interface Space {
  layer: string;
  ids: string;
}

// ── In this browser ──

const STORE = 'rebox.views';
const listeners = new Set<() => void>();
let raw: string | null = null;
let kept: Kept[] = [];

const isKept = (v: unknown): v is Kept => ['id', 'server', 'kind', 'name', 'params'].every((k) => typeof (v as Record<string, unknown> | null)?.[k] === 'string');

export function readKept(): Kept[] {
  let now: string | null = null;
  try {
    now = localStorage.getItem(STORE);
  } catch {
    return kept;
  }
  if (now === raw) return kept;
  raw = now;
  try {
    const parsed = JSON.parse(now ?? '[]') as unknown;
    kept = Array.isArray(parsed) ? parsed.filter(isKept) : [];
  } catch {
    kept = [];
  }
  return kept;
}

function keep(next: Kept[]) {
  try {
    localStorage.setItem(STORE, JSON.stringify(next));
  } catch {
    kept = next;
  }
  listeners.forEach((l) => l());
}

function subscribe(changed: () => void) {
  listeners.add(changed);
  window.addEventListener('storage', changed);
  return () => {
    listeners.delete(changed);
    window.removeEventListener('storage', changed);
  };
}

// ── In the account ──

const COLUMNS = ['view_name', 'view_kind', 'view_params'] as const;
type Cells = { cells?: Record<string, { items: { value?: unknown }[] }> };

interface Spaces {
  /** Null while the person looks as their team does, which has no views but its own. */
  me: Space | null;
  team: Space | null;
}

function spacesOf(card: ServerCard | undefined): Spaces | null {
  const you = card?.you;
  if (you?.role !== 'user' || !you.id || !(you.local_ids || you.seeing) || !card!.kinds.includes('view')) return null;
  return { me: you.local_ids ? { layer: `user/${you.id}/views`, ids: you.local_ids } : null, team: you.can?.team && you.team_ids ? { layer: 'firm/views', ids: you.team_ids } : null };
}

const entityOf = (id: string) => `local:view:${id}`;

const write = (client: Client, layer: string, v: View) =>
  client.writeMine(
    layer,
    [v.name, v.kind, v.params].map((value, i) => ({ subject: { mint: { id: entityOf(v.id), kind: 'view' } }, predicate: COLUMNS[i]!, value, source_ref: entityOf(v.id) })),
  );

async function readAccount(client: Client, { me }: Spaces, server: string, signal: AbortSignal): Promise<View[]> {
  const query = { find: 'view', where: [], limit: 200, columns: COLUMNS.map((predicate) => ({ predicate })) } as Query;
  const { results } = await client.query(query, { signal });
  const views = (results as (QueryResult['results'][number] & Cells)[]).flatMap((r): View[] => {
    const [name, kind, params] = COLUMNS.map((c) => r.cells?.[c]?.items[0]?.value);
    const id = r.id.slice(entityOf('').length);
    if (typeof name !== 'string' || typeof kind !== 'string') return [];
    return [{ id, name, kind, params: typeof params === 'string' ? params : '', ...(me && id.startsWith(me.ids) ? {} : { shared: true }) }];
  });
  // What was saved here before signing in moves into the account. The ids stay, so doing it twice changes nothing.
  for (const { server: at, ...local } of me ? readKept().filter((v) => v.server === server) : []) {
    const moved = { ...local, id: me!.ids + local.id };
    await write(client, me!.layer, moved);
    if (!views.some((v) => v.id === moved.id)) views.push(moved);
    keep(readKept().filter((v) => v.server !== at || v.id !== local.id));
  }
  return views.sort((a, b) => a.name.localeCompare(b.name));
}

const newId = () => Math.random().toString(36).slice(2, 10);

export const GRAPH_VIEW = '@graph';
/** A page of blocks (CONTRACTS §27), which has an address of its own. */
export const PAGE_VIEW = '@page';
export const viewHref = (v: Pick<View, 'id' | 'kind' | 'params'>) =>
  v.kind === PAGE_VIEW ? `/v/${v.id}` : `${v.kind === GRAPH_VIEW ? '/explore' : `/t/${v.kind}`}?${v.params}${v.params ? '&' : ''}view=${v.id}`;

/** A view by the id in an address, which may date from before the view moved into the account. */
export const findView = (views: readonly View[], id: string | null) => (id ? views.find((v) => v.id === id || v.id.endsWith(`-${id}`)) : undefined);

export interface Views {
  views: View[];
  loading: boolean;
  /** Saves a view, a new one when it has no id, and returns it as kept. */
  save: (view: Omit<View, 'id'> & { id?: string }) => Promise<View>;
  remove: (view: View) => Promise<void>;
  /** Moves a view to the Team, or back to this person. Null for someone without a Team space. */
  share: ((view: View, shared: boolean) => Promise<View>) | null;
}

/** The saved views, in the cache. */
export const VIEWS_KEY = 'views';

export function useViews(): Views {
  const client = useApi();
  const { card, server, loading } = useSession();
  const spaces = useMemo(() => spacesOf(card), [card]);
  const mine = useAsync(spaces ? VIEWS_KEY : null, (signal) => readAccount(client, spaces!, server.key, signal));
  const here = useSyncExternalStore(subscribe, readKept);
  const views = useMemo(() => (spaces ? (mine.data ?? []) : here.filter((v) => v.server === server.key)), [spaces, mine.data, here, server.key]);

  return useMemo(() => {
    if (!spaces) {
      return {
        views,
        loading,
        share: null,
        save: async (view) => {
          const next: Kept = { ...view, id: view.id ?? newId(), server: server.key };
          const all = readKept();
          keep(all.some((v) => v.id === next.id) ? all.map((v) => (v.id === next.id ? next : v)) : [...all, next]);
          return next;
        },
        remove: async (view) => keep(readKept().filter((v) => v.id !== view.id)),
      };
    }
    const show = (next: View[]) => updateCache(VIEWS_KEY, [...next].sort((a, b) => a.name.localeCompare(b.name)));
    const spaceOf = (view: Pick<View, 'shared'>) => {
      const space = (view.shared && spaces.team) || spaces.me;
      if (!space) throw new Error('Go back to your own view to keep this for yourself.');
      return space;
    };
    const save: Views['save'] = async (view) => {
      const at = spaceOf(view);
      const next: View = { ...view, id: view.id ?? at.ids + newId() };
      await write(client, at.layer, next);
      show([...views.filter((v) => v.id !== next.id), next]);
      return next;
    };
    const drop = (view: View) => client.forgetMine(spaceOf(view).layer, [{ subject: entityOf(view.id) }]);
    return {
      views,
      loading: loading || mine.loading,
      save,
      remove: async (view) => {
        await drop(view);
        show(views.filter((v) => v.id !== view.id));
      },
      share: spaces.team && spaces.me
        ? async (view, shared) => {
            const next: View = { ...view, shared, id: (shared ? spaces.team! : spaces.me!).ids + newId() };
            await write(client, spaceOf(next).layer, next);
            await drop(view);
            show([...views.filter((v) => v.id !== view.id), next]);
            return next;
          }
        : null,
    };
  }, [client, spaces, views, server.key, loading, mine.loading]);
}
