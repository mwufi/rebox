/**
 * Query compiler (CONTRACTS §6 "Query"). Compiles a filter list into ONE SQL statement:
 *   entity of kind `find`, un-merged, AND of `exists` subqueries over `claim`.
 * Filters match only *effective* facts: each subquery requires the matched claim to be the fold
 * winner for its key (no visible claim in a narrower scope, or newer in the same scope, for the
 * same subject group + predicate + key) and not retracted. Claims on merged-away entities count
 * for their merge target. Each filter also yields a `reasons` string for result rows.
 */
import { z } from 'zod';
import type { Frag, Tx } from './db.js';
import { decodeCursor, encodeCursor, isIdCursor } from './cursor.js';
import { isIsoDate, isoToMs } from './dates.js';
import { canonicalIds, entityRefs, mergedFrom, type EntityRef } from './entities.js';
import { validation, type ErrorDetail } from './errors.js';
import {
  crmCells,
  crmColumnSchema,
  crmFilterSchema,
  crmNames,
  crmReason,
  crmSet,
  crmSortCte,
  crmSortSchema,
  type CrmColumn,
  type CrmFilter,
  type CrmNames,
  type CrmSort,
} from './crm/query.js';
import {
  MAX_COLUMNS,
  columnSchema,
  isSortKey,
  planColumn,
  readCells,
  sortAfter,
  sortCte,
  sortOrder,
  sortSchema,
  sortsByNumber,
  type Cell,
  type Column,
  type Sort,
  type SortKey,
} from './query-columns.js';
import { likeEscape, privateVisibleLayers } from './sqlfrag.js';
import { isEdge, type Predicate, type Vocab } from './vocab.js';

export const MAX_FILTERS = 10;
export const MAX_LIMIT = 200;
/** `count` stops here. */
export const MAX_COUNT = 10_000;

const scalar = z.union([z.string(), z.number(), z.boolean()]);
const isoDate = z.string().refine(isIsoDate, 'must be an ISO date or timestamp');

const nameFilter = z.object({ name: z.string().trim().min(1).max(200) }).strict();
const edgeFilter = z
  .object({
    edge: z
      .object({
        predicate: z.string().min(1),
        dir: z.enum(['out', 'in']).default('out'),
        to: z.string().min(1).nullish(),
        during: z.object({ from: isoDate.nullish(), to: isoDate.nullish() }).strict().nullish(),
      })
      .strict(),
  })
  .strict();
const attrFilter = z
  .object({
    attr: z
      .object({
        predicate: z.string().min(1),
        eq: scalar.optional(),
        gte: z.union([z.string(), z.number()]).optional(),
        lte: z.union([z.string(), z.number()]).optional(),
        contains: z.string().min(1).optional(),
      })
      .strict()
      .refine((a) => a.eq !== undefined || a.gte !== undefined || a.lte !== undefined || a.contains !== undefined, {
        message: 'attr needs at least one of eq, gte, lte, contains',
      }),
  })
  .strict();
const filterSchema = z.union([nameFilter, edgeFilter, attrFilter, crmFilterSchema]);

export const querySchema = z
  .object({
    find: z.string().min(1),
    where: z.array(z.unknown()).max(MAX_FILTERS).default([]),
    limit: z.number().int().min(1).max(MAX_LIMIT).default(50),
    cursor: z.string().nullish(),
    columns: z.array(z.union([columnSchema, crmColumnSchema])).max(MAX_COLUMNS).default([]),
    sort: z.union([sortSchema, crmSortSchema]).nullish(),
    count: z.boolean().default(false),
  })
  .strict();

type NameFilter = z.infer<typeof nameFilter>;
type EdgeFilter = z.infer<typeof edgeFilter>['edge'];
type AttrFilter = z.infer<typeof attrFilter>['attr'];

