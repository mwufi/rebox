/**
 * The fold: turn the visible claims about an entity into its effective facts (CONTRACTS §1–2).
 *
 * - Anchor = the requested (root) entity; the claim's anchor side is `subject` for dir=out and
 *   `object_id` for dir=in. Claims on any entity merged (transitively) into the root count as
 *   claims on the root.
 * - Fold key = root + predicate + (canonical other entity + optional episode for edges | value for `many`
 *   attributes | nothing for `one` attributes).
 * - Winner per key = narrowest layer scope (user > team > firm > public), then the writing
 *   worker's trust (CONTRACTS §12; claims with no worker count as 0.5 — only a fallback since migration 0008 attributes legacy claims), then
 *   newest updated_at, then a claim made on the root itself over one inherited from a
 *   merged-away entity, then highest id (deterministic). Winners with retract = true are dropped.
 * - A person's removal competes with every other claim, and hides the fact while it wins. A bot's
 *   withdrawal takes back that bot's own statement and competes with nothing (`standing`).
 * - support = distinct (layer, source_ref) among the non-retracted candidates for the same key
 *   (and, for `one` attributes, the same value as the winner): how many sources corroborate the
 *   fact. It is computed from the candidate rows the fold already reads, so it adds no scan.
 * - Edges whose other side is not visible (RLS on entity) are dropped, so private ids never leak.
 *
 * Hubs: `foldFacts` folds every candidate claim of its roots, which is linear in their degree. A
 * page of edges must not be: an account can have millions of followers. `foldEdgePage` and
 * `foldEdgeGroups` therefore walk the claim indexes in order and stop when the page is full:
 *   1. `nextKeys` reads the next raw other ids after a position, straight from claim_out_idx /
 *      claim_in_idx, and names the fold key (canonical other) each belongs to.
 *   2. `foldKeys` folds exactly the claims behind those keys. Keys whose winner is retracted or whose
 *      other side is not visible drop out, and step 1 continues until the page is full.
 * Edges are listed in the order of the raw other id. A fold key that several merged entities feed is
 * listed once, at the first of their ids. Rows, support and tie-breaks are those of `foldFacts`
 * (test/fold-paged.test.ts).
 */
import type { Frag, Tx } from './db.js';
import { PEOPLE_WORKER } from './edits.js';

export type Dir = 'out' | 'in';

export interface FoldedRow {
  /** The requested entity this fact belongs to (canonical id). */
  root: string;
  claim_id: string;
  predicate: string;
  /** Original subject / object of the winning claim (may be merged-away ids). */
  subject: string;
  object_id: string | null;
  /** Canonical id of the non-anchor side of an edge; null for attributes. */
  other: string | null;
  value: unknown;
  valid_from: Date | null;
  valid_to: Date | null;
  layer_id: string;
  source: string;
  source_ref: string;
  created_at: Date;
  updated_at: Date;
  worker_id: string | null;
  evidence: unknown[] | null;
  support: number;
  source_count?: number;
}

/** A folded edge with its place in the listing: the raw other id the walk found it at. */
export type PagedRow = FoldedRow & { pos: string };

/** Trust assumed for claims with no worker (written before migration 0005). */
export const UNATTRIBUTED_TRUST = 0.5;

export interface FoldOptions {
  roots: readonly string[];
  dir: Dir;
  /** Restrict to these predicates. */
  predicates?: readonly string[] | undefined;
  /** Leave these out: one with very many edges then costs nothing. */
  except?: readonly string[] | undefined;
  /** Only edges (always true for dir=in). */
  edgesOnly?: boolean;
  /** Only attributes (dir=out); the entity view folds edges separately with `foldEdgeGroups`. */
  attributesOnly?: boolean;
  /** Fold only the claims (`c`) this holds for, as if there were no others. */
  only?: Frag;
}

/** A position in a root's edge listing (see `PagedRow`). */
export interface EdgeKey {
  predicate: string;
  other: string;
  /** Present only when a page ends partway through one relationship. */
  episode?: string;
}

