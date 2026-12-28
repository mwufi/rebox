/** Who changed what, and taking a change back (CONTRACTS §19). */
import type { Frag, Tx } from './db.js';
import { claimStates, PEOPLE_WORKER, recordEdits, type Author, type ClaimKey } from './edits.js';
import { entityRefs, mergedFrom, type EntityRef } from './entities.js';
import { conflict, notFound } from './errors.js';

interface State {
  value: unknown;
  valid_from: string | null;
  valid_to: string | null;
  retract: boolean;
  evidence: { url: string }[] | null;
}

export interface EditedFact {
  subject: EntityRef;
  predicate: string;
  object: EntityRef | null;
  before: State | null;
  after: State | null;
}

export interface EditEvent {
  type: 'edit';
  /** Pass it to POST /v0/edits/:id/undo. */
  id: string;
  at: string;
  by: Author;
  approved_by: Author | null;
  /** The assistant that proposed it to them. */
  via: string | null;
  layer: string;
  note: string | null;
  suggestion_id: number | null;
  /** The action this one took back. */
  undoes: string | null;
  undone: boolean;
  /** At most the first 50; an import can hold thousands. */
  changes: EditedFact[];
  /** How many there are. */
  total: number;
}
export interface MergeEvent {
  type: 'merge' | 'split';
  at: string;
  by: Author;
  from: EntityRef;
  into: EntityRef;
  /** A merge that was split again since. POST /v0/admin/split takes back one that was not. */
  undone: boolean;
}
export interface BotEvent {
  type: 'bot';
  at: string;
  worker: string;
  source: string;
  layer: string;
  facts: number;
}
export type HistoryEvent = EditEvent | MergeEvent | BotEvent;

/** Microseconds since 1970, as text: a JS Date would lose the last three digits and skip rows. */
const at = (tx: Tx, col: string) => tx`(extract(epoch from ${tx(col)}) * 1000000)::bigint`;
type Page = { before: string | null; limit: number };
const SHOWN = 50;
const isoOf = (t: string) => new Date(Number(BigInt(t) / 1000n)).toISOString();

/** Taken back, and not put back since. */
const isUndone = (tx: Tx, action: Frag) => tx`exists (
  select 1 from edit u where u.undoes = ${action} and not exists (select 1 from edit w where w.undoes = u.action))`;

async function names(tx: Tx, ids: readonly (string | null)[]): Promise<(id: string) => Author> {
  const rows = await tx<Author[]>`select id, name from account where id = any(${[...new Set(ids.filter((i) => i !== null))]}::text[])`;
  const byId = new Map(rows.map((r) => [r.id, r]));
  return (id) => byId.get(id) ?? { id, name: null };
}

async function editEvents(tx: Tx, page: Page, filter: { entities?: readonly string[]; by?: string | null }): Promise<{ t: string; event: EditEvent }[]> {
  const about = filter.entities ? tx`and (e.subject = any(${[...filter.entities]}) or e.object_id = any(${[...filter.entities]}))` : tx``;
  const rows = await tx<
    {
      action: string; t: string; actor: string; approved_by: string | null; via: string | null; layer_id: string; note: string | null; suggestion_id: string | null;
      undoes: string | null; undone: boolean; total: number; subject: string; predicate: string; object_id: string | null; before: State | null; after: State | null;
    }[]
  >`
    with page as (
      select e.action, max(e.at) as at from edit e
      where (${page.before}::bigint is null or ${at(tx, 'e.at')} < ${page.before}::bigint) ${about}
        and (${filter.by ?? null}::text is null or e.actor = ${filter.by ?? null})
      group by e.action order by max(e.at) desc limit ${page.limit}
    ), e as (
      select e.*, row_number() over (partition by e.action order by e.id) as nth, count(*) over (partition by e.action)::int as total, page.at as last
      from page join edit e on e.action = page.action
      where true ${about}
    )
    select e.action, ${at(tx, 'e.last')}::text as t, e.actor, e.approved_by, e.via, e.layer_id, e.note, e.suggestion_id::text as suggestion_id, e.undoes,
           ${isUndone(tx, tx`e.action`)} as undone, e.total,
           e.subject, e.predicate, e.object_id, e.before, e.after
    from e where e.nth <= ${SHOWN}
    order by e.last desc, e.action, e.id`;
  const [refs, who] = await Promise.all([
    entityRefs(tx, rows.flatMap((r) => [r.subject, r.object_id ?? r.subject])),
    names(tx, rows.flatMap((r) => [r.actor, r.approved_by])),
  ]);
  const ref = (id: string): EntityRef => refs.get(id) ?? { id, kind: id.split(':')[1]!, name: null };
  const events = new Map<string, { t: string; event: EditEvent }>();
  for (const r of rows) {
    let e = events.get(r.action);
    if (!e) {
      e = {
        t: r.t,
        event: {
          type: 'edit', id: r.action, at: isoOf(r.t), by: who(r.actor), approved_by: r.approved_by ? who(r.approved_by) : null, via: r.via,
          layer: r.layer_id, note: r.note, suggestion_id: r.suggestion_id ? Number(r.suggestion_id) : null, undoes: r.undoes, undone: r.undone, changes: [], total: r.total,
        },
      };
      events.set(r.action, e);
    }
    e.event.changes.push({ subject: ref(r.subject), predicate: r.predicate, object: r.object_id ? ref(r.object_id) : null, before: r.before, after: r.after });
  }
  return [...events.values()];
}

