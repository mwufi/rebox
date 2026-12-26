/** Notes (and logged calls, meetings and emails), tasks, ties and the activity list. */
import { z } from 'zod';
import { forbidden } from '../auth.js';
import type { Tx } from '../db.js';
import type { EntityRef } from '../entities.js';
import { badRequest, notFound } from '../errors.js';
import { decodeCursor, encodeCursor } from '../cursor.js';
import { isIsoDate } from '../dates.js';
import type { Space } from './access.js';
import { refsWithLabels, track, visibleEntity } from './entries.js';
import { peopleIndex, spacePeople } from './settings.js';
import { accountId, ensureSpace, entityIdParam, idParam, label, logEvents, newId, parse } from './util.js';

const entries = z.array(entityIdParam).max(50);
const isoTime = z.string().refine(isIsoDate, 'must be a date');
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must look like 2026-01-31').refine(isIsoDate, 'must be a date');

export interface Note {
  id: string;
  type: 'note' | 'call' | 'meeting' | 'email';
  body: string;
  happened_at: string;
  author: string;
  /** The assistant that wrote it for them. */
  via: string | null;
  entries: EntityRef[];
  created_at: string;
  updated_at: string;
}

interface NoteRow {
  id: string;
  type: Note['type'];
  body: string;
  happened_at: Date;
  author: string;
  via: string | null;
  created_at: Date;
  updated_at: Date;
  entity_ids: string[];
}

export async function loadNotes(tx: Tx, s: Space, f: { entity?: string; id?: string; before?: { at: string; id: string } | null; limit: number }): Promise<Note[]> {
  const rows = await tx<NoteRow[]>`
    select n.id, n.type, n.body, n.happened_at, n.author, n.via, n.created_at, n.updated_at,
           array(select x.entity_id from crm_note_entry x where x.note_id = n.id order by x.entity_id) as entity_ids
    from crm_note n
    where n.layer_id = ${s.layer}
      ${f.id ? tx`and n.id = ${f.id}` : tx``}
      ${f.entity ? tx`and n.id in (select x.note_id from crm_note_entry x where x.layer_id = ${s.layer} and x.entity_id = ${f.entity})` : tx``}
      ${f.before ? tx`and (n.happened_at, n.id) < (${f.before.at}::timestamptz, ${f.before.id})` : tx``}
    order by n.happened_at desc, n.id desc limit ${f.limit}`;
  const refs = await refsWithLabels(tx, s, rows.flatMap((r) => r.entity_ids));
  return rows.map(({ entity_ids, ...r }) => ({
    ...r,
    happened_at: r.happened_at.toISOString(),
    created_at: r.created_at.toISOString(),
    updated_at: r.updated_at.toISOString(),
    entries: entity_ids.map((id) => refs.get(id)!),
  }));
}

const isAtCursor = (v: unknown): v is { at: string; id: string } =>
  typeof v === 'object' && v !== null && typeof (v as { id?: unknown }).id === 'string' && typeof (v as { at?: unknown }).at === 'string' && isIsoDate((v as { at: string }).at);

const pageQuery = z.object({ entity: entityIdParam.optional(), cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });

export async function listNotes(tx: Tx, s: Space, query: unknown) {
  const q = parse(pageQuery, query);
  const entity = q.entity ? (await visibleEntity(tx, q.entity)).id : undefined;
  const notes = await loadNotes(tx, s, { entity, before: decodeCursor(q.cursor, isAtCursor), limit: q.limit + 1 });
  const page = notes.slice(0, q.limit);
  const last = page.at(-1);
  return { notes: page, next: notes.length > q.limit && last ? encodeCursor({ at: last.happened_at, id: last.id }) : null };
}

const noteInput = z
  .object({ type: z.enum(['note', 'call', 'meeting', 'email']).default('note'), body: z.string().trim().min(1).max(50_000), happened_at: isoTime.optional(), entries: entries.min(1) })
  .strict();

