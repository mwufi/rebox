/**
 * What a space knows, as filters, columns and an order for POST /v0/query (CONTRACTS §21), so "in the
 * deal pipeline, not touched in 60 days, and worked at Stripe" is one question.
 *
 * Row-level security decides what these read: a caller outside the space gets "no such pipeline".
 */
import { z } from 'zod';
import type { Frag, Tx } from '../db.js';
import { isIsoDate } from '../dates.js';
import { entityRefs, type EntityRef } from '../entities.js';
import { validation, type ErrorDetail } from '../errors.js';
import { likeEscape } from '../sqlfrag.js';
import { TEAM_LAYER } from './access.js';
import { idParam } from './util.js';
import { entriesIn, holdsEntries, isNumeric, type Field } from './values.js';

const space = z.enum(['team', 'me']).default('team');
const date = z.string().refine(isIsoDate, 'must be an ISO date');

const spec = z.union([
  /** In the space at all, or not. */
  z.object({ space, tracked: z.boolean() }).strict(),
  /** Has a card on the pipeline (in one of `stages`, when given), or with `not` has none. */
  z.object({ space, pipeline: idParam, stages: z.array(idParam).min(1).max(50).optional(), not: z.boolean().default(false) }).strict(),
  /** Owned by this account; null = by nobody. */
  z.object({ space, owner: z.string().max(64).nullable() }).strict(),
  /** In the space, with or without a note, call or meeting since this day. */
  z.object({ space, touched_since: date, not: z.boolean().default(false) }).strict(),
  z
    .object({
      space,
      field: idParam,
      /** One of these: option ids, account ids, or plain values. */
      in: z.array(z.union([z.string().max(200), z.number(), z.boolean()])).min(1).max(100).optional(),
      gte: z.union([z.string(), z.number()]).optional(),
      lte: z.union([z.string(), z.number()]).optional(),
      contains: z.string().min(1).max(200).optional(),
      empty: z.boolean().optional(),
    })
    .strict()
    .refine((f) => [f.in, f.gte, f.lte, f.contains, f.empty].some((x) => x !== undefined), 'field needs one of in, gte, lte, contains, empty'),
]);
export const crmFilterSchema = z.object({ crm: spec }).strict();
export type CrmFilter = z.infer<typeof spec>;

const BUILT_IN = ['owner', 'last_touch', 'pipelines'] as const;
const column = z.object({ space, crm: z.union([z.enum(BUILT_IN), idParam]) });
export const crmColumnSchema = column.strict();
export const crmSortSchema = column.extend({ order: z.enum(['asc', 'desc']).default('asc') }).strict();
export type CrmColumn = z.infer<typeof crmColumnSchema>;
export type CrmSort = z.infer<typeof crmSortSchema>;

export interface CrmParts {
  filters: readonly { index: number; f: CrmFilter }[];
  columns: readonly CrmColumn[];
  sort: CrmSort | null;
}

/** The fields and pipelines a request names, which only the database knows. */
export interface CrmNames {
  fields: Map<string, Field & { space: string }>;
  pipelines: Map<string, { name: string; space: string }>;
  stages: Map<string, string>;
}

const layerOf = (tx: Tx, s: 'team' | 'me'): Frag =>
  s === 'team' ? tx`${TEAM_LAYER}` : tx`(select v.id from unnest(rebox_visible()) as v(id) where v.id like 'user/%/crm')`;

/** Looks up what the request names, and rejects what is not there for this caller. */
export async function crmNames(tx: Tx, q: CrmParts): Promise<CrmNames> {
  const none: CrmNames = { fields: new Map(), pipelines: new Map(), stages: new Map() };
  if (q.filters.length === 0 && q.columns.length === 0 && !q.sort) return none;
  const [fields, stages] = await Promise.all([
    tx<(Field & { space: string })[]>`
      select id, case when layer_id = ${TEAM_LAYER} then 'team' else 'me' end as space, kind, pipeline_id, name, type, options, target_kind, inverse_name, position from crm_field`,
    tx<{ id: string; name: string; pipeline_id: string; pipeline: string; space: string }[]>`
      select st.id, st.name, p.id as pipeline_id, p.name as pipeline, case when p.layer_id = ${TEAM_LAYER} then 'team' else 'me' end as space
      from crm_stage st join crm_pipeline p on p.id = st.pipeline_id`,
  ]);
  const names: CrmNames = {
    fields: new Map(fields.filter((f) => f.kind !== null).map((f) => [f.id, f])),
    pipelines: new Map(stages.map((st) => [st.pipeline_id, { name: st.pipeline, space: st.space }])),
    stages: new Map(stages.map((st) => [st.id, st.name])),
  };
  const details: ErrorDetail[] = [];
  for (const { index, f } of q.filters) {
    if ('pipeline' in f && names.pipelines.get(f.pipeline)?.space !== f.space) details.push({ index, message: 'no such pipeline' });
    if ('field' in f) {
      const field = names.fields.get(f.field);
      if (!field || field.space !== f.space) details.push({ index, message: 'no such field' });
      else if (numeric(field) && [f.gte, f.lte].some((x) => typeof x === 'string')) details.push({ index, message: `${field.name} compares with numbers` });
    }
  }
  for (const c of [...q.columns, ...(q.sort ? [q.sort] : [])]) {
    if (!builtIn(c.crm) && names.fields.get(c.crm)?.space !== c.space) details.push({ index: -1, message: 'no such field' });
  }
  if (details.length) throw validation(details);
  return names;
}

