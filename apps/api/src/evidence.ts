/** Inspect one fact key with exactly the visibility and ordering used for the profile. */
import { z } from 'zod';
import type { Tx } from './db.js';
import { canonicalIds } from './entities.js';
import { badRequest, notFound } from './errors.js';
import { episode, rankCols, standing, winnerOrder, type FoldedRow } from './fold.js';
import { toFacts } from './views.js';
import type { Vocab } from './vocab.js';

export const evidenceRequest = z
  .object({
    subject: z.string().min(1).max(240),
    predicate: z.string().min(1).max(64),
    object: z.string().min(1).max(240).nullish(),
    value: z.unknown().optional(),
    offset: z.number().int().min(0).max(1_000_000).default(0),
  })
  .strict();

export async function inspectEvidence(tx: Tx, vocab: Vocab, q: z.infer<typeof evidenceRequest>) {
  const p = vocab.predicates.get(q.predicate);
  if (!p || !!q.object !== !!p.object_kind) throw badRequest('Choose a fact and its linked entry, if any.');
  const canon = await canonicalIds(tx, q.object ? [q.subject, q.object] : [q.subject]);
  const root = canon.get(q.subject);
  const target = q.object ? canon.get(q.object) : null;
  if (!root || (q.object && !target)) throw notFound();
  const PAGE = 40;
  // A multivalued attribute's other values are independent facts, not contradictions.
  const same = target
    ? tx`c.object_id in (select ${target}::text union all select member from entity_merge where root = ${target})
          and rebox_episode(c.object_id, c.value) = ${episode(q.value)}`
    : p.cardinality === 'many'
      ? tx`c.object_id is null and c.value = ${tx.json((q.value ?? null) as never)}::jsonb`
      : tx`c.object_id is null`;
  const rows = await tx<(FoldedRow & { trust: number; verdict: 'selected' | 'supports' | 'differs' | 'withdrawn' })[]>`
    with candidates as (
      select ${rankCols(tx, tx`c.subject = ${root}`)}, ${root}::text as root, ${target ?? null}::text as other,
             c.id::text as claim_id, c.subject, c.object_id, c.predicate, c.value, c.valid_from, c.valid_to,
             c.layer_id, c.source_ref, c.worker_id, c.evidence, c.created_at, c.retract, l.source, 1 as support, ${standing(tx)} as standing
      from claim c join layer l on l.id = c.layer_id left join worker wk on wk.id = c.worker_id
      where c.subject in (select ${root}::text union all select member from entity_merge where root = ${root})
        and c.predicate = ${p.id} and ${same}
    ), ranked as (
      select *, row_number() over (order by standing desc, ${winnerOrder(tx)}) as n from candidates
    )
    select r.*, case when r.retract then 'withdrawn' when r.n = 1 then 'selected'
               when (r.value,r.valid_from,r.valid_to) is not distinct from (w.value,w.valid_from,w.valid_to)
               then 'supports' else 'differs' end as verdict
    from ranked r join ranked w on w.n = 1 and not w.retract
    order by r.n limit ${PAGE + 1} offset ${q.offset}`;
  if (!rows.length && !q.offset) throw notFound('This fact is no longer visible.');
  const page = rows.slice(0, PAGE);
  // Only link a check to the exact version of a visible claim. If its source has
  // since changed and no longer states this fact, keep the older observation.
  const origins = await tx<{ claim_id: string; observed_at: Date; source_url: string | null; checked_at: Date | null; superseded: boolean }[]>`
    select o.claim_id::text, o.observed_at, o.source_url,
           case when r.content_hash = o.content_hash then coalesce(r.checked_at,r.fetched_at) end as checked_at,
           coalesce(r.content_hash <> o.content_hash, false) as superseded
    from claim_origin o join claim c on c.id = o.claim_id and c.layer_id = o.layer_id and c.updated_at = o.version_at
    join layer l on l.id = c.layer_id
    left join raw_record r on r.layer_id = case when l.scope = 'public' then 'public' else c.layer_id end
      and r.source = o.source and r.external_id = o.external_id
    where o.claim_id = any(${page.map((p) => p.claim_id)}::bigint[])`;
  const origin = new Map(origins.map((o) => [o.claim_id, o]));
  // Do not return raw merged ids or any worker-only metadata.
  const facts = await toFacts(tx, page, 'out');
  return {
    sources: facts.map((fact, i) => {
      const row = page[i]!;
      const o = origin.get(row.claim_id);
      if (o) {
        fact.observed_at ??= o.observed_at.toISOString();
        if (!fact.evidence?.length && o.source_url) fact.evidence = [{ url: o.source_url, observed_at: fact.observed_at }];
      }
      return { fact, verdict: row.verdict, trust: row.trust, checked_at: o?.checked_at?.toISOString() ?? null, superseded: o?.superseded ?? false };
    }),
    next: rows.length > PAGE ? q.offset + PAGE : null,
  };
}