/** A stable user-defined key for repeated links. The original link has the empty key. */
export function episode(value: unknown): string {
  const key = (value as { episode?: unknown } | null)?.episode;
  return typeof key === 'string' ? key : '';
}

/**
 * Fold winner order within a key (CONTRACTS §2, §12): narrowest scope, then worker trust, then
 * newest write, then a claim made on the root itself over one inherited through a merge, then
 * highest id. Every fold path sorts by this, over the columns from `rankCols`.
 */
export const winnerOrder = (tx: Tx) => tx`scope desc, trust desc, updated_at desc, direct desc, id desc`;

/** The columns `winnerOrder` sorts by, from `claim c`, `layer l`, `worker wk` and a `direct` flag. */
export const rankCols = (tx: Tx, direct: Frag) =>
  tx`l.scope, coalesce(wk.trust, ${UNATTRIBUTED_TRUST}::real) as trust, c.updated_at, (${direct}) as direct, c.id`;

/**
 * Whether a claim (`c`, in layer `l`) says something about its key. A withdrawal by a bot does not: the
 * statement it replaces is gone, and what others say stands. A person's removal does. People write as
 * PEOPLE_WORKER, and with no worker in their own space (a public claim with none is an old bot's).
 */
export const standing = (tx: Tx, c = 'c', l = 'l') =>
  tx`(not ${tx(c)}.retract or ${tx(c)}.worker_id = ${PEOPLE_WORKER} or (${tx(c)}.worker_id is null and ${tx(l)}.scope <> 'public'))`;

/**
 * CTE prelude: roots, and grp(root, member) = each root's merge group, from the stored merge map
 * (`entity_merge`, migration 0011: member -> the end of its merged_into chain). A single root is a
 * plain parameter rather than `unnest($1)`, so generic plans estimate one root as custom plans do
 * (see `preferGenericPlans`).
 */
function prelude(tx: Tx, roots: readonly string[]) {
  const rootRows =
    roots.length === 1 ? tx`select ${roots[0]!}::text` : tx`select distinct unnest(${[...roots]}::text[])`;
  return tx`
    roots(root) as (${rootRows}),
    grp(root, member) as (
      select root, root from roots
      union all
      select r.root, m.member from roots r join entity_merge m on m.root = r.root
    )`;
}

const anchorOf = (tx: Tx, dir: Dir) => (dir === 'out' ? tx`c.subject` : tx`c.object_id`);
const otherOf = (tx: Tx, dir: Dir) => (dir === 'out' ? tx`c.object_id` : tx`c.subject`);

/**
 * The claims matching `cond`, as a lateral join. `offset 0` keeps it an index lookup per outer row
 * whatever the planner's statistics say, never a join over a whole predicate or a hub.
 */
const claimsWhere = (tx: Tx, cond: Frag) => tx`lateral (
      select c.id, c.layer_id, c.subject, c.predicate, c.object_id, c.value, c.valid_from, c.valid_to, c.retract,
             c.source_ref, c.created_at, c.updated_at, c.worker_id, c.evidence
      from claim c where ${cond} offset 0)`;

/**
 * CTE body for `cand`: candidate claim rows with everything the fold needs. `from` must bind
 * `claim c`; `root` and `direct` are expressions over it.
 */
function candidates(tx: Tx, dir: Dir, from: Frag, root: Frag, direct: Frag) {
  const otherCol = otherOf(tx, dir);
  return tx`
    select ${root} as root, ${rankCols(tx, direct)}, c.predicate, c.subject, c.object_id, c.value, c.valid_from, c.valid_to,
           c.retract, c.layer_id, c.source_ref, c.created_at, c.worker_id, c.evidence, l.source,
           case when c.object_id is null then null else coalesce(oc.root, ${otherCol}) end as other,
           case when p.object_kind is not null then coalesce(oc.root, ${otherCol}) || '|' || rebox_episode(c.object_id, c.value)
                when p.cardinality = 'many' then c.value::text
                else '' end as fold_key,
           -- For one-cardinality attributes, only rows with the same value corroborate the winner.
           case when p.object_kind is null and p.cardinality = 'one' then c.value::text else '' end as support_key
    from ${from}
    join layer l on l.id = c.layer_id
    join predicate p on p.id = c.predicate
    left join worker wk on wk.id = c.worker_id
    left join entity_merge oc on oc.member = ${otherCol}
    where ${standing(tx)}`;
}

