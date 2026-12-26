/** A kind as a table: which fields it can show, which it shows first, and its rows from the query API. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Cell, ColumnRef, EntityRef, Predicate, Query, QueryRow } from '../api';
import { isNumeric, type CellType, type DataColumn, type DataRow, type Records, type TableSort } from '../ui';
import { spaceOfLayer, type PrivateSpace } from './audience';
import { YEARLIKE, valueText } from './format';
import { KEY_ATTRS, incomingLabel, labelOf } from './facts';
import { onClear, useApi } from './hooks';
import { stateToQuery, type Row } from './queryState';

export interface Field {
  /** The predicate, `in:<predicate>` for links that point at the entry, or `crm:<name>` for what a team keeps. */
  key: string;
  ref: ColumnRef;
  /** Unset for what a team keeps (src/crm/table.tsx). */
  predicate?: Predicate;
  label: string;
  type: CellType;
  column?: Partial<DataColumn>;
  /** The cell's value, where its type does not say how to read it. */
  read?: (cell: Cell) => unknown;
}

export const MAX_FIELDS = 20;
const SHOWN = 8;
const PAGE = 100;
/** Rows read again at once when something changed. */
const MOST_AGAIN = 1000;
/** Pictures show in the first column; the rest are not readable in a cell. */
const isShown = (p: Predicate) => p.id !== 'name' && p.id !== 'avatar' && !p.meta.private && !p.meta.hidden && (p.meta.value_type as string) !== 'json';

const typeOf = (p: Predicate): CellType => {
  if (p.object_kind) return 'record';
  if (p.meta.format) return p.meta.format;
  const t = p.meta.value_type;
  return t === 'int' || t === 'number' ? 'number' : t === 'url' ? 'url' : t === 'date' ? 'date' : t === 'bool' ? 'checkbox' : p.id === 'domain' ? 'url' : 'text';
};

/** A field as a column, read from either end of a link. */
export function fieldOf(p: Predicate, dir: 'in' | 'out', byId: ReadonlyMap<string, Predicate>): Field {
  return dir === 'out'
    ? { key: p.id, ref: { predicate: p.id }, predicate: p, label: labelOf(p.id, byId), type: typeOf(p) }
    : { key: `in:${p.id}`, ref: { predicate: p.id, dir: 'in' }, predicate: p, label: incomingLabel(p.id, byId), type: 'record' };
}

/** Every field a table of `kind` can show, the ones worth reading first. */
export function fieldsFor(preds: Predicate[], kind: string): Field[] {
  const byId = new Map(preds.map((p) => [p.id, p]));
  const fields: Field[] = [];
  for (const p of preds) {
    if (!isShown(p)) continue;
    if (p.subject_kinds.includes(kind)) fields.push(fieldOf(p, 'out', byId));
    if (p.object_kind === kind) fields.push(fieldOf(p, 'in', byId));
  }
  return fields.sort((a, b) => weight(a) - weight(b) || a.label.localeCompare(b.label));
}

/** Short words about the entry, then what it is tied to, then numbers, then addresses and ids. */
function weight(f: Field): number {
  if (!f.predicate) return 1;
  if (f.key === 'description' || f.key === 'headline') return 0;
  if (f.predicate.meta.identity) return f.key === 'domain' ? 5 : 7;
  if (f.type === 'record') return f.key.startsWith('in:') ? 3 : 2;
  if (isNumeric(f.type) || f.type === 'date') return 4;
  if (f.type === 'url' || f.type === 'email' || f.type === 'phone') return 6;
  return (KEY_ATTRS as readonly string[]).includes(f.key) ? 1.5 : 1;
}

/** The fields a table opens with: the first few that these rows have something in. */
export function defaultKeys(fields: Field[], rows: QueryRow[], order: TableSort): string[] {
  const filled = (f: Field) => rows.filter((r) => r.cells?.[f.key]).length;
  const enough = Math.max(1, rows.length * 0.1);
  const size = order.id;
  const good = fields.filter((f) => filled(f) >= enough || f.key === size);
  // What the table is ordered by sits next to the description, where it can be seen.
  const lead = good.filter((f) => weight(f) === 0);
  return [...lead, ...good.filter((f) => f.key === size), ...good.filter((f) => !lead.includes(f) && f.key !== size)].slice(0, SHOWN).map((f) => f.key);
}

/** Biggest first when the kind has a size to go by (not a year), else by name. */
export function defaultSort(fields: Field[]): TableSort {
  const size = fields.find((f) => (f.type === 'number' || f.type === 'currency') && f.predicate?.meta.filterable && !YEARLIKE.test(f.key));
  return size ? { id: size.key, order: 'desc' } : { id: 'name', order: 'asc' };
}

function cellValue(field: Field, cell: Cell | undefined): unknown {
  if (!cell?.items.length) return undefined;
  if (field.read) return field.read(cell);
  if (field.type === 'record') {
    const items = cell.items.flatMap((i): EntityRef[] => (i.entity ? [i.entity] : []));
    return { items, more: cell.n ? cell.n - items.length : undefined } satisfies Records;
  }
  const values = cell.items.map((i) => i.value);
  return field.type === 'text' ? values.map(valueText).join(', ') : values[0];
}

/** A cell is private when nothing in it is known to everyone. */
function cellSpace(field: Field, cell: Cell | undefined): PrivateSpace | null {
  if (!cell?.items.length) return null;
  if ('crm' in field.ref) return field.ref.space === 'me' ? 'me' : 'team';
  const spaces = cell.items.map((i) => (i.layer ? spaceOfLayer(i.layer) : null));
  return spaces.every(Boolean) ? spaces[0]! : null;
}