export type CompiledFilter =
  | { type: 'name'; text: string }
  /** `targets`: `f.to` with everything merged into the same entity, filled in when the query runs. */
  | { type: 'edge'; p: Predicate; f: EdgeFilter; targets?: string[] }
  | { type: 'attr'; p: Predicate; f: AttrFilter }
  | { type: 'crm'; f: CrmFilter };
type ClaimFilter = Exclude<CompiledFilter, { type: 'crm' }>;

export interface QueryPlan {
  find: string;
  filters: CompiledFilter[];
  limit: number;
  after: string | null;
  columns: Column[];
  crmColumns: CrmColumn[];
  sort: Sort | CrmSort | null;
  sortAfter: SortKey | null;
  count: boolean;
}

export interface QueryResult {
  results: (EntityRef & { reasons: string[]; cells?: Record<string, Cell> })[];
  next: string | null;
  /** With `count`: how many match, up to MAX_COUNT. */
  count?: number;
}

function zodMessage(err: z.ZodError): string {
  return err.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');
}

const isNumeric = (p: Predicate) => p.meta.value_type === 'int' || p.meta.value_type === 'number';

/** Validates the request against the vocabulary and returns a plan, or throws 400. */
export function planQuery(body: unknown, vocab: Vocab): QueryPlan {
  const parsed = querySchema.safeParse(body);
  if (!parsed.success) throw validation([{ index: -1, message: zodMessage(parsed.error) }]);
  const q = parsed.data;
  const details: ErrorDetail[] = [];
  if (!vocab.kinds.has(q.find)) details.push({ index: -1, message: `unknown kind ${JSON.stringify(q.find)}` });

  const filters: CompiledFilter[] = [];
  q.where.forEach((raw, index) => {
    const r = filterSchema.safeParse(raw);
    if (!r.success) {
      details.push({ index, message: `filter must be one of {name}, {edge}, {attr}, {crm}: ${zodMessage(r.error)}` });
      return;
    }
    const f = r.data;
    if ('crm' in f) {
      filters.push({ type: 'crm', f: f.crm });
      return;
    }
    if ('name' in f) {
      filters.push({ type: 'name', text: (f as NameFilter).name });
      return;
    }
    const spec = 'edge' in f ? f.edge : f.attr;
    const p = vocab.predicates.get(spec.predicate);
    const fail = (message: string) => details.push({ index, message });
    if (!p) return fail(`unknown predicate ${JSON.stringify(spec.predicate)}`);
    if (!p.meta.filterable) return fail(`predicate ${p.id} is not filterable`);
    if ('edge' in f) {
      if (!isEdge(p)) return fail(`${p.id} is an attribute; use {attr}`);
      const kindOk = f.edge.dir === 'out' ? p.subject_kinds.includes(q.find) : p.object_kind === q.find || p.object_kind === '*';
      if (!kindOk) return fail(`${p.id} (dir ${f.edge.dir}) cannot apply to kind ${q.find}`);
      const d = f.edge.during;
      if (d?.from && d.to && isoToMs(d.from) > isoToMs(d.to)) return fail('during.from must not be after during.to');
      filters.push({ type: 'edge', p, f: f.edge });
    } else {
      if (isEdge(p)) return fail(`${p.id} is an edge; use {edge}`);
      if (!p.subject_kinds.includes(q.find)) return fail(`${p.id} does not apply to kind ${q.find}`);
      const a = f.attr;
      if (isNumeric(p)) {
        for (const op of ['eq', 'gte', 'lte'] as const) {
          if (a[op] !== undefined && typeof a[op] !== 'number') return fail(`${p.id}.${op} must be a number`);
        }
        if (a.contains !== undefined) return fail(`contains is only for text predicates`);
      } else if (p.meta.value_type === 'bool') {
        if (a.gte !== undefined || a.lte !== undefined || a.contains !== undefined) return fail(`${p.id} supports eq only`);
        if (a.eq !== undefined && typeof a.eq !== 'boolean') return fail(`${p.id}.eq must be a boolean`);
      } else {
        for (const op of ['eq', 'gte', 'lte'] as const) {
          if (a[op] !== undefined && typeof a[op] !== 'string') return fail(`${p.id}.${op} must be a string`);
        }
      }
      filters.push({ type: 'attr', p, f: a });
    }
  });
  const column = (spec: { predicate: string; dir: 'out' | 'in' }): Column[] => {
    const c = planColumn(vocab, q.find, spec);
    if (typeof c !== 'string') return [c];
    details.push({ index: -1, message: c });
    return [];
  };
  const columns = q.columns.flatMap((c) => ('crm' in c ? [] : column(c)));
  const crmColumns = q.columns.flatMap((c) => ('crm' in c ? [c] : []));
  const by = q.sort;
  const sort = !by ? null : 'crm' in by ? by : (column(by).map((c) => ({ ...c, order: by.order }))[0] ?? null);
  if (details.length) throw validation(details);
  return {
    find: q.find,
    filters,
    limit: q.limit,
    after: sort ? null : (decodeCursor(q.cursor, isIdCursor)?.id ?? null),
    columns,
    crmColumns,
    sort,
    sortAfter: sort ? decodeCursor(q.cursor, isSortKey) : null,
    count: q.count,
  };
}

