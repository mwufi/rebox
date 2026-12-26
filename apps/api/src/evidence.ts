/** Inspect one fact key with exactly the visibility and ordering used for the profile. */
import { isDeepStrictEqual } from 'node:util';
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

type Account = Pick<FoldedRow, 'value' | 'valid_from' | 'valid_to'>;

/**
 * How an account differs from the one shown: `conflicts` are the parts where both say something else,
 * `gaps` those that only one of them states. A missing end date is a gap: it can mean that the period
 * goes on, or that nobody wrote down when it ended.
 */
export function difference(a: Account, b: Account): { conflicts: string[]; gaps: string[] } {
  const parts = (x: Account): Record<string, unknown> => ({
    ...(x.value !== null && typeof x.value === 'object' && !Array.isArray(x.value) ? x.value : { value: x.value }),
    valid_from: x.valid_from?.toISOString(),
    valid_to: x.valid_to?.toISOString(),
  });
  const [one, other] = [parts(a), parts(b)];
  const out: { conflicts: string[]; gaps: string[] } = { conflicts: [], gaps: [] };
  const silent = (v: unknown) => v === undefined || v === null || v === '';
  for (const key of new Set([...Object.keys(one), ...Object.keys(other)])) {
    const [x, y] = [one[key], other[key]];
    if ((silent(x) && silent(y)) || isDeepStrictEqual(x, y)) continue;
    (silent(x) || silent(y) ? out.gaps : out.conflicts).push(key);
  }
  return out;
}

export interface Refresh {
  /** `scheduled` or `due`: the source reads this record again. `off`: turned off here. `none`: nothing re-reads it. */
  state: 'scheduled' | 'due' | 'off' | 'none' | 'unknown';
  due_at: string | null;
  /** When the source runs next, if that is still to come. A run takes a few old records at a time. */
  next_run_at: string | null;
  /** The latest attempt, when it failed and nothing has been checked since. */
  failed_at: string | null;
  failure: 'missing' | 'limited' | 'unavailable' | null;
}

interface Origin {
  claim_id: string;
  observed_at: Date | null;
  source_url: string | null;
  checked_at: Date | null;
  superseded: boolean;
  state: Refresh['state'];
  due_at: Date | null;
  next_run_at: Date | null;
  failed_at: Date | null;
  failure: Refresh['failure'];
}

const iso = (d: Date | null) => d?.toISOString() ?? null;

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
  const rows = await tx<(FoldedRow & { trust: number; verdict: 'selected' | 'supports' | 'differs' | 'withdrawn'; shown: unknown; shown_from: Date | null; shown_to: Date | null })[]>`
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
               then 'supports' else 'differs' end as verdict,
           w.value as shown, w.valid_from as shown_from, w.valid_to as shown_to
    from ranked r join ranked w on w.n = 1 and not w.retract
    order by r.n limit ${PAGE + 1} offset ${q.offset}`;
  if (!rows.length && !q.offset) throw notFound('This fact is no longer visible.');
  const page = rows.slice(0, PAGE);
  // Only link a check to the exact version of a visible claim. If its source has
  // since changed and no longer states this fact, keep the older observation.
  // A record that is read again says so through its source (connector_state.recheck_days, kept by the worker).
  const origins = await tx<Origin[]>`
    select c.id::text as claim_id, o.observed_at, o.source_url, k.checked_at,
           coalesce(r.content_hash <> o.content_hash, false) as superseded,
           case when k.checked_at is null then case when s.source is null and u.id is null then 'none' else 'unknown' end
                when s.recheck_days = 0 then 'off'
                when s.recheck_days is null then 'unknown'
                when d.due_at < now() then 'due' else 'scheduled' end as state,
           d.due_at, case when s.recheck_days > 0 and k.checked_at is not null and s.next_run_at > now() then s.next_run_at end as next_run_at,
           case when r.failed_at > k.checked_at then r.failed_at end as failed_at,
           case when r.failed_at > k.checked_at then r.failure end as failure
    from claim c join layer l on l.id = c.layer_id
    left join worker wk on wk.id = c.worker_id
    left join upstream u on u.worker_id = c.worker_id
    left join claim_origin o on o.claim_id = c.id and o.layer_id = c.layer_id and o.version_at = c.updated_at
    left join raw_record r on r.layer_id = case when l.scope = 'public' then 'public' else c.layer_id end
      and r.source = o.source and r.external_id = o.external_id
    left join connector_state s on s.source = coalesce(o.source, wk.source)
    cross join lateral (select case when r.content_hash = o.content_hash then coalesce(r.checked_at, r.fetched_at) end as checked_at) k
    cross join lateral (select case when s.recheck_days > 0 then k.checked_at + make_interval(days => s.recheck_days) end as due_at) d
    where c.id = any(${page.map((p) => p.claim_id)}::bigint[])`;
  const origin = new Map(origins.map((o) => [o.claim_id, o]));
  // Do not return raw merged ids or any worker-only metadata.
  const facts = await toFacts(tx, page, 'out');
  return {
    sources: facts.map((fact, i) => {
      const row = page[i]!;
      const o = origin.get(row.claim_id)!;
      fact.observed_at ??= iso(o.observed_at);
      if (!fact.evidence?.length && o.source_url) fact.evidence = [{ url: o.source_url, ...(fact.observed_at ? { observed_at: fact.observed_at } : {}) }];
      const { state, failure } = o;
      const refresh: Refresh = { state, due_at: iso(o.due_at), next_run_at: iso(o.next_run_at), failed_at: iso(o.failed_at), failure };
      return {
        fact,
        verdict: row.verdict,
        trust: row.trust,
        difference: row.verdict === 'differs' ? difference(row, { value: row.shown, valid_from: row.shown_from, valid_to: row.shown_to }) : null,
        checked_at: iso(o.checked_at),
        superseded: o.superseded,
        // What the source says now is about another version, and when it is read again says nothing about this one.
        refresh: o.superseded || row.verdict === 'withdrawn' ? null : refresh,
      };
    }),
    next: rows.length > PAGE ? q.offset + PAGE : null,
  };
}
