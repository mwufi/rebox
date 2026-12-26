/**
 * People that a source's record names and the worker would not guess at (CONTRACTS §8, "Held people").
 * A steward says who one of them is; the worker then writes that one record with the person on an
 * entry of their own (apps/worker/rebox_worker/held.py), and `written` joins it to the chosen entry.
 */
import { z } from 'zod';
import type { Tx } from './db.js';
import { canonicalIds } from './entities.js';
import { badRequest, conflict, notFound } from './errors.js';
import { mergeInto, splitFrom } from './merge.js';

interface HeldRow {
  id: string;
  review_id: string;
  source: string;
  external_id: string;
  entity_id: string;
  identity: { kind: string; name: string | null; keys: [string, string][] };
  candidates: string[];
  status: 'open' | 'decided' | 'applied' | 'superseded';
  target: string | null;
  decided_by: string | null;
  decided_at: Date | null;
  note: string | null;
  created_at: Date;
}

export interface HeldItem {
  id: number;
  source: string;
  /** The source's own id of the record. */
  record: string;
  kind: string;
  name: string | null;
  keys: { predicate: string; value: string }[];
  /** `adding`: decided, and the worker has yet to write the facts. `failed`: it tried and gave up; decide again. */
  status: 'open' | 'adding' | 'failed' | 'applied' | 'superseded';
  /** The entry it was said to be; null for somebody new. */
  entity: string | null;
  decided_by: string | null;
  /** Why it is asked again. */
  note: string | null;
  created_at: string;
}

export const heldBody = z.object({ entity: z.string().trim().min(1).max(200).nullable() }).strict();

const JOB = 'held';

async function atWork(tx: Tx, ids: readonly string[]): Promise<Set<string>> {
  const rows = await tx<{ id: string }[]>`
    select payload->>'held' as id from job
    where kind = ${JOB} and status in ('queued', 'running') and payload->>'held' = any(${[...ids]}::text[])`;
  return new Set(rows.map((r) => r.id));
}

async function present(tx: Tx, rows: readonly HeldRow[]): Promise<HeldItem[]> {
  const busy = await atWork(tx, rows.filter((r) => r.status === 'decided').map((r) => r.id));
  return rows.map((r) => ({
    id: Number(r.id),
    source: r.source,
    record: r.external_id,
    kind: r.identity.kind,
    name: r.identity.name,
    keys: r.identity.keys.map(([predicate, value]) => ({ predicate, value })),
    status: r.status !== 'decided' ? r.status : busy.has(r.id) ? 'adding' : 'failed',
    entity: r.target,
    decided_by: r.decided_by,
    note: r.note,
    created_at: r.created_at.toISOString(),
  }));
}

/** The people who still wait, by review item. */
export async function heldFor(tx: Tx, reviews: readonly string[]): Promise<Map<string, HeldItem[]>> {
  const out = new Map<string, HeldItem[]>();
  if (!reviews.length) return out;
  const rows = await tx<HeldRow[]>`
    select * from held_identity where review_id = any(${[...reviews]}::bigint[]) and status in ('open', 'decided') order by id`;
  for (const [i, item] of (await present(tx, rows)).entries()) out.set(rows[i]!.review_id, [...(out.get(rows[i]!.review_id) ?? []), item]);
  return out;
}

async function lock(tx: Tx, id: string): Promise<HeldRow> {
  // The review item first, as a merge does, so the two cannot wait for each other.
  await tx`select 1 from review_item where id = (select review_id from held_identity where id = ${id}::bigint) for update`;
  const [row] = await tx<HeldRow[]>`select * from held_identity where id = ${id}::bigint for update`;
  if (!row) throw notFound(`held person ${id} not found`);
  return row;
}

async function save(tx: Tx, row: HeldRow, target: string | null, actor: string): Promise<void> {
  await tx`
    update held_identity set status = 'decided', target = ${target}, decided_by = ${actor}, decided_at = now(), note = null
    where id = ${row.id}::bigint`;
  await tx`
    insert into job (kind, payload, max_attempts)
    values (${JOB}, ${tx.json({ source: row.source, held: Number(row.id) })}, 10)`;
}