export async function addNote(tx: Tx, s: Space, body: unknown): Promise<Note> {
  const input = parse(noteInput, body);
  const about = await track(tx, s, input.entries);
  const id = newId();
  await tx`
    insert into crm_note (id, layer_id, type, body, happened_at, author, via)
    values (${id}, ${s.layer}, ${input.type}, ${input.body}, date_trunc('milliseconds', ${input.happened_at ?? tx`now()`}::timestamptz), ${s.account}, ${s.via ?? null})`;
  await tx`insert into crm_note_entry (layer_id, note_id, entity_id) select ${s.layer}, ${id}, unnest(${about}::text[])`;
  await touch(tx, s, about);
  await logEvents(tx, s, about.map((entity) => ({ entity, verb: 'note', data: { note: id, type: input.type } })));
  return (await loadNotes(tx, s, { id, limit: 1 }))[0]!;
}

/**
 * Recomputes last touch: the newest note, call, meeting or email that has already happened, written
 * down here or in someone's calendar. A note that came in a file says nothing about when anyone was in touch.
 */
export async function touch(tx: Tx, s: Pick<Space, 'layer'>, ids: readonly string[]): Promise<void> {
  await tx`
    update crm_record r set last_touch_at = t.at, last_touch_by = t.author
    from unnest(${[...ids]}::text[]) as e(id)
    left join lateral (
      select * from (
        (select n.happened_at as at, n.author from crm_note_entry x join crm_note n on n.id = x.note_id
         where x.layer_id = ${s.layer} and x.entity_id = e.id and n.import_id is null and n.happened_at <= now() + interval '1 minute'
         order by n.happened_at desc, n.id desc limit 1)
        union all
        (select m.starts_at, m.account_id from crm_meeting m
         where m.layer_id = ${s.layer} and m.entity_id = e.id and m.starts_at <= now() order by m.starts_at desc limit 1)) x
      order by at desc limit 1) t on true
    where r.layer_id = ${s.layer} and r.entity_id = e.id`;
}

async function ownNote(tx: Tx, s: Space, id: string): Promise<Note> {
  const [note] = await loadNotes(tx, s, { id: parse(idParam, id), limit: 1 });
  if (!note) throw notFound('no such note');
  if (note.author !== s.account && !s.canManage) throw forbidden('only its author or a steward may change a note');
  return note;
}

const notePatch = z
  .object({ type: z.enum(['note', 'call', 'meeting', 'email']).optional(), body: z.string().trim().min(1).max(50_000).optional(), happened_at: isoTime.optional(), entries: entries.min(1).optional() })
  .strict();

export async function updateNote(tx: Tx, s: Space, id: string, body: unknown): Promise<Note> {
  const patch = parse(notePatch, body);
  const note = await ownNote(tx, s, id);
  await tx`
    update crm_note set type = ${patch.type ?? note.type}, body = ${patch.body ?? note.body}, happened_at = date_trunc('milliseconds', ${patch.happened_at ?? note.happened_at}::timestamptz), updated_at = now()
    where id = ${id}`;
  const was = note.entries.map((e) => e.id);
  const about = patch.entries ? await track(tx, s, patch.entries) : was;
  if (patch.entries) {
    await tx`delete from crm_note_entry where note_id = ${id} and entity_id <> all(${about}::text[])`;
    await tx`insert into crm_note_entry (layer_id, note_id, entity_id) select ${s.layer}, ${id}, unnest(${about}::text[]) on conflict do nothing`;
  }
  await touch(tx, s, [...new Set([...was, ...about])]);
  return (await loadNotes(tx, s, { id, limit: 1 }))[0]!;
}

export async function deleteNote(tx: Tx, s: Space, id: string): Promise<void> {
  const note = await ownNote(tx, s, id);
  await tx`delete from crm_note where id = ${id}`;
  await tx`delete from crm_event where layer_id = ${s.layer} and verb = 'note' and data->>'note' = ${id}`;
  await touch(tx, s, note.entries.map((e) => e.id));
}