const builtIn = (c: string): c is (typeof BUILT_IN)[number] => (BUILT_IN as readonly string[]).includes(c);
const numeric = (f: Field) => isNumeric(f.type);
const and = (tx: Tx, parts: Frag[]) => parts.reduce((acc, p) => tx`${acc} and ${p}`);

/** Rows that say yes to `f`, as `<table> where …`; `id` is the column that holds the entity. */
function source(tx: Tx, f: CrmFilter, names: CrmNames): { from: Frag; id: Frag } {
  const layer = layerOf(tx, f.space);
  if ('pipeline' in f) {
    const stages = f.stages ? tx`and x.stage_id = any(${f.stages}::text[])` : tx``;
    return { from: tx`crm_card x where x.layer_id = ${layer} and x.pipeline_id = ${f.pipeline} ${stages}`, id: tx`x.entity_id` };
  }
  if ('field' in f) return { from: tx`crm_value x where x.layer_id = ${layer} and x.field_id = ${f.field} and ${valueCondition(tx, f, names.fields.get(f.field)!)}`, id: tx`x.subject` };
  const record = tx`crm_record x where x.layer_id = ${layer}`;
  if ('owner' in f) return { from: tx`${record} and x.owner is not distinct from ${f.owner}::text`, id: tx`x.entity_id` };
  if ('touched_since' in f) {
    const since = tx`x.last_touch_at >= ${f.touched_since}::timestamptz`;
    return { from: f.not ? tx`${record} and (x.last_touch_at is null or not ${since})` : tx`${record} and ${since}`, id: tx`x.entity_id` };
  }
  return { from: record, id: tx`x.entity_id` };
}

function valueCondition(tx: Tx, f: Extract<CrmFilter, { field: string }>, field: Field): Frag {
  const parts: Frag[] = [tx`true`];
  if (f.in) {
    const keys = f.in.map((v) => String(v).toLowerCase());
    parts.push(field.type === 'multi_select' || field.type === 'entries' ? tx`x.value ?| ${f.in.map(String)}::text[]` : tx`x.value_key = any(${keys}::text[])`);
  }
  for (const [op, bound] of [[tx`>=`, f.gte], [tx`<=`, f.lte]] as const) {
    if (bound === undefined) continue;
    parts.push(numeric(field) ? tx`x.value_num ${op} ${Number(bound)}::numeric` : tx`x.value_key ${op} ${String(bound).toLowerCase()}`);
  }
  if (f.contains !== undefined) parts.push(tx`x.value #>> '{}' ilike ${`%${likeEscape(f.contains)}%`}`);
  return and(tx, parts);
}

/** The entities that say yes to `f`, or with `not` the ones that rule themselves out ("not on this pipeline"). */
export function crmSet(tx: Tx, f: CrmFilter, names: CrmNames, canonOf: (tx: Tx, e: Frag) => Frag): { ids: Frag; not: boolean } {
  const { from, id } = source(tx, f, names);
  const not = ('pipeline' in f && f.not) || ('tracked' in f && !f.tracked) || ('field' in f && f.empty === true);
  return { ids: tx`(select ${canonOf(tx, id)} from ${from})`, not };
}

export function crmReason(f: CrmFilter, names: CrmNames): string {
  if ('pipeline' in f) {
    const pipeline = names.pipelines.get(f.pipeline)!.name;
    const stages = f.stages?.map((s) => names.stages.get(s) ?? '?').join(' or ');
    return `${f.not ? 'not ' : ''}in ${pipeline}${stages ? `: ${stages}` : ''}`;
  }
  if ('field' in f) return names.fields.get(f.field)!.name;
  if ('owner' in f) return f.owner === null ? 'no owner' : `owner ${f.owner}`;
  if ('touched_since' in f) return `${f.not ? 'no contact' : 'contact'} since ${f.touched_since.slice(0, 10)}`;
  return f.tracked ? 'in the space' : 'not in the space';
}