/**
 * CTE bodies `ranked`, `counted`, `winners` over `cand`, and the final select of live winners.
 * Support in one pass with window functions (a join back to an aggregate of cand gets a
 * nested-loop plan, since cand is estimated at one row, and turns quadratic on hubs).
 * dup = 1 marks the first live row per (layer, source_ref) within a support group.
 *
 * Visibility probes on entity are written `exists (... offset 0)`: the offset stops Postgres from
 * turning the EXISTS into a hashed subplan, which reads every entity once (a seq scan with the RLS
 * filter on each row) instead of probing entity_pkey per row. Generic plans, which estimate many
 * outer rows, otherwise pick the hashed form.
 */
function foldTail(tx: Tx) {
  return tx`
    ranked as (
      select *, row_number() over (partition by root, predicate, fold_key, support_key, layer_id, source_ref, retract
                                   order by id) as dup
      from cand
    ),
    counted as (
      select *, count(*) filter (where not retract and dup = 1)
                  over (partition by root, predicate, fold_key, support_key)::int as support,
             count(*) filter (where not retract and dup = 1)
                  over (partition by root, predicate, fold_key)::int as source_count
      from ranked
    ),
    winners as (
      select distinct on (root, predicate, fold_key) *
      from counted
      order by root, predicate, fold_key, ${winnerOrder(tx)}
    )
    select w.root, w.id::text as claim_id, w.predicate, w.subject, w.object_id, w.other, w.value,
           w.valid_from, w.valid_to, w.layer_id, w.source, w.source_ref, w.created_at, w.updated_at,
           w.worker_id, w.evidence, w.support, w.source_count
    from winners w
    where not w.retract
      and (w.other is null or exists (select 1 from entity oe where oe.id = w.other offset 0))
    order by w.root, w.predicate, w.other nulls first, w.fold_key collate "C", w.value::text`;
}

/** Folds every visible claim of `roots` in one direction (see the module comment). */
export async function foldFacts(tx: Tx, opts: FoldOptions): Promise<FoldedRow[]> {
  if (opts.roots.length === 0) return [];
  const out = opts.dir === 'out';
  const edgesOnly = opts.edgesOnly || !out;
  if (edgesOnly && opts.attributesOnly) return [];
  const anchorCol = anchorOf(tx, opts.dir);
  // One index lookup per member and wanted predicate, so the claims of other predicates cost
  // nothing however many there are.
  const wanted = opts.predicates
    ? tx`unnest(${[...opts.predicates]}::text[])`
    : opts.attributesOnly || opts.except
      ? tx`(select id from predicate where id <> all(${[...(opts.except ?? [])]}::text[]) ${opts.attributesOnly ? tx`and object_kind is null` : tx``})`
      : null;
  const only = opts.only ? tx`and ${opts.only}` : tx``;
  const kindFilter = edgesOnly ? tx`and c.object_id is not null ${only}` : opts.attributesOnly ? tx`and c.object_id is null ${only}` : only;
  return tx<FoldedRow[]>`
    with ${prelude(tx, opts.roots)},
    cand as (
      ${candidates(
        tx,
        opts.dir,
        wanted
          ? tx`grp g cross join ${wanted} want(id) cross join ${claimsWhere(tx, tx`${anchorCol} = g.member and c.predicate = want.id ${kindFilter}`)} c`
          : tx`grp g join claim c on ${anchorCol} = g.member ${kindFilter}`,
        tx`g.root`,
        tx`g.member = g.root`,
      )}
    ),
    ${foldTail(tx)}`;
}

/**
 * Makes the rest of the transaction use generic plans for its prepared statements. The fold
 * statements take 4–15 ms to plan and well under that to run on a typical entity; in `auto` mode
 * Postgres re-plans them on every call because generic-plan estimates for these CTE-driven
 * queries look worse than custom ones, although both are the same index-driven plan. With
 * generic plans each pooled connection plans a statement once.
 */