export interface Task {
  id: string;
  title: string;
  due_on: string | null;
  assignee: string | null;
  done_at: string | null;
  created_by: string;
  created_at: string;
  entries: EntityRef[];
}

interface TaskRow {
  id: string;
  title: string;
  due_on: string | null;
  assignee: string | null;
  done_at: Date | null;
  created_by: string;
  created_at: Date;
  entity_ids: string[];
}

export async function loadTasks(tx: Tx, s: Space, f: { entity?: string; id?: string; assignee?: string; status?: 'open' | 'done' | 'all'; limit: number }): Promise<Task[]> {
  const rows = await tx<TaskRow[]>`
    select t.id, t.title, t.due_on::text, t.assignee, t.done_at, t.created_by, t.created_at,
           array(select x.entity_id from crm_task_entry x where x.task_id = t.id order by x.entity_id) as entity_ids
    from crm_task t
    where t.layer_id = ${s.layer}
      ${f.id ? tx`and t.id = ${f.id}` : tx``}
      ${f.entity ? tx`and t.id in (select x.task_id from crm_task_entry x where x.layer_id = ${s.layer} and x.entity_id = ${f.entity})` : tx``}
      ${f.assignee ? tx`and t.assignee = ${f.assignee}` : tx``}
      ${f.status === 'open' ? tx`and t.done_at is null` : f.status === 'done' ? tx`and t.done_at is not null` : tx``}
    order by t.done_at desc nulls first, t.due_on nulls last, t.created_at, t.id limit ${f.limit}`;
  const refs = await refsWithLabels(tx, s, rows.flatMap((r) => r.entity_ids));
  return rows.map(({ entity_ids, ...r }) => ({
    ...r,
    done_at: r.done_at?.toISOString() ?? null,
    created_at: r.created_at.toISOString(),
    entries: entity_ids.map((id) => refs.get(id)!),
  }));
}

