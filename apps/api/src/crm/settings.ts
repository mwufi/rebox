/** A space's fields, pipelines and stages, and the templates that create them. */
import { z } from 'zod';
import { teamAccounts } from '../auth.js';
import type { Tx } from '../db.js';
import { badRequest, conflict, notFound } from '../errors.js';
import type { Vocab } from '../vocab.js';
import { requireManage, type Person, type Space } from './access.js';
import { TEMPLATES } from './templates.js';
import { ensureSpace, idParam, label, logEvents, newId, parse } from './util.js';
import { COLORS, FIELD_TYPES, holdsEntries, type Field, type Option } from './values.js';

export interface Stage {
  id: string;
  name: string;
  color: string;
  type: 'open' | 'won' | 'lost';
}

const LAYOUTS = ['board', 'list'] as const;
export type Layout = (typeof LAYOUTS)[number];

export interface Pipeline {
  id: string;
  name: string;
  kind: string;
  position: number;
  /** `list`: shown as a list, with each entry on it once. */
  layout: Layout;
  stages: Stage[];
  cards: number;
}

export interface Settings {
  currency: string;
  fields: Field[];
  pipelines: Pipeline[];
}

export async function loadFields(tx: Tx, s: Space): Promise<Field[]> {
  return tx<Field[]>`
    select id, kind, pipeline_id, name, type, options, target_kind, inverse_name, position from crm_field where layer_id = ${s.layer} order by position, created_at, id`;
}

export async function loadSettings(tx: Tx, s: Space): Promise<Settings> {
  const [[space], fields, pipelines] = await Promise.all([
    tx<{ currency: string }[]>`select currency from crm_space where layer_id = ${s.layer}`,
    loadFields(tx, s),
    tx<Pipeline[]>`
      select p.id, p.name, p.kind, p.position, p.layout,
             coalesce((select jsonb_agg(jsonb_build_object('id', st.id, 'name', st.name, 'color', st.color, 'type', st.type) order by st.position)
                       from crm_stage st where st.pipeline_id = p.id), '[]') as stages,
             (select count(*)::int from crm_card c where c.pipeline_id = p.id) as cards
      from crm_pipeline p where p.layer_id = ${s.layer} order by p.position, p.created_at, p.id`,
  ]);
  return { currency: space?.currency ?? 'USD', fields, pipelines };
}

export async function getPipeline(tx: Tx, s: Space, id: string): Promise<Pipeline> {
  const p = (await loadSettings(tx, s)).pipelines.find((x) => x.id === id);
  if (!p) throw notFound('no such pipeline');
  return p;
}

/** Everyone who may own or author things here. */
export async function spacePeople(tx: Tx, s: Space): Promise<Person[]> {
  if (s.id === 'team') return (await teamAccounts(tx)).map(({ id, name, avatar }) => ({ id, name, avatar }));
  return tx<Person[]>`select id, name, avatar from account where id = ${s.account}`;
}

/** The same people, looked up by lowercase id or name (a name two people share finds nobody). */
export function peopleIndex(people: readonly Person[]): Map<string, string> {
  const index = new Map<string, string>();
  const shared = new Set<string>();
  for (const p of people) {
    const name = p.name?.trim().toLowerCase();
    if (!name) continue;
    if (index.has(name)) shared.add(name);
    index.set(name, p.id);
  }
  shared.forEach((n) => index.delete(n));
  for (const p of people) index.set(p.id.toLowerCase(), p.id);
  return index;
}

/** People no longer in the space whose names its notes, tasks and cards still carry. */
export async function formerPeople(tx: Tx, s: Space, current: readonly Person[]): Promise<Person[]> {
  return tx<Person[]>`
    select a.id, a.name, a.avatar from account a
    where a.id <> all(${current.map((p) => p.id)}::text[]) and a.id in (
      select owner from crm_record where layer_id = ${s.layer} and owner is not null
      union select owner from crm_card where layer_id = ${s.layer} and owner is not null
      union select author from crm_note where layer_id = ${s.layer}
      union select assignee from crm_task where layer_id = ${s.layer} and assignee is not null
      union select account_id from crm_tie where layer_id = ${s.layer}
      union select account_id from crm_meeting where layer_id = ${s.layer})
    order by a.id`;
}

const color = z.enum(COLORS);
const optionInput = z.object({ id: z.string().max(40).optional(), label: label(100), color: color.default('slate') }).strict();
const options = z.array(optionInput).max(500);

function toOptions(input: z.infer<typeof options>): Option[] {
  const seen = new Set<string>();
  return input.map((o) => {
    const key = o.label.toLowerCase();
    if (seen.has(key)) throw badRequest(`options: ${JSON.stringify(o.label)} is there twice`);
    seen.add(key);
    return { id: o.id ?? newId(), label: o.label, color: o.color };
  });
}