export async function preferGenericPlans(tx: Tx): Promise<void> {
  await tx`select set_config('plan_cache_mode', 'force_generic_plan', true)`;
}

// ── Edge listings ───────────────────────────────────────────────────────────────────────────

/** Edge totals are exact up to this many edges per predicate, and stop there. */
export const MAX_EDGE_COUNT = 10_000;

/** The root and everything merged into it: the anchors its edges hang on. */
async function anchorGroup(tx: Tx, root: string): Promise<string[]> {
  const rows = await tx<{ member: string }[]>`select member from entity_merge where root = ${root}`;
  return [root, ...rows.map((r) => r.member)];
}

/**
 * The predicates of a group's edges, in order, from `from` on. Jumps from one predicate to the next
 * in the index, so it costs a few probes however many edges there are.
 */
async function edgePredicates(tx: Tx, group: readonly string[], dir: Dir, from = ''): Promise<string[]> {
  const next = (cond: Frag) => tx`
    select min(x.predicate) from unnest(${[...group]}::text[]) a(id) cross join lateral (
      select c.predicate from claim c
      where ${anchorOf(tx, dir)} = a.id and c.object_id is not null and c.predicate ${cond}
      order by c.predicate limit 1) x`;
  const rows = await tx<{ predicate: string }[]>`
    with recursive p(predicate) as (
      (${next(tx`>= ${from}::text`)})
      union all
      select (${next(tx`> p.predicate`)}) from p where p.predicate is not null
    )
    select predicate from p where predicate is not null`;
  return rows.map((r) => r.predicate);
}

interface Key {
  predicate: string;
  /** Raw other id: the position in the listing. */
  pos: string;
  /** Canonical other id: the fold key. */
  other: string;
  /** The same fold key was already listed at a smaller raw id. */
  seen: boolean;
  /** Where to continue the predicate after this batch; null when it is exhausted. */
  upto: string | null;
}

/** The next keys of each predicate after a raw other id, `batch` claims per anchor at most. */
async function nextKeys(tx: Tx, group: readonly string[], dir: Dir, from: readonly EdgeKey[], batch: number): Promise<Key[]> {
  const anchorCol = anchorOf(tx, dir);
  const otherCol = otherOf(tx, dir);
  return tx<Key[]>`
    with scan as materialized (
      select f.predicate, a.id as anchor, x.other
      from unnest(${from.map((k) => k.predicate)}::text[], ${from.map((k) => k.other)}::text[]) f(predicate, after)
      cross join unnest(${[...group]}::text[]) a(id)
      cross join lateral (
        select ${otherCol} as other from claim c
        where ${anchorCol} = a.id and c.predicate = f.predicate and c.object_id is not null and ${otherCol} > f.after
        order by ${otherCol} limit ${batch}) x
    ),
    -- An anchor that filled its batch may have more: the keys are complete up to its last one.
    cut as (
      select predicate, min(last) as upto
      from (select predicate, max(other) as last from scan group by predicate, anchor having count(*) >= ${batch}) f
      group by predicate
    ),
    keys as (
      select distinct s.predicate, s.other as pos, coalesce(m.root, s.other) as other, cut.upto
      from scan s left join cut on cut.predicate = s.predicate left join entity_merge m on m.member = s.other
      where cut.upto is null or s.other <= cut.upto
    )
    select k.predicate, k.pos, k.other, k.upto,
           (k.other <> k.pos or exists (select 1 from entity_merge m where m.root = k.pos)) and exists (
             select 1
             from (select k.other as id union all select m.member from entity_merge m where m.root = k.other) o
             cross join unnest(${[...group]}::text[]) a(id)
             cross join lateral (
               select 1 from claim c
               where ${anchorCol} = a.id and c.predicate = k.predicate and ${otherCol} = o.id and c.object_id is not null
               limit 1) x
             where o.id < k.pos
           ) as seen
    from keys k
    order by k.predicate, k.pos`;
}