async function mergeEvents(tx: Tx, page: Page, ids: readonly string[]): Promise<{ t: string; event: MergeEvent }[]> {
  const rows = await tx<{ t: string; op: 'merge' | 'split'; from_id: string; into_id: string; actor: string; undone: boolean }[]>`
    select ${at(tx, 'm.at')}::text as t, m.op, m.from_id, m.into_id, m.actor,
           exists (select 1 from merge_log later where later.from_id = m.from_id and later.id > m.id) as undone
    from merge_log m
    where (m.from_id = any(${[...ids]}) or m.into_id = any(${[...ids]}))
      and (${page.before}::bigint is null or ${at(tx, 'm.at')} < ${page.before}::bigint)
    order by m.at desc limit ${page.limit}`;
  const [refs, who] = await Promise.all([entityRefs(tx, rows.flatMap((r) => [r.from_id, r.into_id])), names(tx, rows.map((r) => r.actor))]);
  return rows.flatMap((r) => {
    const [from, into] = [refs.get(r.from_id), refs.get(r.into_id)];
    return from && into ? [{ t: r.t, event: { type: r.op, at: isoOf(r.t), by: who(r.actor), from, into, undone: r.undone } }] : [];
  });
}

/** What each bot first wrote about the entity, by day. */
async function botEvents(tx: Tx, page: Page, ids: readonly string[]): Promise<{ t: string; event: BotEvent }[]> {
  const rows = await tx<{ t: string; worker: string; source: string; layer: string; facts: number }[]>`
    select ${at(tx, 'd.last')}::text as t, d.worker, d.source, d.layer, d.facts from (
      select max(c.created_at) as last, c.worker_id as worker, w.source, c.layer_id as layer, count(*)::int as facts
      from claim c join worker w on w.id = c.worker_id
      where c.subject = any(${[...ids]}) and c.worker_id <> ${PEOPLE_WORKER}
      group by c.worker_id, w.source, c.layer_id, date_trunc('day', c.created_at)
    ) d
    where ${page.before}::bigint is null or ${at(tx, 'd.last')} < ${page.before}::bigint
    order by d.last desc limit ${page.limit}`;
  return rows.map(({ t, ...r }) => ({ t, event: { type: 'bot', at: isoOf(t), ...r } }));
}

export interface HistoryPage {
  events: HistoryEvent[];
  next: string | null;
}

function merge(page: Page, lists: { t: string; event: HistoryEvent }[][]): HistoryPage {
  const all = lists.flat().sort((a, b) => (BigInt(a.t) < BigInt(b.t) ? 1 : BigInt(a.t) > BigInt(b.t) ? -1 : 0));
  const shown = all.slice(0, page.limit);
  return { events: shown.map((e) => e.event), next: shown.length === page.limit ? shown.at(-1)!.t : null };
}

/** Everything that happened to one entity, newest first. */
export async function entityHistory(tx: Tx, id: string, page: Page): Promise<HistoryPage> {
  const ids = [id, ...(await mergedFrom(tx, id))];
  return merge(page, await Promise.all([editEvents(tx, page, { entities: ids }), mergeEvents(tx, page, ids), botEvents(tx, page, ids)]));
}

/** What people changed lately, across everything the caller sees. */
export async function recentEdits(tx: Tx, page: Page, by: string | null): Promise<HistoryPage> {
  return merge(page, [await editEvents(tx, page, { by })]);
}

export interface Action {
  layer: string;
  actor: string;
  undone: boolean;
}

export async function findAction(tx: Tx, action: string): Promise<Action> {
  const [row] = await tx<Action[]>`
    select layer_id as layer, actor, ${isUndone(tx, tx`${action}::text`)} as undone from edit where action = ${action} limit 1`;
  if (!row) throw notFound('no such change');
  return row;
}

/** A file imported into the graph is one action, whose id starts with this. */
export const IMPORT = 'import-';

