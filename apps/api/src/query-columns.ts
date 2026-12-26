/**
 * What a table needs from a query (CONTRACTS §6 "Columns and sorting"): the values behind each
 * column for the page's rows, and an order over the whole result.
 */
import { z } from 'zod';
import type { Frag, Tx } from './db.js';
import { entityRefs, type EntityRef } from './entities.js';
import { foldEdgeGroups, foldFacts, standing, UNATTRIBUTED_TRUST, type Dir, type FoldedRow } from './fold.js';
import { edgeCountsOver, foldedOver, isNumeric, sortValue } from './query-set.js';
import { isEdge, type Predicate, type Vocab } from './vocab.js';

export const MAX_COLUMNS = 20;
/** Edges returned per cell; `n` carries the total. */
export const CELL_EDGES = 3;
/** Above this many claims behind one row's column, its page of edges is picked before folding. */
const HUB_EDGES = 200;

export const columnSchema = z.object({ predicate: z.string().min(1), dir: z.enum(['out', 'in']).default('out') }).strict();
export const sortSchema = z
  .object({ predicate: z.string().min(1), dir: z.enum(['out', 'in']).default('out'), order: z.enum(['asc', 'desc']).default('asc') })
  .strict();

export interface Column {
  p: Predicate;
  dir: Dir;
}
export interface Sort extends Column {
  order: 'asc' | 'desc';
}
/** The last row's sort value (null once past the rows that have one) and id. */
export interface SortKey {
  v: string | null;
  id: string;
}

export interface CellItem {
  value?: unknown;
  entity?: EntityRef;
  from?: string;
  to?: string;
  source: string;
  /** The private layer it is in; left out for what is shared. */
  layer?: string;
}
/** `n` is present when the cell has more items than it carries. */
export interface Cell {
  items: CellItem[];
  n?: number;
}

