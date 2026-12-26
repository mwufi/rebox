/** Taking back facts from a private space: they are deleted there, and a shared space keeps a record of it. */
import type { Tx } from './db.js';
import { claimStates, recordEdits, type ClaimKey, type EditMeta } from './edits.js';
import type { ParsedLayer } from './writer.js';

export interface Forget {
  subject: string;
  predicate?: string | null;
  object?: string | null;
  value?: unknown;
  source_ref?: string | null;
  episode?: string;
}

/** Deletes the facts each item matches; what an item leaves out matches anything. Entries left with nothing go too. `meta` null: a program's own upkeep, not an edit. */
export async function forgetClaims(tx: Tx, layer: Pick<ParsedLayer, 'id' | 'scope'>, actor: string, items: readonly Forget[], meta: EditMeta | null = {}): Promise<{ deleted: number; entities: number }> {
  const rows = items.map((i) => ({ subject: i.subject, predicate: i.predicate ?? null, object: i.object ?? null, value: i.value ?? null, source_ref: i.source_ref ?? null, episode: i.episode ?? null }));
  const keys = await tx<ClaimKey[]>`
    select distinct c.source_ref, c.subject, c.predicate, c.object_id, c.value
    from claim c
    join jsonb_to_recordset(${tx.json(rows as never)}::jsonb) as x(subject text, predicate text, object text, value jsonb, source_ref text, episode text)
      on c.subject = x.subject
     and (x.predicate is null or c.predicate = x.predicate)
     and (x.object is null or c.object_id = x.object)
     and (x.value is null or jsonb_typeof(x.value) = 'null' or c.value = x.value)
     and (x.episode is null or rebox_episode(c.object_id, c.value) = x.episode)
     and (x.source_ref is null or c.source_ref = x.source_ref)
    where c.layer_id = ${layer.id}`;
  const gone = await claimStates(tx, layer.id, keys);
  if (layer.scope !== 'user' && meta) await recordEdits(tx, layer.id, actor, gone, [], meta);
  const result = await tx`delete from claim where id = any(${gone.map((g) => g.claim_id)}::bigint[])`;
  const entities = await tx`
    delete from entity e
    where e.id = any(${[...new Set(rows.map((r) => r.subject))]}::text[])
      and e.id like 'local:%'
      and e.home_layer = ${layer.id}
      and not exists (select 1 from claim c where c.subject = e.id or c.object_id = e.id)`;
  return { deleted: result.count, entities: entities.count };
}
