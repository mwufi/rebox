/**
 * Query compiler (CONTRACTS §6 "Query"). Compiles a filter list into ONE SQL statement:
 *   entity of kind `find`, un-merged, AND of `exists` subqueries over `claim`.
 * Filters match only *effective* facts: each subquery requires the matched claim to be the fold
 * winner for its key (no visible claim in a narrower scope, or newer in the same scope, for the
 * same subject group + predicate + key) and not retracted. Claims on merged-away entities count
 * for their merge target. Each filter also yields a `reasons` string for result rows.
 */
import { z } from 'zod';
import { claimFacts, type Fact } from './views.js';
import type { Frag, Tx } from './db.js';
import { decodeCursor, encodeCursor, isIdCursor } from './cursor.js';
import { isIsoDate, isoToMs, isTimeZone } from './dates.js';
import { canonicalIds, entityRefs, mergedFrom, type EntityRef } from './entities.js';
import { badRequest, validation, type ErrorDetail } from './errors.js';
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
  sortOverCte,
  sortSchema,
  sortsByNumber,
  type Cell,
  type Column,
  type Sort,
  type SortKey,
} from './query-columns.js';
import { standing, UNATTRIBUTED_TRUST } from './fold.js';
import { canWalk, foldedOver, isNumeric, NAME, restPage, SORT_MAX, WALK_MIN, WALK_MIN_NAMED, walkPage, type Walk } from './query-set.js';
import { likeEscape, privateVisibleLayers } from './sqlfrag.js';
import { isEdge, type Predicate, type Vocab } from './vocab.js';

export const MAX_FILTERS = 10;
export const MAX_LIMIT = 200;
/** `count` stops here. */
export const MAX_COUNT = 10_000;

const scalar = z.union([z.string(), z.number(), z.boolean()]);
const isoDate = z.string().refine(isIsoDate, 'must be an ISO date or timestamp');

export const dateRange = z.object({ from: isoDate.nullish(), to: isoDate.nullish() }).strict()
  .refine((d) => !d.from || !d.to || isoToMs(d.from) <= isoToMs(d.to) + (d.to.length === 10 ? 86_399_999 : 0), 'from must not be after to');

