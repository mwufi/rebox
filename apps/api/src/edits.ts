/** The record of what people change in shared layers (CONTRACTS §17). */
import { randomUUID } from 'node:crypto';
import type { Tx } from './db.js';

/** Where facts written by people on the public graph live. */
export const PEOPLE_LAYER = 'public/people';

/** The built-in worker behind every claim a person writes to a shared layer (migration 0020). */
export const PEOPLE_WORKER = 'people-external-000000';

export interface ClaimKey {
  source_ref: string;
  subject: string;
  predicate: string;
  object_id: string | null;
  value?: unknown;
}

export interface ClaimState extends ClaimKey {
  claim_id: string;
  /** {value, valid_from, valid_to, retract, evidence} as Postgres prints it, so equal states compare equal. */
  state: string;
}

/**
 * The current claims behind `keys` in one layer, locked until the transaction ends. The layer is joined
 * like the rest of the key: Postgres has no statistics for a layer that is new or small next to the
 * graph, takes it for empty, and with `layer_id = <layer>` read all of it once per key.
 */
export async function claimStates(tx: Tx, layer: string, keys: readonly ClaimKey[]): Promise<ClaimState[]> {
  return tx<ClaimState[]>`
    select c.id::text as claim_id, c.source_ref, c.subject, c.predicate, c.object_id,
           jsonb_build_object('value', c.value, 'valid_from', c.valid_from, 'valid_to', c.valid_to,
                              'retract', c.retract, 'evidence', c.evidence)::text as state
    from claim c
    join (
      select ${layer}::text as layer_id, x.*
      from jsonb_to_recordset(${tx.json(keys as never)}::jsonb) as x(source_ref text, subject text, predicate text, object_id text, value jsonb)
      offset 0
    ) k on c.layer_id = k.layer_id and c.source_ref = k.source_ref and c.subject = k.subject and c.predicate = k.predicate
     and coalesce(c.object_id, '') = coalesce(k.object_id, '')
     and rebox_episode(c.object_id, c.value) = rebox_episode(k.object_id, k.value)
    order by c.id
    for update of c`;
}

/** What a set of changes made in one go carries besides who made it. */
export interface EditMeta {
  note?: string | null;
  suggestion?: string | null;
  approvedBy?: string | null;
  /** The assistant that proposed it to the person who made it. */
  via?: string | null;
  /** The action this one reverses. */
  undoes?: string | null;
  /** Adds to this action instead of starting one: a file comes in many batches and is undone as one. */
  action?: string;
}

/** Writes one `edit` row per claim whose state differs between the two snapshots; returns their shared action id. */
export async function recordEdits(
  tx: Tx,
  layer: string,
  actor: string,
  before: readonly ClaimState[],
  after: readonly ClaimState[],
  meta: EditMeta = {},
): Promise<string | null> {
  const was = new Map(before.map((s) => [s.claim_id, s]));
  const is = new Map(after.map((s) => [s.claim_id, s]));
  const rows = [...new Set([...was.keys(), ...is.keys()])].flatMap((id) => {
    const [b, a] = [was.get(id), is.get(id)];
    if (b?.state === a?.state) return [];
    const { claim_id, subject, predicate, object_id, source_ref } = (a ?? b)!;
    return [{ claim_id, subject, predicate, object_id, source_ref, before: b ? JSON.parse(b.state) : null, after: a ? JSON.parse(a.state) : null }];
  });
  if (rows.length === 0) return null;
  const action = meta.action ?? randomUUID();
  await tx`
    insert into edit (action, layer_id, claim_id, subject, predicate, object_id, source_ref, actor, before, after,
                      note, suggestion_id, approved_by, via, undoes)
    select ${action}, ${layer}, x.claim_id, x.subject, x.predicate, x.object_id, x.source_ref, ${actor}, x.before, x.after,
           ${meta.note ?? null}, ${meta.suggestion ?? null}::bigint, ${meta.approvedBy ?? null}, ${meta.via ?? null}, ${meta.undoes ?? null}
    from jsonb_to_recordset(${tx.json(rows as never)}::jsonb) as x(
      claim_id bigint, subject text, predicate text, object_id text, source_ref text, before jsonb, after jsonb)`;
  return action;
}

export interface Author {
  id: string;
  name: string | null;
}

/** The `source_ref` of what an account's programs keep in step (sync.ts); it says whose it is, so no edit has to. */
export const syncRef = (account: string) => `sync:${account}`;

/** Who last changed each claim. */
export async function claimAuthors(tx: Tx, claimIds: readonly string[]): Promise<Map<string, Author>> {
  if (claimIds.length === 0) return new Map();
  const rows = await tx<{ claim_id: string; id: string; name: string | null }[]>`
    select distinct on (e.claim_id) e.claim_id::text as claim_id, a.id, a.name
    from edit e join account a on a.id = e.actor
    where e.claim_id = any(${[...claimIds]}::bigint[])
    order by e.claim_id, e.id desc`;
  const known = new Set(rows.map((r) => r.claim_id));
  const rest = claimIds.filter((id) => !known.has(id));
  if (rest.length) {
    rows.push(...await tx<{ claim_id: string; id: string; name: string | null }[]>`
      select c.id::text as claim_id, a.id, a.name
      from claim c join account a on a.id = split_part(c.source_ref, ':', 2)
      where c.id = any(${rest}::bigint[]) and c.worker_id = ${PEOPLE_WORKER} and c.source_ref like 'sync:%'`);
  }
  return new Map(rows.map((r) => [r.claim_id, { id: r.id, name: r.name }]));
}
