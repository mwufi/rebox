/** Response shapes from CONTRACTS §6 (EntityRef, Fact, entity view). */
import type { Tx } from './db.js';
import { canonicalIds, entityRefs, getEntity, mergedFrom, type EntityRef } from './entities.js';
import { claimAuthors, PEOPLE_WORKER, type Author } from './edits.js';
import { foldEdgeGroups, foldFacts, preferGenericPlans, type FoldedRow } from './fold.js';

export interface Fact {
  predicate: string;
  value: unknown;
  object: EntityRef | null;
  subject: EntityRef;
  valid_from: string | null;
  valid_to: string | null;
  layer: string;
  source: string;
  source_ref: string;
  /** First recorded in this layer, separate from validity and source observation. */
  recorded_at?: string;
  observed_at?: string | null;
  updated_at: string;
  /** CONTRACTS §12: the worker that wrote the winning claim (null for pre-0005 claims). */
  worker: string | null;
  evidence: Evidence[] | null;
  /** CONTRACTS §17: the person who last changed the winning claim, in a layer people share. */
  by?: Author;
  /** Distinct (layer, source_ref) rows backing the same fact key: corroboration. */
  support: number;
  /** Includes differing values of a single-value field. */
  source_count?: number;
}

export interface Evidence {
  url: string;
  author?: string;
  quote?: string;
  observed_at?: string;
}

export interface EntityView {
  id: string;
  kind: string;
  name: string | null;
  merged_from: string[];
  /** Attributes, plus at most VIEW_EDGES_PER_PREDICATE edges per outgoing edge predicate. */
  facts: Fact[];
  /** At most VIEW_EDGES_PER_PREDICATE edges per incoming predicate. */
  incoming: Fact[];
  /** S13: total folded outgoing edges per edge predicate (`facts` holds the first ones). */
  facts_counts: Record<string, number>;
  /** S13: total folded incoming edges per predicate (`incoming` holds the first ones). */
  incoming_counts: Record<string, number>;
  /** Predicates with a total that stopped at MAX_EDGE_COUNT: there are more. */
  counts_capped: string[];
}

/**
 * S13: the entity view carries the first edges of each edge predicate, in both directions, plus
 * per-predicate totals; `GET /v0/entities/:id/edges?predicate=&dir=` pages through the rest in the
 * same (predicate, other) order. Hubs (San Francisco, a spider seed following 2,000 accounts)
 * therefore fold a few dozen keys instead of every claim.
 */
export const VIEW_EDGES_PER_PREDICATE = 12;

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

function fallbackRef(id: string): EntityRef {
  return { id, kind: id.split(':')[1] ?? 'unknown', name: null };
}

/** Converts folded rows to Facts. Subject/object refs use canonical (merge-followed) ids. */
export async function toFacts(tx: Tx, rows: FoldedRow[], dir: 'out' | 'in'): Promise<Fact[]> {
  const ids = new Set<string>();
  for (const r of rows) {
    ids.add(r.root);
    if (r.other) ids.add(r.other);
  }
  const [refs, authors] = await Promise.all([
    entityRefs(tx, [...ids]),
    claimAuthors(tx, rows.filter((r) => r.worker_id === PEOPLE_WORKER).map((r) => r.claim_id)),
  ]);
  const ref = (id: string) => refs.get(id) ?? fallbackRef(id);
  return rows.map((r) => {
    const anchor = ref(r.root);
    const other = r.other ? ref(r.other) : null;
    const by = authors.get(r.claim_id);
    return {
      predicate: r.predicate,
      value: r.value ?? null,
      subject: dir === 'out' ? anchor : other!,
      object: dir === 'out' ? other : anchor,
      valid_from: iso(r.valid_from),
      valid_to: iso(r.valid_to),
      layer: r.layer_id,
      source: r.source,
      source_ref: r.source_ref,
      recorded_at: r.created_at.toISOString(),
      observed_at: (r.evidence as Evidence[] | null)?.find((e) => e.observed_at)?.observed_at ?? null,
      updated_at: r.updated_at.toISOString(),
      worker: r.worker_id ?? null,
      evidence: (r.evidence as Evidence[] | null) ?? null,
      ...(by ? { by } : {}),
      support: r.support,
      ...(r.source_count && r.source_count > r.support ? { source_count: r.source_count } : {}),
    };
  });
}