const nameFilter = z.object({ name: z.string().trim().min(1).max(200) }).strict();
const edgeFilter = z
  .object({
    edge: z
      .object({
        predicate: z.string().min(1),
        dir: z.enum(['out', 'in']).default('out'),
        to: z.string().min(1).nullish(),
        during: dateRange.nullish(),
        started: dateRange.optional(),
        ended: dateRange.optional(),
        past: z.boolean().optional(),
        property: z.object({ name: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), contains: z.string().trim().min(1).max(200) }).strict().optional(),
        // For links without an exact start, e.g. a company's founding year.
        start_year: z.object({ from: z.number().int().min(1000).max(9999), to: z.number().int().min(1000).max(9999), fallback: z.string().min(1).optional() }).strict().optional(),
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
export const filterSchema = z.union([nameFilter, edgeFilter, attrFilter, crmFilterSchema]);

/** Counts instead of rows: how many entries there are for each value, linked entry or period. */
export const groupSchema = z
  .object({
    predicate: z.string().min(1),
    dir: z.enum(['out', 'in']).default('out'),
    by: z.enum(['day', 'week', 'month', 'year']).optional(),
    tz: z.string().refine(isTimeZone, 'must be a time zone such as America/Chicago').default('UTC'),
  })
  .strict();

export const querySchema = z
  .object({
    find: z.string().min(1),
    where: z.array(z.unknown()).max(MAX_FILTERS).default([]),
    limit: z.number().int().min(1).max(MAX_LIMIT).default(50),
    cursor: z.string().nullish(),
    columns: z.array(z.union([columnSchema, crmColumnSchema])).max(MAX_COLUMNS).default([]),
    sort: z.union([sortSchema, crmSortSchema]).nullish(),
    count: z.boolean().default(false),
    explain: z.boolean().default(false),
    group: groupSchema.nullish(),
  })
  .strict();

type NameFilter = z.infer<typeof nameFilter>;
type EdgeFilter = z.infer<typeof edgeFilter>['edge'];
type AttrFilter = z.infer<typeof attrFilter>['attr'];

export type CompiledFilter =
  | { type: 'name'; text: string }
  /** `targets`: `f.to` with everything merged into the same entity, filled in when the query runs. */
  | { type: 'edge'; p: Predicate; f: EdgeFilter; targets?: string[]; fallback?: Predicate }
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
  explain?: boolean;
  group?: (Column & { by?: Period; tz: string }) | null;
}

type Period = 'day' | 'week' | 'month' | 'year';

export interface Group {
  /** One of these: the field's value, the entry at the other end of the link, or the first day of the period. */
  value?: unknown;
  entity?: EntityRef;
  from?: string;
  n: number;
}

export interface QueryResult {
  results: (EntityRef & { reasons: string[]; facts?: Fact[]; cells?: Record<string, Cell> })[];
  next: string | null;
  /** With `count`: how many match, up to MAX_COUNT. */
  count?: number;
  /** With `group`: the largest groups, or for periods the latest in order, how many there are in all, and how many entries are in none. */
  groups?: Group[];
  group_count?: number;
  ungrouped?: number;
}

function zodMessage(err: z.ZodError): string {
  return err.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');
}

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
      const year = f.edge.start_year;
      if (year && year.from > year.to) return fail('start_year.from must not be after to');
      const fallback = year?.fallback ? vocab.predicates.get(year.fallback) : undefined;
      if (year?.fallback && (!fallback || isEdge(fallback) || fallback.meta.value_type !== 'int' || !fallback.meta.filterable || fallback.cardinality !== 'one')) {
        return fail('start_year.fallback must be a filterable single integer attribute');
      }
      filters.push({ type: 'edge', p, f: f.edge, fallback });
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
  const g = q.group;
  const group = g ? (column(g).map((c) => ({ ...c, by: g.by, tz: g.tz }))[0] ?? null) : null;
  if (group?.by && !isEdge(group.p) && group.p.meta.value_type !== 'date') details.push({ index: -1, message: `group.by needs a date or a link, and ${group.p.id} is neither` });
  if (g && (sort || columns.length || crmColumns.length || q.cursor || q.explain)) details.push({ index: -1, message: 'group goes with find, where, limit and count only' });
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
    explain: q.explain,
    group,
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
  // The targets are one entity and what was merged into it, so they share a key.
  if (cf.type === 'edge') {
    const same = cf.targets ? tx`c2.other = any(${cf.targets}::text[])` : tx`${canonOf(tx, tx`c2.other`)} = ${canonOf(tx, tx`c.other`)}`;
    sameKey = tx`and ${same} and rebox_episode(c2.other, c2.value) = rebox_episode(c.other, c.value)`;
  } else if (cf.type === 'attr' && cf.p.cardinality === 'many') sameKey = tx`and c2.value = c.value`;

  return tx`
    from ${anchoredClaims(tx, dir)} c join layer l on l.id = c.layer_id
    where c.anchor = ${anchorExpr} and c.predicate = ${predicate} and not c.retract
      and ${matchCondition(tx, cf)}
      and not exists (
        select 1 from ${anchoredClaims(tx, dir)} c2 join layer l2 on l2.id = c2.layer_id
        where c2.anchor = c.anchor and c2.predicate = c.predicate ${sameKey} and ${standing(tx, 'c2', 'l2')}
          and (l2.scope, ${trustOf(tx, tx`c2.worker_id`)}, c2.updated_at, c2.direct, c2.id) > (l.scope, ${trustOf(tx, tx`c.worker_id`)}, c.updated_at, c.direct, c.id)
      )`;
}

const trustOf = (tx: Tx, worker: Frag) => tx`coalesce((select wk.trust from worker wk where wk.id = ${worker}), ${UNATTRIBUTED_TRUST}::real)`;

/**
 * Visible claims with `anchor` = the entity the claim is about in direction `dir` (subject for
 * out, object for in) and `other` = the raw other side. Claims on merged-away entities appear a
 * second time anchored on their canonical target (`direct` = 0; the fold prefers direct claims on
 * ties, matching fold.ts).
 */
export function anchoredClaims(tx: Tx, dir: 'out' | 'in') {
  const cols = tx`c.id, c.layer_id, c.predicate, c.value, c.value_text, c.valid_from, c.valid_to, c.retract, c.updated_at, c.worker_id`;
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
    // The other side must be visible (RLS on entity), as in the fold.
    // Equivalent to `exists (entity where id = canonical(c.other))`: a merge row is only visible
    // when its root is, so this is either a merge-map hit or a visible entity. Written as two
    // probes so each is a primary-key lookup instead of a hash join over every entity.
    const parts = [
      tx`c.other is not null`,
      tx`(exists (select 1 from entity_merge cn where cn.member = c.other) or exists (select 1 from entity oe where oe.id = c.other))`,
    ];
    if (cf.targets) parts.push(tx`c.other = any(${cf.targets}::text[])`);
    parts.push(...linkConditions(tx, cf));
    return parts.reduce((acc, part) => tx`${acc} and ${part}`);
  }
  return attrCondition(tx, cf.p, cf.f);
}