/** Folds the claims behind these keys of the group's root (group[0]). */
async function foldKeys(tx: Tx, group: readonly string[], dir: Dir, keys: readonly Key[]): Promise<PagedRow[]> {
  if (keys.length === 0) return [];
  const root = group[0]!;
  const anchorCol = anchorOf(tx, dir);
  const from = tx`unnest(${keys.map((k) => k.predicate)}::text[], ${keys.map((k) => k.other)}::text[]) k(predicate, other)
    cross join lateral (select k.other as id union all select m.member from entity_merge m where m.root = k.other) o
    cross join unnest(${[...group]}::text[]) a(id)
    cross join ${claimsWhere(tx, tx`${anchorCol} = a.id and c.predicate = k.predicate and ${otherOf(tx, dir)} = o.id and c.object_id is not null`)} c`;
  const rows = await tx<FoldedRow[]>`
    with cand as (${candidates(tx, dir, from, tx`${root}::text`, tx`${anchorCol} = ${root}::text`)}),
    ${foldTail(tx)}`;
  const byKey = new Map<string, FoldedRow[]>();
  for (const row of rows) {
    const key = `${row.predicate} ${row.other}`;
    const group = byKey.get(key) ?? [];
    group.push(row);
    byKey.set(key, group);
  }
  return keys.flatMap((k) => (byKey.get(`${k.predicate} ${k.other}`) ?? []).map((row) => ({ ...row, pos: k.pos })));
}

/** Up to `limit` folded edges of each predicate after its position, in listing order. */
async function fillPages(tx: Tx, group: readonly string[], dir: Dir, from: readonly EdgeKey[], limit: number): Promise<PagedRow[]> {
  const pages = new Map<string, PagedRow[]>(from.map((k) => [k.predicate, []]));
  let open = [...from];
  // Longer steps after a short one: a stretch of retracted or hidden edges is crossed quickly.
  for (let batch = limit; open.length > 0; batch = Math.min(batch * 4, 5000)) {
    const keys = await nextKeys(tx, group, dir, open, batch);
    for (const r of await foldKeys(tx, group, dir, keys.filter((k) => !k.seen))) pages.get(r.predicate)!.push(r);
    const upto = new Map(keys.map((k) => [k.predicate, k.upto]));
    open = open.flatMap(({ predicate }) => {
      const other = upto.get(predicate);
      return other && pages.get(predicate)!.length < limit ? [{ predicate, other }] : [];
    });
  }
  return [...pages.values()].flatMap((rows) => rows.slice(0, limit));
}

export interface EdgePageOptions {
  /** Canonical (un-merged) root id. */
  root: string;
  dir: Dir;
  predicates?: readonly string[] | undefined;
  after: EdgeKey | null;
  limit: number;
}

/** One page of a root's folded edges, by predicate and then raw other id (see the module comment). */
export async function foldEdgePage(tx: Tx, { root, dir, predicates, after, limit }: EdgePageOptions): Promise<PagedRow[]> {
  const group = await anchorGroup(tx, root);
  const rows: PagedRow[] = [];
  for (const predicate of await edgePredicates(tx, group, dir, after?.predicate)) {
    if (predicates && !predicates.includes(predicate)) continue;
    const other = predicate === after?.predicate ? after.other : '';
    if (after?.episode !== undefined && predicate === after.predicate) {
      const [m] = await tx<{ root: string }[]>`select root from entity_merge where member = ${other}`;
      const tail = await foldKeys(tx, group, dir, [{ predicate, pos: other, other: m?.root ?? other, seen: false, upto: null }]);
      rows.push(...tail.filter((r) => episode(r.value) > after.episode!).slice(0, limit - rows.length));
      if (rows.length >= limit) break;
    }
    rows.push(...(await fillPages(tx, group, dir, [{ predicate, other }], limit - rows.length)));
    if (rows.length >= limit) break;
  }
  return rows;
}

export interface EdgeGroups {
  /** At most `perPredicate` folded edges per predicate, in listing order. */
  rows: PagedRow[];
  /** Folded edge count per predicate (every predicate with at least one edge), up to MAX_EDGE_COUNT. */
  counts: Record<string, number>;
  /** The predicates that have more edges than `counts` says. */
  capped: string[];
}