export const toRow = (fields: Field[], r: QueryRow): DataRow => ({
  id: r.id,
  entity: r,
  values: Object.fromEntries(fields.map((f) => [f.key, cellValue(f, r.cells?.[f.key])])),
  spaces: Object.fromEntries(
    fields.flatMap((f) => {
      const space = cellSpace(f, r.cells?.[f.key]);
      return space ? [[f.key, space]] : [];
    }),
  ),
});

export const toColumn = (f: Field, width?: number): DataColumn => ({
  id: f.key,
  label: f.label,
  ...('crm' in f.ref ? { space: f.ref.space === 'me' ? ('me' as const) : ('team' as const) } : {}),
  type: f.type,
  plain: YEARLIKE.test(f.key),
  currency: f.predicate?.meta.currency,
  ...f.column,
  width: width ?? f.column?.width ?? (f.key === 'description' || f.key === 'headline' ? 300 : f.type === 'record' ? 200 : isNumeric(f.type) ? 120 : 150),
});

export function tableQuery(kind: string, filters: Row[], fields: Field[], sort: TableSort, preds: ReadonlyMap<string, Predicate>): Query {
  const by = fields.find((f) => f.key === sort.id)?.ref ?? { predicate: sort.id.replace(/^in:/, ''), dir: sort.id.startsWith('in:') ? 'in' : 'out' };
  return {
    ...stateToQuery({ find: kind, rows: filters }, preds, PAGE),
    columns: fields.slice(0, MAX_FIELDS).map((f) => f.ref),
    sort: { ...('crm' in by ? by : { dir: 'out' as const, ...by }), order: sort.order },
  };
}

export interface Rows {
  rows: QueryRow[];
  count: number | undefined;
  loading: boolean;
  error: Error | undefined;
  hasMore: boolean;
  loadMore: () => void;
}

const cached = new Map<string, { rows: QueryRow[]; next: string | null; count?: number }>();
/** Rows read before a change may be wrong: the next visit asks again. */
export const clearTableCache = () => cached.clear();
const stale = { times: 0, listeners: new Set<() => void>() };
/** The same, and what is on screen loads again now. */
export function reloadTables() {
  clearTableCache();
  stale.times++;
  stale.listeners.forEach((l) => l());
}
onClear(reloadTables);
const onStale = (listener: () => void) => {
  stale.listeners.add(listener);
  return () => void stale.listeners.delete(listener);
};

/** The rows of a query, more as asked for. While a new query loads, the old rows stay. */
export function useRows(query: Query | null): Rows {
  const client = useApi();
  const key = query && JSON.stringify([client.base, query]);
  const [state, setState] = useState<{ key: string | null; rows: QueryRow[]; next: string | null; count?: number; loading: boolean; error?: Error }>(() => {
    const hit = key ? cached.get(key) : undefined;
    return hit ? { key, ...hit, loading: false } : { key: null, rows: [], next: null, loading: true };
  });
  const more = useRef(false);
  const held = useRef(0);
  held.current = state.key === key ? state.rows.length : 0;
  const reloads = useSyncExternalStore(onStale, () => stale.times);

  useEffect(() => {
    if (!key || !query) return;
    more.current = false;
    const hit = cached.get(key);
    if (hit) setState({ key, ...hit, loading: false });
    else setState((s) => ({ ...s, loading: true, error: undefined }));
    const ctl = new AbortController();
    client.query({ ...query, count: true }, { signal: ctl.signal }).then(
      async (first) => {
        // What was already read down the page stays on it when it is read again.
        const want = hit ? 0 : Math.min(held.current, MOST_AGAIN);
        let r = first;
        while (r.next && r.results.length < want && !ctl.signal.aborted) {
          const next = await client.query({ ...query, cursor: r.next }, { signal: ctl.signal }).catch(() => null);
          if (!next) break;
          const known = new Set(r.results.map((x) => x.id));
          r = { ...r, results: [...r.results, ...next.results.filter((x) => !known.has(x.id))], next: next.next };
        }
        if (ctl.signal.aborted) return;
        // Coming back to a table keeps the pages already read, unless there is only one left.
        const page = hit && r.next && hit.rows.length > r.results.length ? hit : { rows: r.results, next: r.next, count: r.count };
        cached.set(key, page);
        setState({ key, ...page, loading: false });
      },
      (error: Error) => !ctl.signal.aborted && setState({ key, rows: [], next: null, loading: false, error }),
    );
    return () => ctl.abort();
  }, [key, client, reloads]);

  const loadMore = useCallback(() => {
    if (!key || !query || !state.next || more.current || state.key !== key) return;
    more.current = true;
    setState((s) => ({ ...s, loading: true }));
    client.query({ ...query, cursor: state.next }).then(
      (r) => {
        setState((s) => {
          if (s.key !== key) return s;
          const known = new Set(s.rows.map((x) => x.id));
          const page = { rows: [...s.rows, ...r.results.filter((x) => !known.has(x.id))], next: r.next, count: s.count };
          cached.set(key, page);
          return { key, ...page, loading: false };
        });
        more.current = false;
      },
      (error: Error) => {
        more.current = false;
        setState((s) => (s.key === key ? { ...s, loading: false, next: null, error } : s));
      },
    );
  }, [client, query, key, state.next, state.key]);

  return { rows: state.rows, count: state.count, loading: state.loading, error: state.error, hasMore: state.next !== null && state.key === key, loadMore };
}
