/**
 * The set-at-a-time half of a query (CONTRACTS §6): folding one predicate over a set of entities, so a
 * filter, a count or a sort costs a few index lookups per entity in the set, and reading everything of a
 * kind in order without collecting it first.
 *
 * `set` is always the name of a CTE with one column `id`: un-merged entities.
 */
import type { Frag, Tx } from './db.js';
import { rankCols, standing, winnerOrder, type Dir } from './fold.js';
import { privateVisibleLayers } from './sqlfrag.js';
import { isEdge, type Predicate } from './vocab.js';

/**
 * A sort over more entities than this reads the values in order (`walkPage`) where there is an index for it.
 * In a large kind the filters must match more, about the square root of its size, or the walk passes over too
 * many others on its way (query.ts). A name filter is tested on the index itself, so it needs few matches.
 */
export const WALK_MIN = 5_000;
export const WALK_MIN_NAMED = 2_000;
/** In a kind with more entities than this, a sort no index serves needs filters that leave a set small enough to fold. */
export const SORT_MAX = 100_000;
/** The vocabulary can leave `name` out of a kind; the name filter and the default sort work all the same. */
export const NAME = { id: 'name', object_kind: null, cardinality: 'one', meta: {} } as unknown as Predicate;

export const isNumeric = (p: Predicate) => p.meta.value_type === 'int' || p.meta.value_type === 'number';
/** What an attribute sorts by: numbers as numbers, text without case. The numeric form is that of claim_number_idx (0019). */
export const sortValue = (tx: Tx, p: Predicate) =>
  isNumeric(p) ? tx`(case when jsonb_typeof(c.value) = 'number' then c.value::numeric end)` : tx`lower(c.value_text)`;

const anchorOf = (tx: Tx, dir: Dir) => (dir === 'out' ? tx`c.subject` : tx`c.object_id`);
const otherOf = (tx: Tx, dir: Dir) => (dir === 'out' ? tx`c.object_id` : tx`c.subject`);

/** The claims of a predicate about each entity in `set`, their merged-away entities included, as `c`. */
function claimsOver(tx: Tx, set: string, p: Predicate, dir: Dir, targets?: readonly string[]) {
  const other = otherOf(tx, dir);
  const edge = isEdge(p);
  // `offset 0` keeps these lookups per entity, whatever the planner thinks of a predicate it has a million of.
  return tx`
    (select id as root, id as member from ${tx(set)}
     union all
     select s.id, cn.member from ${tx(set)} s cross join lateral (select member from entity_merge where root = s.id offset 0) cn) m
    cross join lateral (
      select c.id, c.layer_id, c.worker_id, c.value, c.value_text, c.valid_from, c.valid_to, c.retract, c.updated_at, ${other} as other
      from claim c
      where ${anchorOf(tx, dir)} = m.member and c.predicate = ${p.id} and c.object_id is ${edge ? tx`not null` : tx`null`}
        ${targets ? tx`and ${other} = any(${[...targets]}::text[])` : tx``}
      offset 0) c`;
}

/**
 * The effective claims of `p` for the entities in `set`, as a subquery with `id`, `value`, `value_text`,
 * `other` (merges followed), `valid_from` and `valid_to`: the same winners as fold.ts. `single` keeps one
 * claim per entity where the predicate allows several.
 */
export function foldedOver(tx: Tx, set: string, p: Predicate, dir: Dir, opts: { targets?: readonly string[]; single?: boolean } = {}): Frag {
  const other = tx`coalesce(oc.root, c.other)`;
  const key = opts.single ? tx`''::text` : isEdge(p) ? tx`${other} || '|' || rebox_episode(c.other, c.value)` : p.cardinality === 'many' ? tx`c.value::text` : tx`''::text`;
  return tx`(
    select w.root as id, w.value, w.value_text, w.other, w.valid_from, w.valid_to
    from (
      select distinct on (x.root, x.fold_key) x.*
      from (
        select m.root, ${key} as fold_key, ${rankCols(tx, tx`m.member = m.root`)}, c.value, c.value_text, ${other} as other, c.valid_from, c.valid_to, c.retract
        from ${claimsOver(tx, set, p, dir, opts.targets)}
        join layer l on l.id = c.layer_id
        left join worker wk on wk.id = c.worker_id
        left join entity_merge oc on oc.member = c.other
        where ${standing(tx)}
      ) x
      order by x.root, x.fold_key, ${winnerOrder(tx)}
    ) w
    where not w.retract)`;
}

/** How many edges of `p` each entity in `set` has, as a subquery with `id` and `v`. */
export function edgeCountsOver(tx: Tx, set: string, p: Predicate, dir: Dir): Frag {
  return tx`(
    select m.root as id, count(distinct (coalesce(oc.root, c.other), rebox_episode(c.other, c.value)))::numeric as v
    from ${claimsOver(tx, set, p, dir)}
    left join entity_merge oc on oc.member = c.other
    where not c.retract and exists (select 1 from entity oe where oe.id = coalesce(oc.root, c.other) offset 0)
    group by 1)`;
}