type LinkFilter = Extract<ClaimFilter, { type: 'edge' }>;

/** Resolve the same one-valued year the viewer sees on the linked entity. */
function yearClaim(tx: Tx, cf: LinkFilter, field: 'id' | 'year') {
  const p = cf.fallback!;
  const target = canonOf(tx, tx`c.other`);
  return tx`(select ${field === 'id' ? tx`c.id::text` : tx`(c.value_text)::numeric`}
    from (select ${target} as id) linked
    cross join lateral (select c.id, c.value_text ${filterSource(tx, { type: 'attr', p, f: { predicate: p.id, gte: 1000, lte: 9999 } }, tx`linked.id`)}
      order by c.id desc limit 1) c)`;
}

/** Keep role, period and property constraints on the same effective occurrence. */
function linkConditions(tx: Tx, cf: LinkFilter, candidate = false): Frag[] {
  const { during, started, ended, property, past, start_year: year } = cf.f;
  const parts: Frag[] = [];
  const before = (col: Frag, value: string) => {
    const ub = upperBound(value);
    return ub.op === 'lt' ? tx`${col} < ${ub.at}::timestamptz` : tx`${col} <= ${ub.at}::timestamptz`;
  };
  if (during?.from || during?.to) {
    // Unknown is not "always". With just an end we can attest to that day only.
    const first = tx`coalesce(c.valid_from, c.valid_to)`;
    const last = POINT_IN_TIME.has(cf.p.id) ? first : tx`coalesce(c.valid_to, case when c.value->>'status' = 'past' then c.valid_from else now() end)`;
    parts.push(tx`${first} is not null`);
    if (during.to) parts.push(before(first, during.to));
    if (during.from) parts.push(tx`${last} >= ${during.from}::timestamptz`);
  }
  for (const [range, col] of [[started, tx`c.valid_from`], [ended, tx`c.valid_to`]] as const) {
    if (!range) continue;
    parts.push(tx`${col} is not null`);
    if (range.from) parts.push(tx`${col} >= ${range.from}::timestamptz`);
    if (range.to) parts.push(before(col, range.to));
  }
  if (past !== undefined) {
    const over = tx`(c.valid_to <= now() or (c.valid_to is null and c.value->>'status' = 'past'))`;
    parts.push(past ? over : tx`(c.valid_from <= now() and (c.valid_to > now() or (c.valid_to is null and c.value->>'status' is distinct from 'past')))`);
  }
  if (property) parts.push(tx`(c.value->>${property.name}::text) ilike ${likePattern(property.contains)}`);
  if (year && !(candidate && cf.fallback)) {
    const start = tx`extract(year from c.valid_from)`;
    const y = cf.fallback ? tx`coalesce(${start}, ${yearClaim(tx, cf, 'year')})` : start;
    parts.push(tx`${y} between ${year.from}::int and ${year.to}::int`);
  }
  return parts;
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
 * Ids of entities (merges not followed) that have at least one visible claim the filter could match: a
 * superset of the filter's results, read straight from an index (claim_value_text_idx for
 * attributes, claim_in_idx / claim_out_idx for edges). The per-row fold check in
 * filterSource decides whether the matching claim is effective and its other side visible.
 */
