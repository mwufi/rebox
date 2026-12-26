/** Cards on a pipeline: one entry's pass through its stages. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Tx } from '../db.js';
import { canonicalIds, type EntityRef } from '../entities.js';
import { ApiError, badRequest, conflict, notFound } from '../errors.js';
import type { Space } from './access.js';
import { refsWithLabels, track } from './entries.js';
import { getPipeline, loadFields, peopleIndex, spacePeople, type Stage } from './settings.js';
import { accountId, entityIdParam, idParam, label, logEvents, newId, parse, type EventInput } from './util.js';
import { entriesIn, holdsEntries, loadValues, parseValues, saveValues, type Field } from './values.js';

export interface Card {
  id: string;
  pipeline_id: string;
  stage_id: string;
  entity: EntityRef;
  title: string | null;
  value: number | null;
  owner: string | null;
  stage_since: string;
  created_by: string;
  created_at: string;
  last_touch_at: string | null;
  /** The earliest open task about the entry. */
  next_task: { id: string; title: string; due_on: string | null } | null;
  values: Record<string, unknown>;
  /** Of what people set on the card: stage, title, value, owner and fields. Send it back with a change to be told when someone else was first. */
  revision: string;
}

const revisionOf = (c: Omit<Card, 'revision'>): string =>
  createHash('sha256')
    .update(JSON.stringify([c.stage_id, c.title, c.value, c.owner, Object.entries(c.values).sort(([a], [b]) => (a < b ? -1 : 1))]))
    .digest('hex')
    .slice(0, 16);

interface CardRow {
  id: string;
  pipeline_id: string;
  stage_id: string;
  entity_id: string;
  title: string | null;
  value: string | null;
  owner: string | null;
  stage_since: Date;
  created_by: string;
  created_at: Date;
  last_touch_at: Date | null;
  next_task: Card['next_task'];
}

export interface CardFilter {
  pipeline?: string;
  entity?: string;
  ids?: readonly string[];
  stage?: string;
  owner?: string;
  /** Most cards per stage, or in all when `entity` or `ids` is given. */
  perStage?: number;
  /** In one stage: cards after this one. */
  after?: string;
}

export async function loadCards(tx: Tx, s: Space, f: CardFilter): Promise<Card[]> {
  const rows = await tx<CardRow[]>`
    select c.*, r.last_touch_at,
           (select jsonb_build_object('id', t.id, 'title', t.title, 'due_on', t.due_on)
            from crm_task_entry x join crm_task t on t.id = x.task_id
            where x.layer_id = c.layer_id and x.entity_id = c.entity_id and t.done_at is null
            order by t.due_on nulls last, t.created_at limit 1) as next_task
    from (
      select c.*, st.position as stage_position, row_number() over (partition by c.stage_id order by c.position, c.id) as rn
      from crm_card c join crm_stage st on st.id = c.stage_id
      where c.layer_id = ${s.layer}
        ${f.pipeline ? tx`and c.pipeline_id = ${f.pipeline}` : tx``}
        ${f.entity ? tx`and c.entity_id = ${f.entity}` : tx``}
        ${f.ids ? tx`and c.id = any(${[...f.ids]}::text[])` : tx``}
        ${f.stage ? tx`and c.stage_id = ${f.stage}` : tx``}
        ${f.owner ? tx`and c.owner = ${f.owner}` : tx``}
        ${f.after ? tx`and (c.position, c.id) > (select a.position, a.id from crm_card a where a.id = ${f.after})` : tx``}
    ) c
    left join crm_record r on r.layer_id = c.layer_id and r.entity_id = c.entity_id
    ${f.perStage ? tx`where c.rn <= ${f.perStage}` : tx``}
    order by c.stage_position, c.position, c.id`;
  const [refs, values] = await Promise.all([refsWithLabels(tx, s, rows.map((r) => r.entity_id)), loadValues(tx, s, rows.map((r) => r.id))]);
  const cards = rows.map((r) => ({
    id: r.id,
    pipeline_id: r.pipeline_id,
    stage_id: r.stage_id,
    entity: refs.get(r.entity_id)!,
    title: r.title,
    value: r.value === null ? null : Number(r.value),
    owner: r.owner,
    stage_since: r.stage_since.toISOString(),
    created_by: r.created_by,
    created_at: r.created_at.toISOString(),
    last_touch_at: r.last_touch_at?.toISOString() ?? null,
    next_task: r.next_task,
    values: values.get(r.id)!,
  }));
  return cards.map((c) => ({ ...c, revision: revisionOf(c) }));
}