const fieldInput = z
  .object({
    kind: z.string().optional(),
    pipeline_id: idParam.optional(),
    name: label(100),
    type: z.enum(FIELD_TYPES),
    options: options.default([]),
    target_kind: z.string().nullish(),
    inverse_name: label(100).nullish(),
  })
  .strict()
  .refine((f) => (f.kind === undefined) !== (f.pipeline_id === undefined), 'give either a kind or a pipeline_id')
  .refine((f) => holdsEntries(f.type) || !(f.target_kind || f.inverse_name), 'target_kind and inverse_name are for fields that hold entries');

export async function createField(tx: Tx, s: Space, vocab: Vocab, body: unknown, importId: string | null = null): Promise<Field> {
  requireManage(s);
  const f = parse(fieldInput, body);
  if (f.kind !== undefined && !vocab.kinds.has(f.kind)) throw badRequest(`kind: unknown kind ${JSON.stringify(f.kind)}`);
  if (f.target_kind && !vocab.kinds.has(f.target_kind)) throw badRequest(`target_kind: unknown kind ${JSON.stringify(f.target_kind)}`);
  if (f.pipeline_id) await getPipeline(tx, s, f.pipeline_id);
  await ensureSpace(tx, s);
  const [taken] = await tx`
    select 1 from crm_field where layer_id = ${s.layer} and lower(name) = lower(${f.name})
      and kind is not distinct from ${f.kind ?? null} and pipeline_id is not distinct from ${f.pipeline_id ?? null}`;
  if (taken) throw conflict(`there is already a field called ${f.name}`);
  const [row] = await tx<Field[]>`
    insert into crm_field (id, layer_id, kind, pipeline_id, name, type, options, target_kind, inverse_name, position, import_id, created_by)
    values (${newId()}, ${s.layer}, ${f.kind ?? null}, ${f.pipeline_id ?? null}, ${f.name}, ${f.type}, ${tx.json(toOptions(f.options) as never)},
            ${f.target_kind ?? null}, ${f.inverse_name ?? null},
            (select coalesce(max(position), -1) + 1 from crm_field where layer_id = ${s.layer}), ${importId}, ${s.account})
    returning id, kind, pipeline_id, name, type, options, target_kind, inverse_name, position`;
  return row!;
}

const fieldPatch = z.object({ name: label(100).optional(), options: options.optional(), inverse_name: label(100).nullable().optional(), position: z.number().int().min(0).optional() }).strict();

export async function updateField(tx: Tx, s: Space, id: string, body: unknown): Promise<Field> {
  requireManage(s);
  const patch = parse(fieldPatch, body);
  const field = (await loadFields(tx, s)).find((f) => f.id === id);
  if (!field) throw notFound('no such field');
  if (patch.name !== undefined) await tx`update crm_field set name = ${patch.name} where id = ${id}`;
  if (patch.inverse_name !== undefined) {
    if (!holdsEntries(field.type)) throw badRequest('inverse_name: is for fields that hold entries');
    await tx`update crm_field set inverse_name = ${patch.inverse_name} where id = ${id}`;
  }
  if (patch.options !== undefined) {
    const next = toOptions(patch.options);
    await tx`update crm_field set options = ${tx.json(next as never)} where id = ${id}`;
    const gone = field.options.filter((o) => !next.some((n) => n.id === o.id)).map((o) => o.id);
    for (const option of gone) {
      if (field.type === 'select') await tx`delete from crm_value where field_id = ${id} and value = to_jsonb(${option}::text)`;
      else await tx`update crm_value set value = value - ${option}::text where field_id = ${id} and value ? ${option}`;
    }
    if (gone.length) await tx`delete from crm_value where field_id = ${id} and value = '[]'::jsonb`;
  }
  if (patch.position !== undefined) await reorder(tx, s, 'crm_field', id, patch.position);
  return (await loadFields(tx, s)).find((f) => f.id === id)!;
}

async function reorder(tx: Tx, s: Space, table: 'crm_field' | 'crm_pipeline', id: string, position: number) {
  await tx`
    with o as (
      select id, row_number() over (order by case when id = ${id} then ${position} - 0.5 else rn end) - 1 as pos
      from (select id, (row_number() over (partition by id = ${id} order by position, created_at, id) - 1)::numeric as rn
            from ${tx(table)} where layer_id = ${s.layer}) x
    )
    update ${tx(table)} t set position = o.pos from o where o.id = t.id`;
}

export async function deleteField(tx: Tx, s: Space, id: string): Promise<void> {
  requireManage(s);
  const r = await tx`delete from crm_field where layer_id = ${s.layer} and id = ${id}`;
  if (r.count === 0) throw notFound('no such field');
}

const stageInput = z.object({ id: idParam.optional(), name: label(100), color: color.default('slate'), type: z.enum(['open', 'won', 'lost']).default('open') }).strict();
const stages = z.array(stageInput).min(1).max(50);
const pipelineInput = z.object({ name: label(100), kind: z.string(), layout: z.enum(LAYOUTS).default('board'), stages: stages.optional() }).strict();

const DEFAULT_STAGES: z.input<typeof stages> = [
  { name: 'To do', color: 'slate' },
  { name: 'In progress', color: 'blue' },
  { name: 'Done', color: 'green', type: 'won' },
];