// ── SQL generation ──────────────────────────────────────────────────────────────────────────

/** Canonical (merge-followed) id of an entity id expression, from the stored merge map. */
const canonOf = (tx: Tx, expr: Frag) =>
  tx`coalesce((select cn.root from entity_merge cn where cn.member = ${expr}), ${expr})`;

/**
 * The un-merged entity `id` leads to plus everything merged into it. Looked up before the query is
 * built: inside it, under row security, Postgres would scan the whole merge map for them.
 */
async function mergeGroup(tx: Tx, id: string): Promise<string[]> {
  const root = (await canonicalIds(tx, [id])).get(id) ?? id;
  return [root, ...(await mergedFrom(tx, root))];
}

/** Date-only upper bounds cover the whole day. */
function upperBound(to: string): { op: 'lt' | 'le'; at: string } {
  if (to.length !== 10) return { op: 'le', at: to };
  const d = new Date(`${to}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return { op: 'lt', at: d.toISOString() };
}

/**
 * `from ... where ...` for one filter, anchored on `anchorExpr` (an un-merged entity id).
 * Reads from anchoredClaims, so claims on merged-away entities count for their target and the
 * anchor test is a plain equality (index-friendly). The anti-join on c2 is the fold expressed
 * per row: c must be the winner for its fold key, and not retracted.
 */
function filterSource(tx: Tx, cf: ClaimFilter, anchorExpr: Frag) {
  const dir = cf.type === 'edge' ? cf.f.dir : 'out';
  const predicate = cf.type === 'name' ? 'name' : cf.p.id;

  let sameKey = tx``;
  if (cf.type === 'edge') sameKey = tx`and ${canonOf(tx, tx`c2.other`)} = ${canonOf(tx, tx`c.other`)}`;
  else if (cf.type === 'attr' && cf.p.cardinality === 'many') sameKey = tx`and c2.value = c.value`;

  return tx`
    from ${anchoredClaims(tx, dir)} c join layer l on l.id = c.layer_id
    where c.anchor = ${anchorExpr} and c.predicate = ${predicate} and not c.retract
      and ${matchCondition(tx, cf)}
      and not exists (
        select 1 from ${anchoredClaims(tx, dir)} c2 join layer l2 on l2.id = c2.layer_id
        where c2.anchor = c.anchor and c2.predicate = c.predicate ${sameKey}
          and (l2.scope, c2.updated_at, c2.direct, c2.id) > (l.scope, c.updated_at, c.direct, c.id)
      )`;
}

/**
 * Visible claims with `anchor` = the entity the claim is about in direction `dir` (subject for
 * out, object for in) and `other` = the raw other side. Claims on merged-away entities appear a
 * second time anchored on their canonical target (`direct` = 0; the fold prefers direct claims on
 * ties, matching fold.ts).
 */
export function anchoredClaims(tx: Tx, dir: 'out' | 'in') {
  const cols = tx`c.id, c.layer_id, c.predicate, c.value, c.value_text, c.valid_from, c.valid_to, c.retract, c.updated_at`;
  return dir === 'out'
    ? tx`(select ${cols}, c.subject as anchor, c.object_id as other, 1 as direct from claim c
          union all
          select ${cols}, cn.root as anchor, c.object_id as other, 0 as direct
          from entity_merge cn join claim c on c.subject = cn.member)`
    : tx`(select ${cols}, c.object_id as anchor, c.subject as other, 1 as direct from claim c
          union all
          select ${cols}, cn.root as anchor, c.subject as other, 0 as direct
          from entity_merge cn join claim c on c.object_id = cn.member)`;
}

/** The filter's own predicate on the claim `c` (value / other side / validity). */
function matchCondition(tx: Tx, cf: ClaimFilter) {
  if (cf.type === 'name') {
    // CONTRACTS §2a: compare values through value_text, never value #>> '{}'.
    return tx`c.value_text ilike ${likePattern(cf.text)}`;
  }
  if (cf.type === 'edge') {
    const { during } = cf.f;
    // The other side must be visible (RLS on entity), as in the fold.
    // Equivalent to `exists (entity where id = canonical(c.other))`: a merge row is only visible
    // when its root is, so this is either a merge-map hit or a visible entity. Written as two
    // probes so each is a primary-key lookup instead of a hash join over every entity.
    const parts = [
      tx`c.other is not null`,
      tx`(exists (select 1 from entity_merge cn where cn.member = c.other) or exists (select 1 from entity oe where oe.id = c.other))`,
    ];
    if (cf.targets) parts.push(tx`c.other = any(${cf.targets}::text[])`);
    if (during?.to) {
      const ub = upperBound(during.to);
      parts.push(
        ub.op === 'lt'
          ? tx`(c.valid_from is null or c.valid_from < ${ub.at}::timestamptz)`
          : tx`(c.valid_from is null or c.valid_from <= ${ub.at}::timestamptz)`,
      );
    }
    if (during?.from) parts.push(tx`(c.valid_to is null or c.valid_to >= ${during.from}::timestamptz)`);
    return parts.reduce((acc, part) => tx`${acc} and ${part}`);
  }
  return attrCondition(tx, cf.p, cf.f);
}

const likePattern = (text: string) => '%' + likeEscape(text) + '%';

/**
 * Text form of a scalar exactly as Postgres renders `value #>> '{}'` (= value_text) for values the
 * writer stored: strings verbatim, numbers and booleans as JSON.
 */
const scalarText = (v: string | number | boolean): string => (typeof v === 'string' ? v : JSON.stringify(v));

/**
 * Attribute comparisons, all through `c.value_text` (CONTRACTS §2a). eq / gte / lte compare
 * scalar values (texteq / text_ge / text_le are leakproof, so claim_value_text_idx serves them
 * under RLS); numeric bounds compare numerically. Array values are matched by `contains` only
 * (their value_text is JSON text), since element-wise matching cannot use an index under RLS.
 */
function attrCondition(tx: Tx, p: Predicate, a: AttrFilter) {
  const numeric = isNumeric(p);
  // Numeric text, or null for anything else, so a cast can never fail.
  const num = tx`(case when c.value_text ~ '^-?[0-9]+(\.[0-9]+)?([eE][-+]?[0-9]+)?$' then c.value_text::numeric end)`;
  const parts: Frag[] = [];
  if (a.eq !== undefined) parts.push(tx`c.value_text = ${scalarText(a.eq)}`);
  for (const [op, bound] of [['>=', a.gte], ['<=', a.lte]] as const) {
    if (bound === undefined) continue;
    const opSql = op === '>=' ? tx`>=` : tx`<=`;
    parts.push(
      numeric
        ? tx`${num} ${opSql} ${bound}::numeric`
        : tx`(left(c.value_text, 1) <> '[' and c.value_text ${opSql} ${String(bound)}::text)`,
    );
  }
  if (a.contains !== undefined) parts.push(tx`c.value_text ilike ${likePattern(a.contains)}`);
  return parts.reduce((acc, part) => tx`${acc} and ${part}`);
}

/**
 * Canonical ids of entities that have at least one visible claim the filter could match: a
 * superset of the filter's results, read straight from an index (claim_value_text_idx for
 * attributes, claim_in_idx / claim_out_idx for edges). The per-row fold check in
 * filterSource decides whether the matching claim is effective and its other side visible.
 */
function claimCandidates(tx: Tx, cf: Exclude<ClaimFilter, { type: 'name' }>) {
  if (cf.type === 'attr') {
    return tx`(
      select coalesce(cn.root, c.subject) from claim c left join entity_merge cn on cn.member = c.subject
      where c.predicate = ${cf.p.id} and c.object_id is null and ${attrCondition(tx, cf.p, cf.f)})`;
  }
  const { during, dir } = cf.f;
  const [anchor, other] = dir === 'out' ? [tx`c.subject`, tx`c.object_id`] : [tx`c.object_id`, tx`c.subject`];
  const parts: Frag[] = [];
  // Without a target, claim_edge_predicate_idx (migration 0012) finds the edges by predicate alone.
  const samePredicate = cf.targets ? tx`c.predicate = ${cf.p.id}` : tx`c.predicate collate "C" = ${cf.p.id}`;
  if (cf.targets) parts.push(tx`and ${other} = any(${cf.targets}::text[])`);
  if (during?.to) {
    const ub = upperBound(during.to);
    parts.push(ub.op === 'lt' ? tx`and (c.valid_from is null or c.valid_from < ${ub.at}::timestamptz)` : tx`and (c.valid_from is null or c.valid_from <= ${ub.at}::timestamptz)`);
  }
  if (during?.from) parts.push(tx`and (c.valid_to is null or c.valid_to >= ${during.from}::timestamptz)`);
  return tx`(
    select coalesce(cn.root, ${anchor}) from claim c left join entity_merge cn on cn.member = ${anchor}
    where ${samePredicate} and c.object_id is not null ${parts.reduce((acc, p) => tx`${acc} ${p}`, tx``)})`;
}

/**
 * Entities whose name (in any visible layer) contains `text`: public names from search_name
 * (trigram index, no RLS), private names from claim (RLS-filtered). Ids are canonical. This only
 * narrows candidates; the fold check in filterSource decides whether the *effective* name matches.
 */
function nameCandidates(tx: Tx, text: string) {
  const pattern = likePattern(text);
  return tx`(
    select coalesce(cn.root, s.entity_id) from search_name s left join entity_merge cn on cn.member = s.entity_id
    where s.name ilike ${pattern} and s.layer_id = any(rebox_visible())
    union
    select coalesce(cn.root, c.subject) from claim c left join entity_merge cn on cn.member = c.subject
    where c.layer_id = any(${privateVisibleLayers(tx)}) and c.predicate = 'name' and c.value_text ilike ${pattern})`;
}

/** Select-list expression returning the matched fact for reasons (or null). */
function reasonColumn(tx: Tx, cf: CompiledFilter) {
  if (cf.type === 'crm') return tx`null::jsonb`;
  return tx`(select jsonb_build_object(
      'value', c.value, 'other', case when c.other is null then null else ${canonOf(tx, tx`c.other`)} end,
      'from', c.valid_from, 'to', c.valid_to)
    ${filterSource(tx, cf, tx`e.id`)}
    order by c.valid_from desc nulls last, c.id desc limit 1)`;
}

interface Matched {
  value: unknown;
  other: string | null;
  from: string | null;
  to: string | null;
}

interface Row {
  id: string;
  kind: string;
  /** The value the row was sorted by, as text. */
  v: string | null;
  reasons: (Matched | null)[];
}

export async function runQuery(tx: Tx, plan: QueryPlan): Promise<QueryResult> {
  // Plan shape (S10, measured on the live graph): every filter contributes an index-driven
  // candidate set (a MATERIALIZED CTE, planned on its own). Their intersection, in id order,
  // drives a nested loop over `entity`; each row then runs the per-filter fold checks as
  // correlated subplans (`offset 0` keeps Postgres from flattening them into hash joins over
  // every claim of the predicate), so the work stops once `limit + 1` rows have matched.
  const crm = await crmNames(tx, {
    filters: plan.filters.flatMap((cf, index) => (cf.type === 'crm' ? [{ index, f: cf.f }] : [])),
    columns: plan.crmColumns,
    sort: plan.sort && 'crm' in plan.sort ? plan.sort : null,
  });
  const candidateCtes: Frag[] = [];
  const drivers: Frag[] = [];
  const filters = await Promise.all(
    plan.filters.map(async (cf) => (cf.type === 'edge' && cf.f.to ? { ...cf, targets: await mergeGroup(tx, cf.f.to) } : cf)),
  );
  const checks = filters.map((cf, i) => {
    const drive = (cand: Frag) => {
      candidateCtes.push(tx`${tx(`cand_${i}`)}(id) as materialized ${cand}`);
      drivers.push(tx`select id from ${tx(`cand_${i}`)}`);
    };
    if (cf.type === 'crm') {
      // One layer, so there is no fold to check: the set is the answer.
      const { ids, not } = crmSet(tx, cf.f, crm, canonOf);
      if (not) return tx`and e.id not in ${ids}`;
      drive(ids);
      return tx``;
    }
    drive(cf.type === 'name' ? nameCandidates(tx, cf.text) : claimCandidates(tx, cf));
    return tx`and exists (select 1 ${filterSource(tx, cf, tx`e.id`)} offset 0)`;
  });
  const reasonCols = filters.map((cf) => reasonColumn(tx, cf));
  const reasonsSql = reasonCols.length
    ? tx`jsonb_build_array(${reasonCols.reduce((acc, col) => tx`${acc}, ${col}`)})`
    : tx`'[]'::jsonb`;
  const allChecks = checks.reduce((acc, c) => tx`${acc} ${c}`, tx``);

  // `matches` is every match; `inner` is one page of them.
  const driver = drivers.length ? drivers.reduce((acc, sel) => tx`${acc} intersect ${sel}`) : null;
  const matches =
    driver === null
      ? tx`entity e where e.kind = ${plan.find} and e.merged_into is null ${allChecks}`
      : tx`(${driver}) k
          join entity e on e.id = k.id
          where e.kind = ${plan.find} and e.merged_into is null ${allChecks}`;
  let inner: Frag;
  if (plan.sort) {
    const sorted = 'crm' in plan.sort ? crmSortCte(tx, plan.sort, crm, canonOf) : { cte: sortCte(tx, plan.sort), numeric: sortsByNumber(plan.sort) };
    const by = { order: plan.sort.order, numeric: sorted.numeric };
    candidateCtes.push(sorted.cte);
    inner = tx`
      select e.id, e.kind, s.v::text as v, row_number() over (order by ${sortOrder(tx, by)}) as ord
      from (select e.id, e.kind from ${matches}) e left join sorted s on s.id = e.id
      where true ${sortAfter(tx, by, plan.sortAfter)}
      order by ord limit ${plan.limit + 1}`;
  } else if (driver === null) {
    const after = plan.after ? tx`and e.id > ${plan.after}` : tx``;
    inner = tx`
      select e.id, e.kind, null as v, 0 as ord from entity e
      where e.kind = ${plan.find} and e.merged_into is null ${after} ${allChecks}
      order by e.id
      limit ${plan.limit + 1}`;
  } else {
    const after = plan.after ? tx`where k.id > ${plan.after}` : tx``;
    inner = tx`
      select e.id, e.kind, null as v, 0 as ord
      from (select k.id from (${driver}) k ${after} order by k.id) k
      join entity e on e.id = k.id
      where e.kind = ${plan.find} and e.merged_into is null ${allChecks}
      order by k.id
      limit ${plan.limit + 1}`;
  }

  const ctes = candidateCtes.length ? tx`with ${candidateCtes.reduce((acc, cte) => tx`${acc}, ${cte}`)}` : tx``;
  const rows = await tx<Row[]>`
    ${ctes}
    select e.id, e.kind, e.v, ${reasonsSql} as reasons
    from (${inner}) e
    order by e.ord, e.id`;
  const [counted] = plan.count
    ? await tx<{ n: number }[]>`
        ${ctes}
        select count(*)::int as n from (select e.id from ${matches} limit ${MAX_COUNT}) m`
    : [];

  const page = rows.slice(0, plan.limit);
  const last = page[page.length - 1];
  const refIds = page.flatMap((r) => [r.id, ...r.reasons.flatMap((m) => (m?.other ? [m.other] : []))]);
  const refs = await entityRefs(tx, refIds);
  const pageIds = page.map((r) => r.id);
  const [cells, crmCellsOf] = await Promise.all([
    plan.columns.length ? readCells(tx, pageIds, plan.columns) : null,
    plan.crmColumns.length ? crmCells(tx, pageIds, plan.crmColumns, crm) : null,
  ]);
  return {
    results: page.map((r) => ({
      ...(refs.get(r.id) ?? { id: r.id, kind: r.kind, name: null }),
      reasons: plan.filters.map((cf, i) => (cf.type === 'crm' ? crmReason(cf.f, crm) : formatReason(cf, r.reasons[i] ?? null, (id) => refs.get(id)?.name ?? id))),
      ...(cells || crmCellsOf ? { cells: { ...cells?.get(r.id), ...crmCellsOf?.get(r.id) } } : {}),
    })),
    next: rows.length > plan.limit && last ? encodeCursor(plan.sort ? { v: last.v, id: last.id } : { id: last.id }) : null,
    ...(counted ? { count: counted.n } : {}),
  };
}

// ── Reasons ─────────────────────────────────────────────────────────────────────────────────

const year = (ts: string | null) => (ts ? ts.slice(0, 4) : null);

/**
 * Edge predicates that happen at one moment (a launch, a post, an acquisition): their validity
 * is a single date, never a range that runs on to "now".
 */
export const POINT_IN_TIME: ReadonlySet<string> = new Set(['launched', 'posted', 'attended', 'milestone', 'acquired']);

/** " 2019–2021", " 2019", " since 2019", " until 2021", or "" — never a dangling dash. */
export function formatSpan(from: string | null, to: string | null, pointInTime = false): string {
  const a = year(from);
  const b = year(to);
  if (pointInTime) return a ? ` ${a}` : b ? ` ${b}` : '';
  if (!a && !b) return '';
  if (a && b) return a === b ? ` ${a}` : ` ${a}–${b}`;
  return a ? ` since ${a}` : ` until ${b}`;
}

function valueText(v: unknown): string {
  if (Array.isArray(v)) return v.map(valueText).join(', ');
  return typeof v === 'string' ? v : JSON.stringify(v);
}

export function formatReason(cf: ClaimFilter, m: Matched | null, nameOf: (id: string) => string): string {
  if (cf.type === 'name') return m ? `name ${valueText(m.value)}` : `name ~ ${cf.text}`;
  if (!m) return cf.p.id;
  if (cf.type === 'attr') return `${cf.p.id} ${valueText(m.value)}`;
  const other = m.other ? nameOf(m.other) : '?';
  const span = formatSpan(m.from, m.to, POINT_IN_TIME.has(cf.p.id));
  return cf.f.dir === 'out' ? `${cf.p.id} ${other}${span}` : `${other} ${cf.p.id}${span}`;
}