const boardQuery = z.object({
  owner: accountId.optional(),
  stage: idParam.optional(),
  after: idParam.optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
});

/** A pipeline's cards by stage, each stage's count and value over all its cards, not only this page's. */
export async function board(tx: Tx, s: Space, pipelineId: string, query: unknown) {
  const q = parse(boardQuery, query);
  const pipeline = await getPipeline(tx, s, pipelineId);
  const [cards, totals] = await Promise.all([
    loadCards(tx, s, { pipeline: pipelineId, stage: q.stage, owner: q.owner, after: q.after, perStage: q.limit }),
    tx<{ stage_id: string; n: number; total: number }[]>`
      select stage_id, count(*)::int as n, coalesce(sum(value), 0)::float8 as total from crm_card
      where pipeline_id = ${pipelineId} ${q.owner ? tx`and owner = ${q.owner}` : tx``} group by 1`,
  ]);
  const of = new Map(totals.map((t) => [t.stage_id, t]));
  return {
    pipeline,
    stages: pipeline.stages.map((st) => ({ id: st.id, count: of.get(st.id)?.n ?? 0, total: of.get(st.id)?.total ?? 0 })),
    cards,
  };
}

const money = z.number().finite().min(-1e15).max(1e15).nullable();
const cardInput = z
  .object({
    entity: entityIdParam,
    stage: idParam.optional(),
    title: label(200).nullish(),
    value: money.optional(),
    owner: accountId.nullish(),
    values: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

function stageOf(stages: readonly Stage[], id: string | undefined): Stage {
  const stage = id === undefined ? stages[0] : stages.find((x) => x.id === id);
  if (!stage) throw badRequest('stage: is not a stage of this pipeline');
  return stage;
}

export async function addCard(tx: Tx, s: Space, pipelineId: string, body: unknown): Promise<Card> {
  const input = parse(cardInput, body);
  const pipeline = await getPipeline(tx, s, pipelineId);
  const stage = stageOf(pipeline.stages, input.stage);
  const people = peopleIndex(await spacePeople(tx, s));
  if (input.owner && !people.has(input.owner)) throw badRequest('owner: is not someone in this space');
  const [entity] = await track(tx, s, [input.entity]);
  if (entity!.split(':')[1] !== pipeline.kind) throw badRequest(`entity: ${pipeline.name} is a pipeline of ${pipeline.kind} entries`);
  if (pipeline.layout === 'list') {
    await lockPipeline(tx, pipelineId);
    const [there] = await tx`select 1 from crm_card where pipeline_id = ${pipelineId} and entity_id = ${entity!} limit 1`;
    if (there) throw conflict(`it is already on ${pipeline.name}`);
  }
  const id = newId();
  await tx`
    insert into crm_card (id, layer_id, pipeline_id, stage_id, entity_id, title, value, owner, position, created_by)
    values (${id}, ${s.layer}, ${pipelineId}, ${stage.id}, ${entity!}, ${input.title ?? null}, ${input.value ?? null},
            ${input.owner === undefined ? s.account : input.owner},
            (select coalesce(min(position), 1) - 1 from crm_card where stage_id = ${stage.id}), ${s.account})`;
  const fields = (await loadFields(tx, s)).filter((f) => f.pipeline_id === pipelineId);
  await saveValues(tx, s, parseValues(fields, input.values, id, { people }));
  await logEvents(tx, s, [{ entity: entity!, card: id, verb: 'card_added', data: { pipeline: pipelineId, pipeline_name: pipeline.name, to: stage.name } }]);
  return (await loadCards(tx, s, { ids: [id] }))[0]!;
}

/** Two people adding the same entry at once wait for each other, so that it is there once. */
const lockPipeline = (tx: Tx, id: string) => tx`select 1 from crm_pipeline where id = ${id} for update`;

const manyInput = z.object({ entities: z.array(entityIdParam).min(1).max(500), stage: idParam.optional() }).strict();

/** One card for each entry that has none on the pipeline yet, first in the stage, owned by the caller. */
export async function addCards(tx: Tx, s: Space, pipelineId: string, body: unknown): Promise<{ added: number; already: number }> {
  const input = parse(manyInput, body);
  const pipeline = await getPipeline(tx, s, pipelineId);
  const stage = stageOf(pipeline.stages, input.stage);
  const entities = [...new Set(await track(tx, s, input.entities))];
  if (entities.some((e) => e.split(':')[1] !== pipeline.kind)) throw badRequest(`entities: ${pipeline.name} is a pipeline of ${pipeline.kind} entries`);
  await lockPipeline(tx, pipelineId);
  const there = await tx<{ entity_id: string }[]>`select distinct entity_id from crm_card where pipeline_id = ${pipelineId} and entity_id = any(${entities}::text[])`;
  const has = new Set(there.map((r) => r.entity_id));
  const cards = entities.filter((e) => !has.has(e)).map((entity) => ({ id: newId(), entity }));
  await tx`
    insert into crm_card (id, layer_id, pipeline_id, stage_id, entity_id, owner, position, created_by)
    select n.id, ${s.layer}, ${pipelineId}, ${stage.id}, n.entity, ${s.account},
           (select coalesce(min(position), 1) from crm_card where stage_id = ${stage.id}) - ${cards.length + 1} + n.at, ${s.account}
    from unnest(${cards.map((c) => c.id)}::text[], ${cards.map((c) => c.entity)}::text[]) with ordinality as n(id, entity, at)`;
  await logEvents(tx, s, cards.map((c) => ({ entity: c.entity, card: c.id, verb: 'card_added', data: { pipeline: pipelineId, pipeline_name: pipeline.name, to: stage.name } })));
  return { added: cards.length, already: has.size };
}

const cardPatch = z
  .object({
    stage: idParam.optional(),
    /** Put the card right before this one; null puts it last. Without it a moved card goes first. */
    before: idParam.nullable().optional(),
    title: label(200).nullable().optional(),
    value: money.optional(),
    owner: accountId.nullable().optional(),
    values: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();
const bulkPatch = z
  .object({
    ids: z.array(idParam).min(1).max(500),
    patch: cardPatch,
    /** By card id: the revision the change was made from. Nothing changes when a card has moved on since. */
    revisions: z.record(z.string(), z.string().max(64)).default({}),
  })
  .strict();

export async function updateCards(tx: Tx, s: Space, body: unknown): Promise<Card[]> {
  const { ids, patch, revisions } = parse(bulkPatch, body);
  const rows = await tx<{ id: string; pipeline_id: string; stage_id: string; entity_id: string; title: string | null; value: string | null; owner: string | null }[]>`
    select id, pipeline_id, stage_id, entity_id, title, value, owner from crm_card
    where layer_id = ${s.layer} and id = any(${ids}::text[]) order by id for update`;
  if (rows.length !== new Set(ids).size) throw notFound('no such card');
  // Read after the lock: whoever else is changing these cards has finished.
  const stale = (Object.keys(revisions).length ? await loadCards(tx, s, { ids }) : []).filter((c) => revisions[c.id] !== undefined && revisions[c.id] !== c.revision);
  if (stale.length) throw new ApiError(409, 'stale', 'This changed since you opened it.', undefined, { cards: stale });
  const pipelineId = rows[0]!.pipeline_id;
  if (rows.some((r) => r.pipeline_id !== pipelineId)) throw badRequest('ids: cards of one pipeline at a time');
  const pipeline = await getPipeline(tx, s, pipelineId);
  const people = peopleIndex(await spacePeople(tx, s));
  const events: EventInput[] = [];
  const log = (r: (typeof rows)[number], verb: string, data: Record<string, unknown>) =>
    events.push({ entity: r.entity_id, card: r.id, verb, data: { pipeline: pipelineId, ...data } });

  if (patch.owner) if (!people.has(patch.owner)) throw badRequest('owner: is not someone in this space');
  if (patch.owner !== undefined) {
    await tx`update crm_card set owner = ${patch.owner} where id = any(${ids}::text[])`;
    for (const r of rows) if (r.owner !== patch.owner) log(r, 'card_owner', { from: r.owner, to: patch.owner });
  }
  if (patch.title !== undefined) await tx`update crm_card set title = ${patch.title} where id = any(${ids}::text[])`;
  if (patch.value !== undefined) {
    await tx`update crm_card set value = ${patch.value} where id = any(${ids}::text[])`;
    for (const r of rows) {
      const from = r.value === null ? null : Number(r.value);
      if (from !== patch.value) log(r, 'card_value', { from, to: patch.value });
    }
  }
  if (patch.stage !== undefined || patch.before !== undefined) {
    if (patch.stage === undefined && rows.length > 1) throw badRequest('before: needs a stage when moving several cards');
    const stage = stageOf(pipeline.stages, patch.stage ?? rows[0]!.stage_id);
    for (const r of rows) {
      const moved = r.stage_id !== stage.id;
      if (!moved && patch.before === undefined) continue;
      const position = await placeAt(tx, stage.id, r.id, patch.before);
      await tx`
        update crm_card set stage_id = ${stage.id}, position = ${position}, stage_since = ${moved ? tx`now()` : tx`stage_since`} where id = ${r.id}`;
      if (moved) log(r, 'card_moved', { from: pipeline.stages.find((x) => x.id === r.stage_id)?.name, to: stage.name });
    }
  }
  if (Object.keys(patch.values).length) {
    const fields = (await loadFields(tx, s)).filter((f) => f.pipeline_id === pipelineId);
    const changed = await saveValues(tx, s, rows.flatMap((r) => parseValues(fields, patch.values, r.id, { people })));
    const row = new Map(rows.map((r) => [r.id, r]));
    for (const c of changed) log(row.get(c.subject)!, 'card_field', { field: c.field.id, from: c.before, to: c.value });
  }
  await logEvents(tx, s, events);
  return loadCards(tx, s, { ids });
}

/** A position in the stage before `before`, at the end (null), or first; makes room when neighbours touch. */
async function placeAt(tx: Tx, stage: string, card: string, before: string | null | undefined, retry = true): Promise<number> {
  if (before === undefined || before === null) {
    const [edge] = await tx<{ lo: number | null; hi: number | null }[]>`
      select min(position) as lo, max(position) as hi from crm_card where stage_id = ${stage} and id <> ${card}`;
    return before === null ? (edge!.hi ?? 0) + 1 : (edge!.lo ?? 1) - 1;
  }
  const [next] = await tx<{ position: number; prev: number | null }[]>`
    select c.position, (select max(p.position) from crm_card p where p.stage_id = ${stage} and p.id <> ${card} and p.position < c.position) as prev
    from crm_card c where c.id = ${before} and c.stage_id = ${stage} and c.id <> ${card}`;
  if (!next) throw badRequest('before: is not a card in that stage');
  const prev = next.prev ?? next.position - 2;
  const middle = (prev + next.position) / 2;
  if (next.position - prev > 1e-3 || !retry) return middle;
  await tx`
    update crm_card c set position = o.rn from (select id, row_number() over (order by position, id) as rn from crm_card where stage_id = ${stage}) o
    where o.id = c.id`;
  return placeAt(tx, stage, card, before, false);
}

/** What a removed card was, kept in its event for `restoreCards`. */
interface Removed {
  pipeline: string;
  stage: string;
  title: string | null;
  value: number | null;
  owner: string | null;
  position: number;
  stage_since: string;
  import_id: string | null;
  created_by: string;
  created_at: string;
  values: Record<string, unknown>;
}

export async function deleteCards(tx: Tx, s: Space, ids: readonly string[]): Promise<number> {
  const cards = await tx<{ id: string; entity_id: string; name: string; was: Omit<Removed, 'values'> }[]>`
    select c.id, c.entity_id, p.name, jsonb_build_object(
      'pipeline', c.pipeline_id, 'stage', c.stage_id, 'title', c.title, 'value', c.value, 'owner', c.owner, 'position', c.position,
      'stage_since', c.stage_since, 'import_id', c.import_id, 'created_by', c.created_by, 'created_at', c.created_at) as was
    from crm_card c join crm_pipeline p on p.id = c.pipeline_id
    where c.layer_id = ${s.layer} and c.id = any(${[...ids]}::text[]) order by c.id for update of c`;
  // Read after the lock: a teammate who was still writing has finished.
  const gone = cards.map((c) => c.id);
  const values = await loadValues(tx, s, gone);
  await tx`delete from crm_value where layer_id = ${s.layer} and subject = any(${gone}::text[])`;
  await tx`delete from crm_card where layer_id = ${s.layer} and id = any(${gone}::text[])`;
  await logEvents(tx, s, cards.map((c) => ({ entity: c.entity_id, card: c.id, verb: 'card_removed', data: { pipeline_name: c.name, was: { ...c.was, values: values.get(c.id) } } })));
  return gone.length;
}

/**
 * Puts removed cards back as they were. A stage that is gone since becomes the first one, and a field,
 * option or entry that is gone is left out. On a list, an entry somebody added again stays as it is.
 */
export async function restoreCards(tx: Tx, s: Space, ids: readonly string[]): Promise<{ restored: number; already: number }> {
  const wanted = [...new Set(ids)];
  const rows = await tx<{ id: string; entity_id: string; was: Removed }[]>`
    select distinct on (card_id) card_id as id, entity_id, data->'was' as was from crm_event
    where layer_id = ${s.layer} and card_id = any(${wanted}::text[]) and verb = 'card_removed' and data ? 'was'
    order by card_id, at desc, id desc`;
  if (rows.length !== wanted.length) throw notFound('no such removed card');
  const fields = await loadFields(tx, s);
  let restored = 0;
  for (const pipelineId of [...new Set(rows.map((r) => r.was.pipeline))].sort()) {
    const pipeline = await getPipeline(tx, s, pipelineId);
    await lockPipeline(tx, pipelineId);
    const there = await tx<{ id: string; entity_id: string }[]>`
      select id, entity_id from crm_card where pipeline_id = ${pipelineId} and (id = any(${wanted}::text[]) or entity_id = any(${rows.map((r) => r.entity_id)}::text[]))`;
    const back = rows.filter((r) => r.was.pipeline === pipelineId && !there.some((c) => c.id === r.id || (pipeline.layout === 'list' && c.entity_id === r.entity_id)));
    if (back.length === 0) continue;
    const cards = back.map(({ id, entity_id, was: { values: _, ...was } }) => ({ ...was, id, entity_id, stage: (pipeline.stages.find((st) => st.id === was.stage) ?? pipeline.stages[0]!).id }));
    await tx`
      insert into crm_card (id, layer_id, pipeline_id, stage_id, entity_id, title, value, owner, position, stage_since, import_id, created_by, created_at)
      select x.id, ${s.layer}, ${pipelineId}, x.stage, x.entity_id, x.title, x.value, x.owner, x.position, x.stage_since, x.import_id, x.created_by, x.created_at
      from jsonb_to_recordset(${tx.json(cards as never)}::jsonb) as x(id text, stage text, entity_id text, title text, value numeric, owner text, position float8,
        stage_since timestamptz, import_id text, created_by text, created_at timestamptz)`;
    const held = back.flatMap((r) => fields.filter((f) => f.pipeline_id === pipelineId && r.was.values[f.id] !== undefined).map((field) => ({ field, subject: r.id, value: r.was.values[field.id] })));
    const entries = await canonicalIds(tx, held.flatMap((v) => (holdsEntries(v.field.type) ? entriesIn(v.value) : [])));
    await saveValues(tx, s, held.map((v) => ({ ...v, value: stillThere(v.field, v.value, entries) })));
    await logEvents(tx, s, back.map((r) => ({ entity: r.entity_id, card: r.id, verb: 'card_restored', data: { pipeline: pipelineId, pipeline_name: pipeline.name } })));
    restored += back.length;
  }
  return { restored, already: wanted.length - restored };
}

function stillThere(field: Field, value: unknown, entries: ReadonlyMap<string, string>): unknown {
  const choice = field.type === 'select' || field.type === 'multi_select';
  if (!choice && !holdsEntries(field.type)) return value;
  const has = (id: string) => (choice ? field.options.some((o) => o.id === id) : entries.has(id));
  if (!Array.isArray(value)) return has(value as string) ? value : null;
  const kept = value.filter(has);
  return kept.length ? kept : null;
}