/** Notes who a held person is: one of the candidates, or null for somebody new. Saying the same twice changes nothing. */
export async function decide(tx: Tx, id: string, entity: string | null, actor: string): Promise<HeldItem> {
  const row = await lock(tx, id);
  if (row.status === 'superseded') throw conflict(`This is no longer asked: ${row.note ?? 'the record has changed'}.`);
  const roots = await canonicalIds(tx, [...row.candidates, ...(entity ? [entity] : []), ...(row.target ? [row.target] : [])]);
  const target = entity ? roots.get(entity) : null;
  if (target === undefined) throw notFound(`entity ${entity} not found`);
  if (target && !row.candidates.some((c) => roots.get(c) === target)) throw badRequest(`${entity} is not a candidate for this person`);
  const same = row.target === null ? target === null : roots.get(row.target) === target;
  const settled = row.status === 'applied' || (row.status === 'decided' && (await atWork(tx, [row.id])).has(row.id));
  if (settled && !same) throw conflict('This was already decided otherwise. Merge or split the entries instead.');
  if (!settled) await save(tx, row, target, actor);
  const [now] = await tx<HeldRow[]>`select * from held_identity where id = ${row.id}::bigint`;
  return (await present(tx, [now!]))[0]!;
}

/**
 * A steward merged candidates of a review item. When that leaves one, it is who the open records
 * mean. Returns whether nothing waits for the item any more.
 */
export async function settledByMerge(tx: Tx, review: { id: string; entity_ids: string[] }, into: string, actor: string): Promise<boolean> {
  const open = await tx<HeldRow[]>`select * from held_identity where review_id = ${review.id}::bigint and status = 'open' for update`;
  if (!open.length) return true;
  const roots = new Set((await canonicalIds(tx, review.entity_ids)).values());
  if (roots.size > 1) return false;
  for (const row of open) await save(tx, row, into, actor);
  return true;
}

/**
 * The worker wrote the record, with the person on an entry of their own. Joins that entry to the
 * chosen one, or keeps it apart, as the reviewer said and under the reviewer's name.
 */
export async function written(tx: Tx, id: string): Promise<{ status: 'applied' | 'open' }> {
  const row = await lock(tx, id);
  if (row.status === 'applied') return { status: 'applied' };
  if (row.status !== 'decided') throw conflict(`held person ${id} is ${row.status}`);
  const by = row.decided_by!;
  // In id order, as every merge locks them.
  const locked = await tx<{ id: string; merged_into: string | null }[]>`
    select id, merged_into from entity where id = any(${[row.entity_id, ...row.candidates, ...(row.target ? [row.target] : [])]}::text[]) order by id for update`;
  const own = locked.find((e) => e.id === row.entity_id);
  if (!own) throw conflict('the facts of this person are not written yet');
  const roots = await canonicalIds(tx, [...locked.map((e) => e.id)]);
  const target = row.target && roots.get(row.target);
  if (row.target) {
    const parties = [row.target, ...(target ? [target] : [])];
    const [parted] = await tx`
      select 1 from merge_log where op = 'split' and at > ${row.decided_at} and (from_id = any(${parties}::text[]) or into_id = any(${parties}::text[])) limit 1`;
    if (!target || parted) {
      // The facts stay on their own entry: apart, and on nobody else's.
      await tx`
        update held_identity set status = 'open', target = null, decided_by = null, decided_at = null,
               note = ${target ? 'The chosen entry has been split since.' : 'The chosen entry is gone.'}
        where id = ${id}::bigint`;
      await tx`update review_item set status = 'open', resolved_by = null, resolved_at = null where id = ${row.review_id}::bigint`;
      return { status: 'open' };
    }
  }
  const current = roots.get(own.id)!;
  if (target ? current !== target : own.merged_into) {
    // An earlier version of the record may have been somebody else.
    if (own.merged_into) await splitFrom(tx, own.id, own.merged_into, by);
    if (target) await mergeInto(tx, own.id, target, by);
  }
  if (!target) {
    // So that the duplicate check does not ask, or join them, all over again.
    for (const other of new Set(row.candidates.map((c) => roots.get(c)))) {
      if (!other || other === own.id) continue;
      const pair = [own.id, other].sort();
      await tx`
        insert into review_item (kind, entity_ids, reason, evidence, status, resolved_by, resolved_at)
        select 'possible_duplicate', ${pair}::text[], 'said to be somebody else when a held record was settled', ${tx.json([{ held: Number(row.id) }])}, 'dismissed', ${by}, now()
        where not exists (select 1 from review_item where kind = 'possible_duplicate' and entity_ids = ${pair}::text[] and status = 'dismissed')`;
    }
  }
  await tx`update held_identity set status = 'applied', applied_at = now(), note = null where id = ${id}::bigint`;
  await tx`
    update review_item set status = ${target ? 'merged' : 'dismissed'}, resolved_by = ${by}, resolved_at = now()
    where id = ${row.review_id}::bigint and status = 'open'
      and not exists (select 1 from held_identity where review_id = ${row.review_id}::bigint and status in ('open', 'decided'))`;
  return { status: 'applied' };
}