function claimCandidates(tx: Tx, cf: Exclude<ClaimFilter, { type: 'name' }>) {
  if (cf.type === 'attr') {
    return tx`(
      select c.subject from claim c
      where c.predicate = ${cf.p.id} and c.object_id is null and ${attrCondition(tx, cf.p, cf.f)})`;
  }
  const { dir } = cf.f;
  const [anchor, other] = dir === 'out' ? [tx`c.subject`, tx`c.object_id`] : [tx`c.object_id`, tx`c.subject`];
  const parts: Frag[] = [];
  // Without a target, claim_edge_predicate_idx (migration 0012) finds the edges by predicate alone.
  const samePredicate = cf.targets ? tx`c.predicate = ${cf.p.id}` : tx`c.predicate collate "C" = ${cf.p.id}`;
  if (cf.targets) parts.push(tx`and ${other} = any(${cf.targets}::text[])`);
  for (const condition of linkConditions(tx, cf, true)) parts.push(tx`and ${condition}`);
  return tx`(
    select ${anchor!} from claim c
    where ${samePredicate} and c.object_id is not null ${parts.reduce((acc, p) => tx`${acc} ${p}`, tx``)})`;
}

/**
 * Entities whose name (in any visible layer) contains `text`: public names from search_name
 * (trigram index, no RLS), private names from claim (RLS-filtered). Merges are not followed. This only
 * narrows candidates; the fold check in filterSource decides whether the *effective* name matches.
 */
function nameCandidates(tx: Tx, text: string) {
  const pattern = likePattern(text);
  return tx`(
    select s.entity_id from search_name s where s.name ilike ${pattern} and s.layer_id = any(rebox_visible())
    union all
    select c.subject from claim c
    where c.layer_id = any(${privateVisibleLayers(tx)}) and c.predicate = 'name' and c.value_text ilike ${pattern})`;
}

/** Select-list expression returning the matched fact for reasons (or null). */
function reasonColumn(tx: Tx, cf: CompiledFilter) {
  if (cf.type === 'crm') return tx`null::jsonb`;
  return tx`(select jsonb_build_object(
      'id', c.id::text, 'extra', ${cf.type === 'edge' && cf.fallback ? tx`case when c.valid_from is null then ${yearClaim(tx, cf, 'id')} end` : tx`null`},
      'value', c.value, 'other', case when c.other is null then null else ${canonOf(tx, tx`c.other`)} end,
      'from', c.valid_from, 'to', c.valid_to)
    ${filterSource(tx, cf, tx`e.id`)}
    order by c.valid_from desc nulls last, c.id desc limit 1)`;
}

interface Matched {
  id: string;
  extra: string | null;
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
  /** How many match, where the page's own query knows. */
  n?: number;
}

const list = (tx: Tx, parts: Frag[], sep: Frag) => (parts.length ? parts.reduce((acc, part) => tx`${acc}${sep}${part}`) : tx``);