export async function createPipeline(tx: Tx, s: Space, vocab: Vocab, body: unknown): Promise<Pipeline> {
  requireManage(s);
  const p = parse(pipelineInput, body);
  if (!vocab.kinds.has(p.kind)) throw badRequest(`kind: unknown kind ${JSON.stringify(p.kind)}`);
  await ensureSpace(tx, s);
  const id = newId();
  await tx`
    insert into crm_pipeline (id, layer_id, name, kind, layout, position, created_by)
    values (${id}, ${s.layer}, ${p.name}, ${p.kind}, ${p.layout}, (select coalesce(max(position), -1) + 1 from crm_pipeline where layer_id = ${s.layer}), ${s.account})`;
  await saveStages(tx, s, id, [], p.stages ?? stages.parse(DEFAULT_STAGES));
  return getPipeline(tx, s, id);
}

async function saveStages(tx: Tx, s: Space, pipeline: string, before: readonly Stage[], next: z.infer<typeof stages>) {
  const kept = new Set(next.flatMap((x) => (x.id ? [x.id] : [])));
  for (const id of kept) if (!before.some((b) => b.id === id)) throw badRequest(`stages: no such stage ${id}`);
  if (kept.size !== next.filter((x) => x.id).length) throw badRequest('stages: a stage is there twice');
  const gone = before.filter((b) => !kept.has(b.id)).map((b) => b.id);
  if (gone.length) {
    const [used] = await tx<{ name: string }[]>`
      select st.name from crm_stage st where st.id = any(${gone}::text[]) and exists (select 1 from crm_card c where c.stage_id = st.id) limit 1`;
    if (used) throw conflict(`${used.name} still has cards; move them to another stage first`);
    await tx`delete from crm_stage where id = any(${gone}::text[])`;
  }
  for (const [position, st] of next.entries()) {
    if (st.id) await tx`update crm_stage set name = ${st.name}, color = ${st.color}, type = ${st.type}, position = ${position} where id = ${st.id}`;
    else
      await tx`
        insert into crm_stage (id, layer_id, pipeline_id, name, color, type, position)
        values (${newId()}, ${s.layer}, ${pipeline}, ${st.name}, ${st.color}, ${st.type}, ${position})`;
  }
}

const pipelinePatch = z.object({ name: label(100).optional(), layout: z.enum(LAYOUTS).optional(), stages: stages.optional(), position: z.number().int().min(0).optional() }).strict();

export async function updatePipeline(tx: Tx, s: Space, id: string, body: unknown): Promise<Pipeline> {
  requireManage(s);
  const patch = parse(pipelinePatch, body);
  const before = await getPipeline(tx, s, id);
  if (patch.name !== undefined) await tx`update crm_pipeline set name = ${patch.name} where id = ${id}`;
  if (patch.layout !== undefined) await tx`update crm_pipeline set layout = ${patch.layout} where id = ${id}`;
  if (patch.stages) await saveStages(tx, s, id, before.stages, patch.stages);
  if (patch.position !== undefined) await reorder(tx, s, 'crm_pipeline', id, patch.position);
  return getPipeline(tx, s, id);
}

export async function deletePipeline(tx: Tx, s: Space, id: string): Promise<void> {
  requireManage(s);
  const p = await getPipeline(tx, s, id);
  await tx`delete from crm_value v using crm_field f where f.id = v.field_id and f.pipeline_id = ${id}`;
  await tx`delete from crm_card where pipeline_id = ${id}`;
  await tx`delete from crm_pipeline where id = ${id}`;
  await logEvents(tx, s, [{ verb: 'pipeline_deleted', data: { name: p.name, cards: p.cards } }]);
}

const spacePatch = z.object({ currency: z.string().regex(/^[A-Z]{3}$/, 'must be a three-letter code') }).strict();

export async function updateSpace(tx: Tx, s: Space, body: unknown): Promise<Settings> {
  requireManage(s);
  const patch = parse(spacePatch, body);
  await ensureSpace(tx, s);
  await tx`update crm_space set currency = ${patch.currency} where layer_id = ${s.layer}`;
  return loadSettings(tx, s);
}

const templateInput = z.object({ template: z.string() }).strict();

/** Adds a template's pipelines and fields; ones already there by name are left alone. */
export async function applyTemplate(tx: Tx, s: Space, vocab: Vocab, body: unknown): Promise<Settings> {
  requireManage(s);
  const { template } = parse(templateInput, body);
  const t = TEMPLATES.find((x) => x.id === template);
  if (!t || !t.kinds.every((k) => vocab.kinds.has(k))) throw notFound('no such template');
  await ensureSpace(tx, s);
  const had = await loadSettings(tx, s);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  for (const f of t.fields) if (!had.fields.some((x) => x.kind === f.kind && same(x.name, f.name))) await createField(tx, s, vocab, f);
  for (const { fields, ...p } of t.pipelines) {
    if (had.pipelines.some((x) => same(x.name, p.name))) continue;
    const made = await createPipeline(tx, s, vocab, p);
    for (const f of fields) await createField(tx, s, vocab, { ...f, pipeline_id: made.id });
  }
  return loadSettings(tx, s);
}
