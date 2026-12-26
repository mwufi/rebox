/**
 * The public graph for another server to keep a copy of (docs/PROTOCOL.md, "Copy"): each entry with
 * what the graph says about it now. How it came to say so, which sources agree or were overruled,
 * stays here; a copy therefore changes when the answer does, and not before.
 */
import type { Tx } from './db.js';
import { foldFacts, type FoldedRow } from './fold.js';

/** Entries in one answer, and about how many claims may be read for it. One entry is always whole. */
export const COPY_PAGE = 200;
const MAX_CLAIMS = 10_000;
const MAX_EVIDENCE = 3;

export interface CopiedFact {
  predicate: string;
  /** The entry a link points at, as it was written: it may have been merged into another since. */
  object?: string;
  value: unknown;
  from?: string;
  to?: string;
  evidence?: unknown[];
}
export interface CopiedEntry {
  id: string;
  /** This entry is the same as that one, which has all their facts. */
  merged_into?: string;
  facts: CopiedFact[];
}
export interface CopyPage {
  entries: CopiedEntry[];
  /** By id only: these are not on the public graph (any more), or nothing is said about them. */
  gone: string[];
  /** By id only: too much for one answer; ask for these again. */
  rest: string[];
  /** In order only: where to go on, or null at the end. */
  next: string | null;
}

interface Row {
  id: string;
  merged_into: string | null;
  claims: number;
}

const factOf = (r: FoldedRow): CopiedFact => ({
  predicate: r.predicate,
  ...(r.object_id ? { object: r.object_id } : {}),
  value: r.value,
  ...(r.valid_from ? { from: r.valid_from.toISOString() } : {}),
  ...(r.valid_to ? { to: r.valid_to.toISOString() } : {}),
  ...(r.evidence?.length ? { evidence: r.evidence.slice(0, MAX_EVIDENCE) } : {}),
});

/** Runs in a view of the public layers alone. `at`: these entries, or the ones after an id. */
export async function readCopy(tx: Tx, at: { ids: readonly string[] } | { after: string; limit: number }): Promise<CopyPage> {
  const wanted = 'ids' in at ? [...new Set(at.ids)] : null;
  const rows = await tx<Row[]>`
    with e as materialized (
      select id, merged_into from entity
      where id collate "C" > ${'ids' in at ? 'rbx:' : at.after > 'rbx:' ? at.after : 'rbx:'} and id collate "C" < 'rbx;' ${'ids' in at ? tx`and id = any(${wanted!}::text[])` : tx``}
      order by id collate "C" ${'ids' in at ? tx`` : tx`limit ${at.limit}`})
    select e.id, into_.id as merged_into, (
      select count(*)::int from (select 1 from claim c where c.subject = e.id limit ${MAX_CLAIMS + 1}) c) as claims
    from e left join entity into_ on into_.id = e.merged_into
    order by e.id collate "C"`;
  let sum = 0;
  let fit = rows.findIndex((r, i) => (sum += r.claims) > MAX_CLAIMS && i > 0);
  if (fit < 0) fit = rows.length;
  const page = rows.slice(0, fit);
  const facts = new Map<string, CopiedFact[]>(page.map((r) => [r.id, []]));
  for (const f of await foldFacts(tx, { roots: page.filter((r) => !r.merged_into).map((r) => r.id), dir: 'out' })) facts.get(f.root)!.push(factOf(f));
  // Once everything about an entry was withdrawn there is nothing to copy: it is as if it were not there.
  const silent = page.filter((r) => !r.merged_into && facts.get(r.id)!.length === 0).map((r) => r.id);
  const empty = new Set(
    silent.length
      ? (
          await tx<{ id: string }[]>`
            select s.id from unnest(${silent}::text[]) s(id)
            where not exists (select 1 from claim c where c.object_id = s.id and not c.retract offset 0)
              and not exists (select 1 from entity m where m.merged_into = s.id)`
        ).map((r) => r.id)
      : [],
  );
  const found = new Set(rows.map((r) => r.id).filter((id) => !empty.has(id)));
  return {
    entries: page.filter((r) => !empty.has(r.id)).map((r) => ({ id: r.id, ...(r.merged_into ? { merged_into: r.merged_into } : {}), facts: facts.get(r.id)! })),
    gone: wanted?.filter((id) => !found.has(id)) ?? [],
    rest: wanted ? rows.slice(fit).map((r) => r.id) : [],
    next: 'after' in at && (fit < rows.length || rows.length === at.limit) ? page.at(-1)!.id : null,
  };
}