const taskQuery = z.object({
  entity: entityIdParam.optional(),
  assignee: accountId.optional(),
  status: z.enum(['open', 'done', 'all']).default('open'),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export async function listTasks(tx: Tx, s: Space, query: unknown) {
  const q = parse(taskQuery, query);
  const entity = q.entity ? (await visibleEntity(tx, q.entity)).id : undefined;
  return { tasks: await loadTasks(tx, s, { ...q, entity }) };
}

const taskInput = z.object({ title: label(500), due_on: day.nullish(), assignee: accountId.nullish(), entries: entries.default([]) }).strict();
const taskPatch = z
  .object({ title: label(500).optional(), due_on: day.nullable().optional(), assignee: accountId.nullable().optional(), done: z.boolean().optional(), entries: entries.optional() })
  .strict();

async function checkAssignee(tx: Tx, s: Space, id: string | null | undefined) {
  if (id && !peopleIndex(await spacePeople(tx, s)).has(id)) throw badRequest('assignee: is not someone in this space');
}

export async function addTask(tx: Tx, s: Space, body: unknown): Promise<Task> {
  const input = parse(taskInput, body);
  await ensureSpace(tx, s);
  await checkAssignee(tx, s, input.assignee);
  const about = await track(tx, s, input.entries);
  const id = newId();
  await tx`
    insert into crm_task (id, layer_id, title, due_on, assignee, created_by)
    values (${id}, ${s.layer}, ${input.title}, ${input.due_on ?? null}, ${input.assignee === undefined ? s.account : input.assignee}, ${s.account})`;
  await tx`insert into crm_task_entry (layer_id, task_id, entity_id) select ${s.layer}, ${id}, unnest(${about}::text[])`;
  await logEvents(tx, s, about.map((entity) => ({ entity, verb: 'task', data: { task: id, title: input.title } })));
  return (await loadTasks(tx, s, { id, limit: 1 }))[0]!;
}

export async function updateTask(tx: Tx, s: Space, id: string, body: unknown): Promise<Task> {
  const patch = parse(taskPatch, body);
  const [task] = await loadTasks(tx, s, { id: parse(idParam, id), limit: 1 });
  if (!task) throw notFound('no such task');
  await checkAssignee(tx, s, patch.assignee);
  await tx`
    update crm_task set
      title = ${patch.title ?? task.title},
      due_on = ${patch.due_on === undefined ? task.due_on : patch.due_on},
      assignee = ${patch.assignee === undefined ? task.assignee : patch.assignee},
      done_at = ${patch.done === undefined ? tx`done_at` : patch.done ? tx`coalesce(done_at, now())` : null},
      done_by = ${patch.done === undefined ? tx`done_by` : patch.done ? tx`coalesce(done_by, ${s.account})` : null}
    where id = ${id}`;
  if (patch.entries) {
    const about = await track(tx, s, patch.entries);
    await tx`delete from crm_task_entry where task_id = ${id} and entity_id <> all(${about}::text[])`;
    await tx`insert into crm_task_entry (layer_id, task_id, entity_id) select ${s.layer}, ${id}, unnest(${about}::text[]) on conflict do nothing`;
  }
  const [after] = await loadTasks(tx, s, { id, limit: 1 });
  if (patch.done && !task.done_at) await logEvents(tx, s, after!.entries.map((e) => ({ entity: e.id, verb: 'task_done', data: { task: id, title: after!.title } })));
  return after!;
}

export async function deleteTask(tx: Tx, s: Space, id: string): Promise<void> {
  const r = await tx`delete from crm_task where layer_id = ${s.layer} and id = ${id}`;
  if (r.count === 0) throw notFound('no such task');
  await tx`delete from crm_event where layer_id = ${s.layer} and verb in ('task', 'task_done') and data->>'task' = ${id}`;
}

const tieInput = z.object({ strength: z.number().int().min(0).max(3), context: z.string().trim().max(1000).nullish() }).strict();

/** Says how well the caller knows this person; strength 0 takes it back. */
export async function setTie(tx: Tx, s: Space, rawId: string, body: unknown): Promise<void> {
  const input = parse(tieInput, body);
  const [id] = await track(tx, s, [rawId]);
  if (input.strength === 0) {
    await tx`delete from crm_tie where layer_id = ${s.layer} and entity_id = ${id!} and account_id = ${s.account}`;
    return;
  }
  await tx`
    insert into crm_tie (layer_id, entity_id, account_id, strength, context)
    values (${s.layer}, ${id!}, ${s.account}, ${input.strength}, ${input.context || null})
    on conflict (layer_id, entity_id, account_id) do update set strength = excluded.strength, context = excluded.context, updated_at = now()`;
}

/** What happened, newest first: for one entry, or in the whole space. */
export async function listActivity(tx: Tx, s: Space, query: unknown) {
  const q = parse(pageQuery, query);
  const entity = q.entity ? (await visibleEntity(tx, q.entity)).id : undefined;
  const before = decodeCursor(q.cursor, isAtCursor);
  // `at` as text keeps its microseconds, which a JS date would drop and the cursor needs.
  const rows = await tx<{ id: string; entity_id: string | null; card_id: string | null; actor: string; verb: string; data: Record<string, unknown>; at: string }[]>`
    select id, entity_id, card_id, actor, verb, data - 'was' as data, to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at from crm_event
    where layer_id = ${s.layer}
      ${entity ? tx`and entity_id = ${entity}` : tx``}
      ${before ? tx`and (at, id) < (${before.at}::timestamptz, ${before.id})` : tx``}
    order by crm_event.at desc, id desc limit ${q.limit + 1}`;
  const page = rows.slice(0, q.limit);
  const refs = await refsWithLabels(tx, s, page.flatMap((r) => (r.entity_id ? [r.entity_id] : [])));
  const last = page.at(-1);
  return {
    events: page.map(({ entity_id, card_id, ...r }) => ({ ...r, card: card_id, entity: entity_id ? refs.get(entity_id)! : null })),
    next: rows.length > q.limit && last ? encodeCursor({ at: last.at, id: last.id }) : null,
  };
}