/** The rows of a page, one past its end, in order, and with `count` how many match. */
async function readPage(tx: Tx, plan: QueryPlan, filters: CompiledFilter[], crm: CrmNames, walkMin?: number): Promise<{ rows: Row[]; count: number | null; grouped?: Grouped }> {
  // Every filter gives an index-driven candidate set: a superset of the entities it matches, since the
  // matching claim may have lost the fold. Private CRM filters are exact, and some of them only exclude.
  const candidates: { cf: CompiledFilter; name: string; cte: Frag }[] = [];
  const claims: ClaimFilter[] = [];
  let exclude = tx``;
  filters.forEach((cf, index) => {
    const name = `cand_${index}`;
    if (cf.type === 'crm') {
      const { ids, not } = crmSet(tx, cf.f, crm, canonOf);
      if (not) exclude = tx`${exclude} and e.id not in ${ids}`;
      else candidates.push({ cf, name, cte: ids });
      return;
    }
    claims.push(cf);
    candidates.push({ cf, name, cte: cf.type === 'name' ? nameCandidates(tx, cf.text) : claimCandidates(tx, cf) });
  });
  const define = (c: { name: string; cte: Frag }) => tx`${tx(c.name)}(id) as materialized ${c.cte}`;
  // The entities every set leads to. The merge map is read once for all sets, not once for each.
  const [first, ...others] = candidates.map((c, i) => tx`select id, ${1 << i}::int as bit from ${c.cte} c(id)`);
  const intersection = !first
    ? null
    : others.length
      ? tx`(
          select coalesce(cn.root, u.id) as id from (${list(tx, [first, ...others], tx` union all `)}) u
          left join entity_merge cn on cn.member = u.id
          group by 1 having bit_or(u.bit) = ${(1 << candidates.length) - 1}::int)`
      : tx`(select distinct coalesce(cn.root, u.id) as id from (${first}) u left join entity_merge cn on cn.member = u.id)`;
  const reasons = filters.length ? tx`jsonb_build_array(${list(tx, filters.map((cf) => reasonColumn(tx, cf)), tx`, `)})` : tx`'[]'::jsonb`;
  const page = (withs: Frag[], inner: Frag, more = tx``) => tx<Row[]>`
    ${withs.length ? tx`with ${list(tx, withs, tx`, `)}` : tx``}
    select e.id, e.kind, e.v, ${reasons} as reasons ${more} from (${inner}) e order by e.ord, e.id`;
  // A row checks its filters one by one, as correlated subplans (`offset 0` keeps Postgres from
  // flattening them into hash joins over every claim of the predicate), so the work stops with the page.
  const check = (cf: ClaimFilter) => tx`and exists (select 1 ${filterSource(tx, cf, tx`e.id`)} offset 0)`;

  const all = tx`(
    select e.id from ${intersection ? tx`${intersection} k join entity e on e.id = k.id` : tx`entity e`}
    where e.kind = ${plan.find} and e.merged_into is null ${exclude})`;

  // Sorted by name, a name filter is a condition on the names read, and costs next to nothing.
  const sort = plan.sort;
  const onName = (cf: CompiledFilter) => cf.type === 'name' && sort !== null && !('crm' in sort) && sort.p.id === 'name';
  const ofKind = sort || plan.count || plan.group ? await kindSize(tx, plan.find) : 0;
  const walkFrom = walkMin ?? (filters.some(onName) ? WALK_MIN_NAMED : Math.max(WALK_MIN, Math.sqrt(12 * plan.limit * ofKind)));
  // The filtered entities themselves, read once for the count and the page, unless there are too many.
  const most = Math.max(walkFrom, MAX_COUNT * 1.2);
  let ids: string[] | null = null;
  if (candidates.length && (sort || plan.count || plan.group)) {
    const over = Math.ceil(most) + 1;
    // Seeing that one set is too large takes no more than reading that much of it.
    const [raw] = candidates.length > 1 ? [] : await tx<{ n: number }[]>`select count(*)::int as n from (select 1 from ${candidates[0]!.cte} c limit ${over}) c`;
    const rows = raw && raw.n >= over ? null : await tx<{ id: string }[]>`select id from ${all} a limit ${over}`;
    if (rows && rows.length < over) ids = rows.map((r) => r.id);
  }
  const size = ids ? ids.length : candidates.length ? most + 1 : ofKind;

  /**
   * CTEs that end in `matched(id)`: every match. Each filter is folded over what the one before left, and
   * nothing is joined, because Postgres guesses the size of such a set wrong and would loop over it.
   */
  const matched = () => {
    const steps = claims.map((cf, i) => {
      const folded =
        cf.type === 'edge'
          ? foldedOver(tx, `step_${i}`, cf.p, cf.f.dir, { targets: cf.targets })
          : foldedOver(tx, `step_${i}`, cf.type === 'name' ? NAME : cf.p, 'out');
      return define({ name: `step_${i + 1}`, cte: tx`(select distinct c.id from ${folded} c where ${matchCondition(tx, cf)})` });
    });
    const start = ids ? tx`(select unnest(${ids}::text[]))` : all;
    return [define({ name: 'step_0', cte: start }), ...steps, define({ name: 'matched', cte: tx`(select id from ${tx(`step_${claims.length}`)})` })];
  };

  const tooMany = (to: string) => badRequest(`more than ${Math.floor(candidates.length ? most : SORT_MAX).toLocaleString('en')} entries is too many to ${to}`);

  // The count stops at MAX_COUNT, so a larger set does not need an exact one.
  const counted = async (): Promise<number | null> => {
    if (!plan.count) return null;
    if (!filters.length || (candidates.length && !ids)) return Math.min(size, MAX_COUNT);
    if (ids && !claims.length) return Math.min(size, MAX_COUNT);
    const [row] = await tx<{ n: number }[]>`with ${list(tx, matched(), tx`, `)} select count(*)::int as n from matched`;
    return Math.min(row!.n, MAX_COUNT);
  };

  if (plan.group) {
    if (ofKind > SORT_MAX && !ids) throw tooMany('count this way; add a filter');
    return { rows: [], count: await counted(), grouped: await readGroups(tx, matched(), plan.group, plan.limit) };
  }

  if (!sort) {
    const after = plan.after ? tx`and e.id > ${plan.after}` : tx``;
    const from = intersection ? tx`(select k.id from ${intersection} k order by k.id) k join entity e on e.id = k.id` : tx`entity e`;
    const rows = await page([], tx`
      select e.id, e.kind, null::text as v, 0 as ord from ${from}
      where e.kind = ${plan.find} and e.merged_into is null ${after} ${exclude} ${list(tx, claims.map(check), tx` `)}
      order by e.id limit ${plan.limit + 1}`);
    return { rows, count: await counted() };
  }

  if (!('crm' in sort) && size > walkFrom && canWalk(sort.p)) {
    // A claim filter is a lookup per entity passed over. A CRM filter is a set, read once.
    const sets = candidates.filter((c) => c.cf.type === 'crm');
    const walk: Walk = {
      kind: plan.find,
      p: sort.p,
      order: sort.order,
      after: plan.sortAfter,
      limit: plan.limit + 1,
      like: claims.flatMap((cf) => (cf.type === 'name' && onName(cf) ? [likePattern(cf.text)] : [])),
      where: list(
        tx,
        [
          exclude,
          ...sets.map((c) => tx`and (e.id in (select id from ${tx(c.name)})) is true`),
          ...claims.filter((cf) => !onName(cf)).map(check),
        ],
        tx` `,
      ),
    };
    const ordered = (inner: Frag) => page(sets.map(define), tx`select x.*, row_number() over () as ord from (${inner}) x`);
    const rows: Row[] = plan.sortAfter?.v === null ? [] : await ordered(walkPage(tx, walk));
    if (rows.length <= plan.limit && !walk.like.length) rows.push(...(await ordered(restPage(tx, { ...walk, limit: walk.limit - rows.length }))));
    return { rows, count: await counted() };
  }

  // Folding every value of a very large kind takes seconds to minutes, more than anyone waits for.
  if (ofKind > SORT_MAX && !ids) {
    throw tooMany('sort this way; add a filter, or sort by name or by a number');
  }

  // Everything that matches, with the value it is sorted by. Without a filter on a large kind, reading the
  // whole predicate once beats a lookup per entity.
  const whole = size > walkFrom && !filters.length;
  const sorted = 'crm' in sort ? crmSortCte(tx, sort, crm, canonOf) : { cte: whole ? sortCte(tx, sort) : sortOverCte(tx, sort, 'matched'), numeric: sortsByNumber(sort) };
  const by = { order: sort.order, numeric: sorted.numeric };
  const rows = await page(
    [...matched(), sorted.cte],
    tx`
      select s.id, ${plan.find}::text as kind, s.v::text as v, (select count(*) from matched)::int as n, row_number() over (order by ${sortOrder(tx, by)}) as ord
      from (
        select id, max(v) as v from (select id, v, false as is_match from sorted union all select id, null, true from matched) u
        group by id having bool_or(is_match)
      ) s
      where true ${sortAfter(tx, by, plan.sortAfter)}
      order by ord limit ${plan.limit + 1}`,
    tx`, e.n`,
  );
  // A cursor can be past the last row, and then no row carries the count.
  return { rows, count: plan.count && rows[0] ? Math.min(rows[0].n!, MAX_COUNT) : await counted() };
}