/** The first `perPredicate` folded edges of each predicate, plus each predicate's total. */
export async function foldEdgeGroups(
  tx: Tx,
  opts: { root: string; dir: Dir; perPredicate: number; predicates?: readonly string[] | undefined },
): Promise<EdgeGroups> {
  const { root, dir, perPredicate } = opts;
  const group = await anchorGroup(tx, root);
  const predicates = (await edgePredicates(tx, group, dir)).filter((p) => !opts.predicates || opts.predicates.includes(p));
  if (predicates.length === 0) return { rows: [], counts: {}, capped: [] };
  const rows = await fillPages(tx, group, dir, predicates.map((predicate) => ({ predicate, other: '' })), perPredicate);
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.predicate] = (counts[r.predicate] ?? 0) + 1;
  // A short page already holds every edge of its predicate.
  const full = Object.keys(counts).filter((p) => counts[p] === perPredicate);
  const { totals, capped } = await countEdges(tx, group, dir, full);
  return { rows, counts: { ...counts, ...totals }, capped };
}

async function countEdges(tx: Tx, group: readonly string[], dir: Dir, predicates: readonly string[]) {
  const totals: Record<string, number> = {};
  if (predicates.length === 0) return { totals, capped: [] };
  const anchorCol = anchorOf(tx, dir);
  const otherCol = otherOf(tx, dir);
  // One anchor is compared with `=`, so the index delivers its edges in order and the scan stops at the cap.
  const isAnchor = group.length === 1 ? tx`${anchorCol} = ${group[0]!}` : tx`${anchorCol} = any(${[...group]}::text[])`;
  const over = await tx<{ predicate: string }[]>`
    select p.predicate from unnest(${[...predicates]}::text[]) p(predicate)
    where (select count(*) from (
      select distinct on (${otherCol}) 1 from claim c
      where ${isAnchor} and c.predicate = p.predicate and c.object_id is not null
      order by ${otherCol} limit ${MAX_EDGE_COUNT + 1}) x) > ${MAX_EDGE_COUNT}`;
  const capped = over.map((r) => r.predicate);
  for (const p of capped) totals[p] = MAX_EDGE_COUNT;
  const exact = predicates.filter((p) => !capped.includes(p));
  if (exact.length) {
    const rows = await tx<{ predicate: string; n: number }[]>`
      with keys as (
        select c.predicate, coalesce(m.root, ${otherCol}) as other, rebox_episode(c.object_id, c.value) as episode, bool_or(c.retract) as any_retract, array_agg(c.id) as ids
        from claim c left join entity_merge m on m.member = ${otherCol}
        where ${isAnchor} and c.predicate = any(${exact}::text[]) and c.object_id is not null
        group by 1, 2, 3
      ),
      -- Entity RLS is home_layer = any(rebox_visible()), and home_layer is a not-null reference to
      -- layer (which has no RLS). So when every layer is visible, so is every entity, and the
      -- per-key visibility probe can be skipped (one pass over a handful of layer rows instead).
      vis(all_entities) as (select not exists (select 1 from layer where not (id = any(rebox_visible()))))
      select k.predicate, count(*)::int as n
      from keys k
      where ((select v.all_entities from vis v) or exists (select 1 from entity e where e.id = k.other offset 0))
        and (not k.any_retract or not coalesce((
          select x.retract from (
            select c.retract, ${rankCols(tx, tx`${anchorCol} = ${group[0]!}::text`)}
            from claim c
            join layer l on l.id = c.layer_id
            left join worker wk on wk.id = c.worker_id
            where c.id = any(k.ids) and ${standing(tx)}
          ) x
          order by ${winnerOrder(tx)}
          limit 1), true))
      group by k.predicate`;
    for (const r of rows) {
      totals[r.predicate] = Math.min(r.n, MAX_EDGE_COUNT);
      if (r.n > MAX_EDGE_COUNT) capped.push(r.predicate);
    }
  }
  return { totals, capped };
}
