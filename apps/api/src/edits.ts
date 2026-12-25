/** The record of what people change in shared layers (CONTRACTS §17). */
import type { Tx } from './db.js';

/** The built-in worker behind every claim a person writes to a shared layer (migration 0020). */
export const PEOPLE_WORKER = 'people-external-000000';

export interface ClaimKey {
  source_ref: string;
  subject: string;
  predicate: string;
  object_id: string | null;
}

export interface ClaimState extends ClaimKey {
  claim_id: string;
  /** {value, valid_from, valid_to, retract, evidence} as Postgres prints it, so equal states compare equal. */
  state: string;
}

/** The current claims behind `keys` in one layer, locked until the transaction ends. */
export async function claimStates(tx: Tx, layer: string, keys: readonly ClaimKey[]): Promise<ClaimState[]> {
  return tx<ClaimState[]>`
    select c.id::text as claim_id, c.source_ref, c.subject, c.predicate, c.object_id,
           jsonb_build_object('value', c.value, 'valid_from', c.valid_from, 'valid_to', c.valid_to,
                              'retract', c.retract, 'evidence', c.evidence)::text as state
    from claim c
    join jsonb_to_recordset(${tx.json(keys as never)}::jsonb) as k(source_ref text, subject text, predicate text, object_id text)
      on c.source_ref = k.source_ref and c.subject = k.subject and c.predicate = k.predicate
     and coalesce(c.object_id, '') = coalesce(k.object_id, '')
    where c.layer_id = ${layer}
    order by c.id
    for update of c`;
}

/** Writes one `edit` row per claim whose state differs between the two snapshots. */
export async function recordEdits(tx: Tx, layer: string, actor: string, before: readonly ClaimState[], after: readonly ClaimState[]): Promise<void> {
  const was = new Map(before.map((s) => [s.claim_id, s]));
  const is = new Map(after.map((s) => [s.claim_id, s]));
  const rows = [...new Set([...was.keys(), ...is.keys()])].flatMap((id) => {
    const [b, a] = [was.get(id), is.get(id)];
    if (b?.state === a?.state) return [];
    const { claim_id, subject, predicate, object_id, source_ref } = (a ?? b)!;
    return [{ claim_id, subject, predicate, object_id, source_ref, before: b ? JSON.parse(b.state) : null, after: a ? JSON.parse(a.state) : null }];
  });
  if (rows.length === 0) return;
  await tx`
    insert into edit (layer_id, claim_id, subject, predicate, object_id, source_ref, actor, before, after)
    select ${layer}, x.claim_id, x.subject, x.predicate, x.object_id, x.source_ref, ${actor}, x.before, x.after
    from jsonb_to_recordset(${tx.json(rows as never)}::jsonb) as x(
      claim_id bigint, subject text, predicate text, object_id text, source_ref text, before jsonb, after jsonb)`;
}

export interface Author {
  id: string;
  name: string | null;
}

/** Who last changed each claim. */
export async function claimAuthors(tx: Tx, claimIds: readonly string[]): Promise<Map<string, Author>> {
  if (claimIds.length === 0) return new Map();
  const rows = await tx<{ claim_id: string; id: string; name: string | null }[]>`
    select distinct on (e.claim_id) e.claim_id::text as claim_id, a.id, a.name
    from edit e join account a on a.id = e.actor
    where e.claim_id = any(${[...claimIds]}::bigint[])
    order by e.claim_id, e.id desc`;
  return new Map(rows.map((r) => [r.claim_id, { id: r.id, name: r.name }]));
}