interface Grouped {
  top: { key: string; value: unknown; n: number }[];
  groups: number;
  ungrouped: number;
}

/**
 * How many of the CTE `matched` there are in each group. An entry with several values is in each of their
 * groups, once. A date without a time is that day everywhere; one with a time is a day where `tz` is.
 */
async function readGroups(tx: Tx, matched: Frag[], g: NonNullable<QueryPlan['group']>, limit: number): Promise<Grouped> {
  const edge = isEdge(g.p);
  const local = edge
    ? tx`(case when c.valid_from = date_trunc('day', c.valid_from) then c.valid_from::timestamp else c.valid_from at time zone ${g.tz}::text end)`
    : tx`(case when c.value_text !~ '^\\d{4}-\\d{2}-\\d{2}' then null when length(c.value_text) = 10 then c.value_text::timestamp else c.value_text::timestamptz at time zone ${g.tz}::text end)`;
  const key = g.by ? tx`to_char(date_trunc(${g.by}::text, ${local}), 'YYYY-MM-DD')` : edge ? tx`c.other` : tx`c.value_text`;
  const [row] = await tx<[Grouped]>`
    with ${list(tx, matched, tx`, `)},
    keyed as materialized (
      select c.id, ${key} as key, ${edge ? tx`null::jsonb` : tx`c.value`} as value from ${foldedOver(tx, 'matched', g.p, g.dir)} c
      ${edge ? tx`where exists (select 1 from entity oe where oe.id = c.other offset 0)` : tx``}),
    sized as (select key, min(value::text)::jsonb as value, count(distinct id)::int as n from keyed where key is not null group by key)
    select (select count(*) from sized)::int as groups,
           ((select count(*) from matched) - (select count(distinct id) from keyed where key is not null))::int as ungrouped,
           coalesce((select jsonb_agg(jsonb_build_object('key', t.key, 'value', t.value, 'n', t.n) order by t.ord)
             from (select s.*, row_number() over (order by ${g.by ? tx`s.key desc` : tx`s.n desc, s.key`}) as ord from sized s order by ord limit ${limit}) t), '[]') as top`;
  return { ...row, top: g.by ? row.top.reverse() : row.top };
}