const privateLayer = (r: FoldedRow) => (/^(user|team|firm)\//.test(r.layer_id) ? { layer: r.layer_id } : {});

export const columnKey = (c: { p: Predicate; dir: Dir }) => (c.dir === 'in' ? `in:${c.p.id}` : c.p.id);

export const isSortKey = (v: unknown): v is SortKey => {
  const k = v as SortKey | null;
  return typeof k === 'object' && k !== null && typeof k.id === 'string' && (k.v === null || typeof k.v === 'string');
};

/** The predicate a column or sort names, or why it cannot apply to `find`. */
export function planColumn(vocab: Vocab, find: string, spec: { predicate: string; dir: Dir }): Column | string {
  const p = vocab.predicates.get(spec.predicate);
  if (!p) return `unknown predicate ${JSON.stringify(spec.predicate)}`;
  if (spec.dir === 'in' && !isEdge(p)) return `${p.id} is an attribute; it has no dir in`;
  const fits = spec.dir === 'out' ? p.subject_kinds.includes(find) : p.object_kind === find || p.object_kind === '*';
  return fits ? { p, dir: spec.dir } : `${p.id} (dir ${spec.dir}) does not apply to kind ${find}`;
}


/**
 * CTE body `sorted(id, v)`: each entity's value to sort by. An attribute sorts by its folded value
 * (numbers as numbers, text without case), an edge predicate by how many edges the entity has.
 */
export function sortCte(tx: Tx, s: Sort): Frag {
  if (isEdge(s.p)) {
    const [anchor, other] = s.dir === 'out' ? [tx`c.subject`, tx`c.object_id`] : [tx`c.object_id`, tx`c.subject`];
    return tx`sorted(id, v) as materialized (
      select coalesce(a.root, ${anchor}), count(distinct (coalesce(o.root, ${other}), rebox_episode(c.object_id, c.value)))::numeric
      from claim c
      left join entity_merge a on a.member = ${anchor}
      left join entity_merge o on o.member = ${other}
      where c.predicate collate "C" = ${s.p.id} and c.object_id is not null and not c.retract
        and exists (select 1 from entity oe where oe.id = coalesce(o.root, ${other}))
      group by 1)`;
  }
  const v = sortValue(tx, s.p);
  return tx`sorted(id, v) as materialized (
    select id, v from (
      select distinct on (id) id, v, retract from (
        select coalesce(a.root, c.subject) as id, ${v} as v, c.retract, l.scope, coalesce(wk.trust, ${UNATTRIBUTED_TRUST}::real) as trust,
               c.updated_at, a.root is null as direct, c.id as claim_id
        from claim c join layer l on l.id = c.layer_id
        left join worker wk on wk.id = c.worker_id
        left join entity_merge a on a.member = c.subject
        where c.predicate = ${s.p.id} and c.object_id is null and ${standing(tx)}
      ) x
      order by id, scope desc, trust desc, updated_at desc, direct desc, claim_id desc
    ) w where not retract)`;
}

/** The same, for the entities in the CTE `set` alone. */
export function sortOverCte(tx: Tx, s: Sort, set: string): Frag {
  if (isEdge(s.p)) return tx`sorted(id, v) as materialized ${edgeCountsOver(tx, set, s.p, s.dir)}`;
  return tx`sorted(id, v) as materialized (select c.id, ${sortValue(tx, s.p)} from ${foldedOver(tx, set, s.p, 'out', { single: true })} c)`;
}

export const sortsByNumber = (s: Sort) => isEdge(s.p) || isNumeric(s.p);

export interface SortBy {
  order: 'asc' | 'desc';
  numeric: boolean;
}

/** Entities without a value come last in either order. */
export const sortOrder = (tx: Tx, s: SortBy) => (s.order === 'asc' ? tx`(s.v is null), s.v asc, s.id` : tx`(s.v is null), s.v desc, s.id`);

export function sortAfter(tx: Tx, s: SortBy, after: SortKey | null): Frag {
  if (!after) return tx``;
  if (after.v === null) return tx`and s.v is null and s.id > ${after.id}`;
  const v = s.numeric ? tx`${after.v}::text::numeric` : tx`${after.v}::text`;
  return s.order === 'asc'
    ? tx`and (s.v is null or s.v > ${v} or (s.v = ${v} and s.id > ${after.id}))`
    : tx`and (s.v is null or s.v < ${v} or (s.v = ${v} and s.id > ${after.id}))`;
}

const day = (d: Date | null) => (d ? d.toISOString() : undefined);

/** Current edges first, then the most recent. */
const byRecency = (a: FoldedRow, b: FoldedRow) =>
  Number(a.valid_to !== null) - Number(b.valid_to !== null) || (b.valid_from?.getTime() ?? 0) - (a.valid_from?.getTime() ?? 0);

/** Cells per row id: `{[column key]: Cell}`, without the empty ones. */
export async function readCells(tx: Tx, ids: readonly string[], columns: readonly Column[]): Promise<Map<string, Record<string, Cell>>> {
  const cells = new Map<string, Record<string, Cell>>(ids.map((id) => [id, {}]));
  if (ids.length === 0 || columns.length === 0) return cells;
  const attrs = columns.filter((c) => !isEdge(c.p)).map((c) => c.p.id);
  if (attrs.length) {
    for (const r of await foldFacts(tx, { roots: ids, dir: 'out', attributesOnly: true, predicates: attrs })) {
      const row = cells.get(r.root)!;
      (row[r.predicate] ??= { items: [] }).items.push({ value: r.value, source: r.source, ...privateLayer(r) });
    }
  }
  const edges: { key: string; root: string; rows: FoldedRow[]; n: number }[] = [];
  for (const dir of ['out', 'in'] as const) {
    const predicates = columns.filter((c) => isEdge(c.p) && c.dir === dir).map((c) => c.p.id);
    if (!predicates.length) continue;
    const hubs = await hubRoots(tx, ids, dir, predicates);
    const rest = ids.filter((id) => !hubs.has(id));
    const by = new Map<string, FoldedRow[]>();
    for (const r of await foldFacts(tx, { roots: rest, dir, edgesOnly: true, predicates })) {
      const k = `${r.root}|${r.predicate}`;
      by.set(k, [...(by.get(k) ?? []), r]);
    }
    const key = (p: string) => (dir === 'in' ? `in:${p}` : p);
    for (const rows of by.values()) {
      edges.push({ key: key(rows[0]!.predicate), root: rows[0]!.root, n: rows.length, rows: rows.sort(byRecency).slice(0, CELL_EDGES) });
    }
    for (const root of hubs) {
      const g = await foldEdgeGroups(tx, { root, dir, predicates, perPredicate: CELL_EDGES });
      for (const [p, n] of Object.entries(g.counts)) edges.push({ key: key(p), root, n, rows: g.rows.filter((r) => r.predicate === p) });
    }
  }
  const refs = await entityRefs(tx, edges.flatMap((e) => e.rows.map((r) => r.other!)));
  for (const e of edges) {
    const items = e.rows.flatMap((r): CellItem[] => {
      const entity = refs.get(r.other!);
      if (!entity) return [];
      const from = day(r.valid_from);
      const to = day(r.valid_to);
      return [{ entity, source: r.source, ...privateLayer(r), ...(r.value ? { value: r.value } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) }];
    });
    cells.get(e.root)![e.key] = e.n > items.length ? { items, n: e.n } : { items };
  }
  return cells;
}

async function hubRoots(tx: Tx, ids: readonly string[], dir: Dir, predicates: string[]): Promise<Set<string>> {
  const anchor = dir === 'out' ? tx`c.subject` : tx`c.object_id`;
  const rows = await tx<{ id: string }[]>`
    with grp(root, member) as (
      select id, id from unnest(${[...ids]}::text[]) as t(id)
      union all
      select cn.root, cn.member from entity_merge cn where cn.root = any(${[...ids]}::text[])
    )
    select g.root as id
    from grp g cross join lateral (
      select 1 from claim c where ${anchor} = g.member and c.predicate = any(${predicates}::text[]) and c.object_id is not null limit ${HUB_EDGES + 1}
    ) x
    group by g.root having count(*) > ${HUB_EDGES}`;
  return new Set(rows.map((r) => r.id));
}