/**
 * Facts for specific claim rows (a worker's recent writes), as they were written: not folded, so
 * support is 1 and the claim may since have lost the fold. Claims the viewer cannot see (RLS)
 * and retracted claims are omitted; refs follow merges.
 */
export async function claimFacts(tx: Tx, claimIds: readonly string[], each?: (id: string, fact: Fact) => void): Promise<Fact[]> {
  if (claimIds.length === 0) return [];
  const rows = await tx<
    (Omit<FoldedRow, 'root' | 'other' | 'support'> & { subject: string; object_id: string | null })[]
  >`
    select c.id::text as claim_id, c.predicate, c.subject, c.object_id, c.value, c.valid_from, c.valid_to,
           c.layer_id, l.source, c.source_ref, c.created_at, c.updated_at, c.worker_id, c.evidence
    from claim c join layer l on l.id = c.layer_id
    where c.id = any(${[...claimIds]}::bigint[]) and not c.retract`;
  const order = new Map(claimIds.map((id, i) => [id, i]));
  rows.sort((a, b) => order.get(a.claim_id)! - order.get(b.claim_id)!);
  const ids = rows.flatMap((r) => (r.object_id ? [r.subject, r.object_id] : [r.subject]));
  const canon = await canonicalIds(tx, ids);
  const folded: FoldedRow[] = rows.flatMap((r) => {
    const root = canon.get(r.subject);
    if (!root) return [];
    const other = r.object_id ? canon.get(r.object_id) : null;
    if (r.object_id && !other) return []; // the other side is not visible
    return [{ ...r, root, other: other ?? null, support: 1 }];
  });
  const facts = await toFacts(tx, folded, 'out');
  if (each) folded.forEach((r, i) => each(r.claim_id, facts[i]!));
  return facts;
}

/** Entity view for an un-merged entity id. */
export async function entityView(tx: Tx, id: string): Promise<EntityView | null> {
  const entity = await getEntity(tx, id);
  if (!entity) return null;
  const perPredicate = VIEW_EDGES_PER_PREDICATE;
  const [attrs, outEdges, inEdges, from] = await Promise.all([
    foldFacts(tx, { roots: [id], dir: 'out', attributesOnly: true }),
    foldEdgeGroups(tx, { root: id, dir: 'out', perPredicate }),
    foldEdgeGroups(tx, { root: id, dir: 'in', perPredicate }),
    mergedFrom(tx, id),
  ]);
  // Same order as the full fold: by predicate (a predicate is either an attribute or an edge, and
  // each list is already ordered within a predicate; Array.sort is stable). Predicate ids are
  // ASCII, so code-unit order equals the database's C collation.
  const out = [...attrs, ...outEdges.rows].sort((a, b) => (a.predicate < b.predicate ? -1 : a.predicate > b.predicate ? 1 : 0));
  // One toFacts for both directions: a single entityRefs lookup for every ref on the page.
  const all = await toFacts(tx, [...out, ...inEdges.rows], 'out');
  const facts = all.slice(0, out.length);
  const incoming = all.slice(out.length).map((f) => ({ ...f, subject: f.object!, object: f.subject }));
  const nameFact = attrs.find((f) => f.predicate === 'name' && typeof f.value === 'string');
  return {
    id: entity.id,
    kind: entity.kind,
    name: nameFact ? (nameFact.value as string) : null,
    merged_from: from,
    facts,
    incoming,
    facts_counts: outEdges.counts,
    incoming_counts: inEdges.counts,
    counts_capped: [...new Set([...outEdges.capped, ...inEdges.capped])],
  };
}

export type EntityLookup =
  | { status: 'missing' }
  | { status: 'found'; view: EntityView }
  | { status: 'redirect'; redirect: string; view: EntityView };

/** Resolves an id, following merged_into to the target's view. */
export async function lookupEntity(tx: Tx, id: string): Promise<EntityLookup> {
  await preferGenericPlans(tx);
  const canon = (await canonicalIds(tx, [id])).get(id);
  if (!canon) return { status: 'missing' };
  const view = await entityView(tx, canon);
  if (!view) return { status: 'missing' };
  return canon === id ? { status: 'found', view } : { status: 'redirect', redirect: canon, view };
}