async function kindSize(tx: Tx, find: string): Promise<number> {
  const [row] = await tx<{ n: number }[]>`select coalesce(sum(entities), 0)::int as n from entity_count where kind = ${find}`;
  return row!.n;
}

/** Evaluates a plan. Above `walkMin` entities a sort walks its index; tests set it. */
export async function runQuery(tx: Tx, plan: QueryPlan, walkMin?: number): Promise<QueryResult> {
  const crm = await crmNames(tx, {
    filters: plan.filters.flatMap((cf, index) => (cf.type === 'crm' ? [{ index, f: cf.f }] : [])),
    columns: plan.crmColumns,
    sort: plan.sort && 'crm' in plan.sort ? plan.sort : null,
  });
  const filters = await Promise.all(
    plan.filters.map(async (cf) => (cf.type === 'edge' && cf.f.to ? { ...cf, targets: await mergeGroup(tx, cf.f.to) } : cf)),
  );
  // The right plan depends on the values: an account with five followers or one with 100,000. Left to
  // itself, Postgres settles on one plan for all of them after a few requests on the same connection.
  await tx`select set_config('plan_cache_mode', 'force_custom_plan', true)`;
  const { rows, count, grouped } = await readPage(tx, plan, filters, crm, walkMin);
  await tx`select set_config('plan_cache_mode', 'auto', true)`;

  const page = rows.slice(0, plan.limit);
  const last = page[page.length - 1];
  if (grouped) {
    const { by, p } = plan.group!;
    const entities = isEdge(p) && !by ? await entityRefs(tx, grouped.top.map((t) => t.key)) : null;
    const groups = grouped.top.map(({ key, value, n }): Group => ({ ...(by ? { from: key } : entities ? { entity: entities.get(key) ?? { id: key, kind: key.split(':')[1]!, name: null } } : { value }), n }));
    return { results: [], next: null, ...(count === null ? {} : { count }), groups, group_count: grouped.groups, ungrouped: grouped.ungrouped };
  }
  const refIds = page.flatMap((r) => [r.id, ...r.reasons.flatMap((m) => (m?.other ? [m.other] : []))]);
  const refs = await entityRefs(tx, refIds);
  const proof = new Map<string, Fact[]>();
  if (plan.explain) {
    const claims = new Map<string, string[]>();
    for (const row of page) {
      const ids = row.reasons.flatMap((m) => m ? [m.id, ...(m.extra ? [m.extra] : [])] : []);
      claims.set(row.id, [...new Set(ids)]);
    }
    const byId = new Map<string, Fact>();
    await claimFacts(tx, [...new Set([...claims.values()].flat())], (id, fact) => byId.set(id, fact));
    for (const [root, ids] of claims) proof.set(root, ids.flatMap((id) => byId.get(id) ?? []));
  }
  const pageIds = page.map((r) => r.id);
  const [cells, crmCellsOf] = await Promise.all([
    plan.columns.length ? readCells(tx, pageIds, plan.columns) : null,
    plan.crmColumns.length ? crmCells(tx, pageIds, plan.crmColumns, crm) : null,
  ]);
  return {
    results: page.map((r) => ({
      ...(refs.get(r.id) ?? { id: r.id, kind: r.kind, name: null }),
      reasons: plan.filters.map((cf, i) => (cf.type === 'crm' ? crmReason(cf.f, crm) : formatReason(cf, r.reasons[i] ?? null, (id) => refs.get(id)?.name ?? id))),
      ...(plan.explain ? { facts: proof.get(r.id) ?? [] } : {}),
      ...(cells || crmCellsOf ? { cells: { ...cells?.get(r.id), ...crmCellsOf?.get(r.id) } } : {}),
    })),
    next: rows.length > plan.limit && last ? encodeCursor(plan.sort ? { v: last.v, id: last.id } : { id: last.id }) : null,
    ...(count === null ? {} : { count }),
  };
}

// ── Reasons ─────────────────────────────────────────────────────────────────────────────────

const year = (ts: string | null) => (ts ? ts.slice(0, 4) : null);

/**
 * Edge predicates that happen at one moment (a launch, a post, an acquisition): their validity
 * is a single date, never a range that runs on to "now".
 */
export const POINT_IN_TIME: ReadonlySet<string> = new Set(['launched', 'posted', 'attended', 'milestone', 'acquired', 'led', 'took_part_in', 'raised', 'invested_in', 'founded']);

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
