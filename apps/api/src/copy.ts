/**
 * The public graph for another server to keep a copy of (docs/PROTOCOL.md, "Copy"): each entry with
 * what the graph says about it now. How it came to say so, which sources agree or were overruled,
 * stays here; a copy therefore changes when the answer does, and not before.
 *
 * It holds only what this graph says itself. What it has copied from graphs that it follows is theirs to
 * hand out: passed on, a fact would live on between two graphs that follow each other after the one that
 * said it took it back. An entry this graph has no name for comes with the one it was copied with.
 */
import type { Frag, Tx } from './db.js';
import { foldFacts, type FoldedRow } from './fold.js';

/** What a copy holds. A follower that has read another format reads everything again. 2: only the graph's own facts. */
export const COPY_FORMAT = 2;
/** How the `source_ref` of a borrowed name begins in a layer that holds a copy. It is never lent on. */
export const BORROWED = 'known';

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
/** Something to know an entry by that this graph has from another. */
export interface KnownAs {
  predicate: string;
  value: unknown;
  /** The id of the server it is from. */
  graph: string;
}
export interface CopiedEntry {
  id: string;
  /** This entry is the same as that one, which has all their facts. */
  merged_into?: string;
  facts: CopiedFact[];
  /** For an entry this graph gives no name itself: the name and identities it was copied with. */
  known_as?: KnownAs[];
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
  /** What it was merged into in the end. */
  root: string | null;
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
    select e.id, into_.id as merged_into, em.root, (
      select count(*)::int from (select 1 from claim c where c.subject = e.id limit ${MAX_CLAIMS + 1}) c) as claims
    from e left join entity into_ on into_.id = e.merged_into left join entity_merge em on em.member = e.id
    order by e.id collate "C"`;
  let sum = 0;
  let fit = rows.findIndex((r, i) => (sum += r.claims) > MAX_CLAIMS && i > 0);
  if (fit < 0) fit = rows.length;
  const page = rows.slice(0, fit);
  const copies = await tx<Source[]>`select layer_id, server_id, worker_id from upstream`;
  const copied = tx`c.layer_id = any(${copies.map((u) => u.layer_id)}::text[])`;
  const own = copies.length ? tx`not ${copied}` : tx`true`;

  const facts = new Map<string, CopiedFact[]>(page.map((r) => [r.id, []]));
  for (const f of await foldFacts(tx, { roots: page.filter((r) => !r.merged_into).map((r) => r.id), dir: 'out', only: own })) facts.get(f.root)!.push(factOf(f));
  // With nothing said about an entry (any more) there is nothing to copy: it is as if it were not there.
  const silent = page.filter((r) => !r.merged_into && facts.get(r.id)!.length === 0).map((r) => r.id);
  const empty = new Set(await unmentioned(tx, silent, own, copies, false));
  // An entry that was merged goes the way of the one it became.
  if (copies.length) {
    const roots = new Set(await unmentioned(tx, [...new Set(page.flatMap((r) => (r.merged_into && r.root ? [r.root] : [])))], own, copies, true));
    for (const r of page) if (r.merged_into && r.root && roots.has(r.root)) empty.add(r.id);
  }
  const found = new Set(rows.map((r) => r.id).filter((id) => !empty.has(id)));
  const unnamed = page.filter((r) => !r.merged_into && !empty.has(r.id) && !facts.get(r.id)!.some((f) => f.predicate === 'name')).map((r) => r.id);
  const known = copies.length ? await knownAs(tx, unnamed, copied, copies) : new Map<string, KnownAs[]>();
  return {
    entries: page.filter((r) => !empty.has(r.id)).map((r) => ({ id: r.id, ...(r.merged_into ? { merged_into: r.merged_into } : {}), facts: facts.get(r.id)!, ...(known.has(r.id) ? { known_as: known.get(r.id)! } : {}) })),
    gone: wanted?.filter((id) => !found.has(id)) ?? [],
    rest: wanted ? rows.slice(fit).map((r) => r.id) : [],
    next: 'after' in at && (fit < rows.length || rows.length === at.limit) ? page.at(-1)!.id : null,
  };
}

interface Source {
  layer_id: string;
  server_id: string;
  worker_id: string;
}

/**
 * Which of these this graph itself does not speak of: no link of its own leads to them, and nothing was
 * merged into them other than by following another graph. `facts`: nor does it say anything about them.
 */
async function unmentioned(tx: Tx, ids: readonly string[], own: Frag, copies: readonly Source[], facts: boolean): Promise<string[]> {
  if (ids.length === 0) return [];
  const group = tx`(select s.id as member union all select m.member from entity_merge m where m.root = s.id) g`;
  const rows = await tx<{ id: string }[]>`
    select s.id from unnest(${[...ids]}::text[]) s(id)
    where not exists (select 1 from ${group} cross join lateral (select 1 from claim c where c.object_id = g.member and not c.retract and ${own} limit 1) x)
      ${facts ? tx`and not exists (select 1 from ${group} cross join lateral (select 1 from claim c where c.subject = g.member and not c.retract and ${own} limit 1) x)` : tx``}
      and not exists (
        select 1 from entity m where m.merged_into = s.id
          and coalesce((select l.actor from merge_log l where l.from_id = m.id order by l.id desc limit 1), '') <> all(${copies.map((u) => u.worker_id)}::text[]))`;
  return rows.map((r) => r.id);
}

/** The name and identities these were copied with. A borrowed one is not lent on, or two graphs could keep it alive between them. */
async function knownAs(tx: Tx, ids: readonly string[], copied: Frag, copies: readonly Source[]): Promise<Map<string, KnownAs[]>> {
  const out = new Map<string, KnownAs[]>();
  if (ids.length === 0) return out;
  const predicates = (await tx<{ id: string }[]>`select id from predicate where id = 'name' or (object_kind is null and meta -> 'identity' = 'true'::jsonb)`).map((r) => r.id);
  const server = new Map(copies.map((u) => [u.layer_id, u.server_id]));
  for (const f of await foldFacts(tx, { roots: ids, dir: 'out', attributesOnly: true, predicates, only: tx`${copied} and not starts_with(c.source_ref, ${BORROWED})` })) {
    out.set(f.root, [...(out.get(f.root) ?? []), { predicate: f.predicate, value: f.value, graph: server.get(f.layer_id)! }]);
  }
  return out;
}