/** The effective value of `p` for the entity `e`, as it sorts, or null. */
const valueOf = (tx: Tx, p: Predicate) => tx`(
  select case when not x.retract then x.v end
  from (
    select ${rankCols(tx, tx`m.direct`)}, ${sortValue(tx, p)} as v, c.retract
    from (select e.id as member, true as direct union all select cn.member, false from entity_merge cn where cn.root = e.id) m
    cross join lateral (
      select c.id, c.layer_id, c.worker_id, c.value, c.value_text, c.retract, c.updated_at
      from claim c where c.subject = m.member and c.predicate = ${p.id} and c.object_id is null offset 0) c
    join layer l on l.id = c.layer_id
    left join worker wk on wk.id = c.worker_id
    where ${standing(tx)}
  ) x
  order by ${winnerOrder(tx)} limit 1)`;

/** Whether the values of `p` can be read in order from an index: names and numbers. */
export const canWalk = (p: Predicate) => p.id === 'name' || (!isEdge(p) && isNumeric(p));

export interface Walk {
  kind: string;
  p: Predicate;
  order: 'asc' | 'desc';
  /** The last row of the page before. */
  after: { v: string | null; id: string } | null;
  limit: number;
  /** For `name`: patterns it must match. */
  like: readonly string[];
  /** Conditions on the entity `e`, tested before its value is folded. */
  where: Frag;
}

/**
 * `id`, `kind` and `v` of one page of a kind, in the order of an attribute. The values are read from their
 * index in order, public and private ones together, and each entity is kept where its value is the effective
 * one, so the work grows with the rows passed over and not with the size of the kind. Lookups are laterals
 * with `offset 0` and tests end in `is true`, so that Postgres cannot turn them into joins, which would lose
 * the order. The id is worked out first: under row security a condition with a COALESCE in it cannot use an
 * index.
 */
export function walkPage(tx: Tx, w: Walk): Frag {
  const [cmp, dir] = w.order === 'asc' ? [tx`>`, tx`asc`] : [tx`<`, tx`desc`];
  const v = w.after?.v ?? null;
  const last = isNumeric(w.p) ? tx`${v}::text::numeric` : tx`${v}::text`;
  const own = sortValue(tx, w.p);
  const wanted = (value: Frag, text: Frag) =>
    w.like.reduce((acc, pattern) => tx`${acc} and ${text} ilike ${pattern}`, v === null ? tx`` : tx`and ${value} ${cmp}= ${last}`);
  const source =
    w.p.id === 'name'
      ? tx`
        (select s.entity_id as member, lower(s.name) as v from search_name s
         where s.layer_id = any(rebox_visible()) ${wanted(tx`lower(s.name)`, tx`s.name`)} order by lower(s.name) ${dir})
        union all
        (select c.subject, ${own} from claim c
         where c.layer_id = any(${privateVisibleLayers(tx)}) and c.predicate = 'name' and not c.retract ${wanted(own, tx`c.value_text`)}
         order by ${own} ${dir})
        order by v ${dir}`
      : tx`
        select c.subject as member, ${own} as v from claim c
        where c.predicate = ${w.p.id} and c.object_id is null and jsonb_typeof(c.value) = 'number' and not c.retract ${wanted(own, own)}
        order by ${own} ${dir}`;
  return tx`
    select distinct on (n.v, e.id) e.id, e.kind, n.v
    from (${source}) n
    cross join lateral (select coalesce((select root from entity_merge where member = n.member), n.member) as id offset 0) r
    cross join lateral (
      select id, kind from entity where id = r.id and kind = ${w.kind} and merged_into is null offset 0) e
    where true ${v === null ? tx`` : tx`and (n.v ${cmp} ${last} or e.id > ${w.after!.id}::text)`} ${w.where}
      and (${valueOf(tx, w.p)} = n.v) is true
    order by n.v ${dir}, e.id
    limit ${w.limit}`;
}

/** What comes after the last value: the entities of the kind that have none, by id. */
export function restPage(tx: Tx, w: Walk): Frag {
  const [has, takenBack] =
    w.p.id === 'name'
      ? [
          tx`select 1 from search_name s where s.entity_id = e.id and s.layer_id = any(rebox_visible())`,
          tx`select c.subject from claim c where c.layer_id = any(${privateVisibleLayers(tx)}) and c.predicate = 'name' and c.retract`,
        ]
      : [
          tx`select 1 from claim c where c.subject = e.id and c.predicate = ${w.p.id} and c.object_id is null and not c.retract and jsonb_typeof(c.value) = 'number'`,
          tx`select c.subject from claim c where c.predicate = ${w.p.id} and c.object_id is null and c.retract`,
        ];
  return tx`
    select e.id, e.kind, null::text as v
    from entity e
    where e.kind = ${w.kind} and e.merged_into is null ${w.after?.v === null ? tx`and e.id > ${w.after.id}::text` : tx``} ${w.where}
      and (not exists (${has}) or e.id in (${takenBack}))
      and ${valueOf(tx, w.p)} is null
    order by e.id
    limit ${w.limit}`;
}