/** Of the claims an undo would delete: the names of things the action made that something else mentions by now. */
async function namesInUse(tx: Tx, action: string, layer: string, gone: readonly { claim_id: string; predicate: string }[]): Promise<string[]> {
  const ids = (rows: readonly { claim_id: string }[]) => tx`any(${rows.map((r) => r.claim_id)}::bigint[])`;
  const rows = await tx<{ id: string }[]>`
    select n.id::text as id from claim n join entity e on e.id = n.subject and e.home_layer = ${layer}
    where n.id = ${ids(gone.filter((r) => r.predicate === 'name'))}
      and not exists (select 1 from claim o where o.subject = e.id and o.predicate = 'name' and not o.retract and o.id <> all(${gone.map((r) => r.claim_id)}::bigint[]))
      and (exists (select 1 from claim c where c.subject = e.id and not c.id = ${ids(gone)}) or exists (select 1 from claim c where c.object_id = e.id and not c.id = ${ids(gone)}))
      and not exists (select 1 from edit b where (b.subject = e.id or b.object_id = e.id) and b.id < (select min(id) from edit where action = ${action}))`;
  return rows.map((r) => r.id);
}

/**
 * Puts every fact an action changed back to what it was. Refused once any of them has changed again,
 * except for an import: there the facts someone has changed since stay. So does the name of something new
 * that has been given other facts or links since. `kept` counts what stayed.
 */
export async function undo(tx: Tx, action: string, layer: string, userId: string, note: string | null): Promise<{ action: string | null; kept: number }> {
  const all = await tx<(ClaimKey & { claim_id: string; before: State | null; later: boolean })[]>`
    select distinct on (e.source_ref, e.subject, e.predicate, coalesce(e.object_id, ''), rebox_episode(e.object_id, coalesce(e.after,e.before)->'value'))
           e.claim_id::text as claim_id, e.source_ref, e.subject, e.predicate, e.object_id, e.before,
           coalesce(e.after,e.before)->'value' as value,
           exists (
             select 1 from edit n where n.id > e.id and n.action <> e.action and n.layer_id = e.layer_id and n.source_ref = e.source_ref
               and n.subject = e.subject and n.predicate = e.predicate and coalesce(n.object_id, '') = coalesce(e.object_id, '')
               and rebox_episode(n.object_id, coalesce(n.after,n.before)->'value') = rebox_episode(e.object_id, coalesce(e.after,e.before)->'value')
           ) as later
    from edit e where e.action = ${action} order by e.source_ref, e.subject, e.predicate, coalesce(e.object_id, ''), rebox_episode(e.object_id, coalesce(e.after,e.before)->'value'), e.id`;
  const named = new Set(await namesInUse(tx, action, layer, all.filter((r) => !r.later && !r.before)));
  const rows = all.filter((r) => !r.later && !named.has(r.claim_id));
  if (all.some((r) => r.later) && !action.startsWith(IMPORT)) throw conflict('some of this has changed again since; undo the newer change first');
  if (rows.length === 0) throw conflict('all of this has changed again, or is in use, since');
  const now = await claimStates(tx, layer, rows);
  const gone = rows.filter((r) => !r.before);
  const back = rows.filter((r) => r.before).map((r) => ({ source_ref: r.source_ref, subject: r.subject, predicate: r.predicate, object_id: r.object_id, ...r.before! }));
  await tx`delete from claim where id = any(${gone.map((r) => r.claim_id)}::bigint[]) and layer_id = ${layer}`;
  await tx`
    insert into claim (layer_id, subject, predicate, object_id, value, valid_from, valid_to, retract, source_ref, worker_id, evidence)
    select ${layer}, x.subject, x.predicate, x.object_id, x.value, x.valid_from, x.valid_to, x.retract, x.source_ref, ${PEOPLE_WORKER}, x.evidence
    from jsonb_to_recordset(${tx.json(back as never)}::jsonb) as x(
      subject text, predicate text, object_id text, value jsonb, valid_from timestamptz, valid_to timestamptz, retract boolean, source_ref text, evidence jsonb)
    on conflict (layer_id, source_ref, subject, predicate, coalesce(object_id, ''), rebox_episode(object_id, value))
    do update set value = excluded.value, valid_from = excluded.valid_from, valid_to = excluded.valid_to,
                  retract = excluded.retract, evidence = excluded.evidence, updated_at = now()`;
  const made = await recordEdits(tx, layer, userId, now, await claimStates(tx, layer, rows), { undoes: action, note });
  // Something this action created goes too, once nothing is left that mentions it.
  await tx`
    delete from entity e
    where e.id = any(${[...new Set(gone.flatMap((r) => (r.object_id ? [r.subject, r.object_id] : [r.subject])))]}::text[]) and e.home_layer = ${layer}
      and not exists (select 1 from claim c where c.subject = e.id or c.object_id = e.id)
      and not exists (select 1 from entity m where m.merged_into = e.id)`;
  return { action: made, kept: all.length - rows.length };
}