/** CTE body `sorted(id, v)`, and whether `v` is a number. */
export function crmSortCte(tx: Tx, s: CrmSort, names: CrmNames, canonOf: (tx: Tx, e: Frag) => Frag): { cte: Frag; numeric: boolean } {
  const layer = layerOf(tx, s.space);
  const from = (id: Frag, v: Frag, table: Frag) => tx`sorted(id, v) as materialized (select ${canonOf(tx, id)}, max(${v}) from ${table} group by 1)`;
  if (s.crm === 'owner') return { cte: from(tx`x.entity_id`, tx`x.owner`, tx`crm_record x where x.layer_id = ${layer}`), numeric: false };
  if (s.crm === 'last_touch') return { cte: from(tx`x.entity_id`, tx`extract(epoch from x.last_touch_at)::numeric`, tx`crm_record x where x.layer_id = ${layer}`), numeric: true };
  if (s.crm === 'pipelines') return { cte: from(tx`x.entity_id`, tx`st.position::numeric`, tx`crm_card x join crm_stage st on st.id = x.stage_id where x.layer_id = ${layer}`), numeric: true };
  const field = names.fields.get(s.crm)!;
  const values = tx`crm_value x where x.layer_id = ${layer} and x.field_id = ${field.id}`;
  if (numeric(field)) return { cte: from(tx`x.subject`, tx`x.value_num`, values), numeric: true };
  // A select sorts in the order its options are listed in.
  if (field.type === 'select') return { cte: from(tx`x.subject`, tx`array_position(${field.options.map((o) => o.id)}::text[], x.value #>> '{}')::numeric`, values), numeric: true };
  return { cte: from(tx`x.subject`, tx`x.value_key`, values), numeric: false };
}

export interface CrmCell {
  items: { value: unknown; entity?: EntityRef; source: string }[];
}

/** Cells per row id, keyed `crm:<column>`; `pipelines` lists `{pipeline, stage, card}`, and a field that holds entries has an item for each, with its `entity`. */
export async function crmCells(tx: Tx, ids: readonly string[], columns: readonly CrmColumn[], names: CrmNames): Promise<Map<string, Record<string, CrmCell>>> {
  const out = new Map<string, Record<string, CrmCell>>(ids.map((id) => [id, {}]));
  for (const which of ['team', 'me'] as const) {
    const wanted = new Set(columns.filter((c) => c.space === which).map((c) => c.crm));
    if (wanted.size === 0) continue;
    const layer = layerOf(tx, which);
    const fields = [...wanted].filter((c) => !builtIn(c));
    const [records, values, cards] = await Promise.all([
      wanted.has('owner') || wanted.has('last_touch')
        ? tx<{ id: string; owner: string | null; last_touch: Date | null }[]>`
            select entity_id as id, owner, last_touch_at as last_touch from crm_record where layer_id = ${layer} and entity_id = any(${[...ids]}::text[])`
        : [],
      tx<{ id: string; field_id: string; value: unknown }[]>`
        select subject as id, field_id, value from crm_value where layer_id = ${layer} and subject = any(${[...ids]}::text[]) and field_id = any(${fields}::text[])`,
      wanted.has('pipelines')
        ? tx<{ id: string; card: string; pipeline: string; stage: string }[]>`
            select c.entity_id as id, c.id as card, c.pipeline_id as pipeline, c.stage_id as stage from crm_card c join crm_pipeline p on p.id = c.pipeline_id
            where c.layer_id = ${layer} and c.entity_id = any(${[...ids]}::text[]) order by p.position, c.created_at`
        : [],
    ]);
    const entries = (v: { field_id: string; value: unknown }) => (holdsEntries(names.fields.get(v.field_id)!.type) ? entriesIn(v.value) : null);
    const refs = await entityRefs(tx, values.flatMap((v) => entries(v) ?? []));
    const put = (id: string, c: string, value: unknown, entity?: EntityRef) => {
      if (value !== null) (out.get(id)![`crm:${c}`] ??= { items: [] }).items.push({ value, ...(entity ? { entity } : {}), source: 'crm' });
    };
    for (const r of records) {
      if (wanted.has('owner')) put(r.id, 'owner', r.owner);
      if (wanted.has('last_touch')) put(r.id, 'last_touch', r.last_touch?.toISOString() ?? null);
    }
    for (const v of values) {
      const held = entries(v);
      if (held) for (const id of held) put(v.id, v.field_id, id, refs.get(id));
      else put(v.id, v.field_id, v.value);
    }
    for (const { id, ...card } of cards) put(id, 'pipelines', card);
  }
  return out;
}
