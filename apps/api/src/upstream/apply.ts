/**
 * Bringing the copy of a public graph in line with what it says now (CONTRACTS §28). An entry is
 * replaced as a whole, so a correction, a withdrawal and a takedown there need no cases of their own,
 * and applying the same answer twice changes nothing.
 */
import { createHash } from 'node:crypto';
import { BORROWED } from '../copy.js';
import type { Tx } from '../db.js';
import { canonicalIds } from '../entities.js';
import { episode, foldFacts } from '../fold.js';
import { inspectKeys, type Wanted } from '../matching.js';
import { mergeInto, splitFrom } from '../merge.js';
import { isEdge, type Vocab } from '../vocab.js';
import { evidenceSchema, parseLayer, writeCopied, type ClaimIn } from '../writer.js';
import type { Entry } from './client.js';

/** The copy a page belongs to. */
export interface Copy {
  layer: string;
  worker: string;
  /** Writes the names that graph has from others; it has no trust, so whoever names the entry wins. */
  names: string;
  /** The id of this server: what that graph has from here is not taken back. */
  self: string;
  /** The address of the graph it is a copy of. */
  origin: string;
}

const kindOf = (id: string) => id.split(':')[1]!;
const hashOf = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
const mint = (id: string) => ({ mint: { id, kind: kindOf(id) } });
/** The entry's own page there, so every fact leads back to where it came from. */
export const pageOf = (origin: string, id: string) => `${origin}/e/${encodeURIComponent(id)}`;

function claimsOf(c: Copy, vocab: Vocab, e: Entry): object[] {
  return e.facts.flatMap((f) => {
    const p = vocab.predicates.get(f.predicate);
    if (!p || (f.object !== undefined && !/^rbx:[a-z]+:[a-z0-9-]+$/.test(f.object))) return [];
    const evidence = (f.evidence ?? []).flatMap((raw) => evidenceSchema.safeParse(raw).data ?? []).slice(0, 5);
    const one = isEdge(p) || p.cardinality === 'one';
    return [{
      subject: mint(e.id),
      predicate: f.predicate,
      ...(f.object ? { object: mint(f.object) } : {}),
      value: f.value,
      valid_from: f.from ?? null,
      valid_to: f.to ?? null,
      source_ref: one ? 'copy' : `copy:${hashOf(f.value)}`,
      evidence: [{ url: pageOf(c.origin, e.id) }, ...evidence],
    }];
  });
}

/** What to know an entry by that the graph there does not name itself. */
function knownOf(c: Copy, vocab: Vocab, e: Entry): object[] {
  return (e.known_as ?? []).flatMap((k) => {
    const p = vocab.predicates.get(k.predicate);
    if (!p || isEdge(p) || k.graph === c.self || !(p.id === 'name' || p.meta.identity)) return [];
    return [{
      subject: mint(e.id),
      predicate: k.predicate,
      value: k.value,
      source_ref: p.cardinality === 'one' ? BORROWED : `${BORROWED}:${hashOf(k.value)}`,
      evidence: [{ url: pageOf(c.origin, e.id) }],
    }];
  });
}

const refId = (r: ClaimIn['subject']) => ('id' in r ? r.id : r.mint.id);
const keyOf = (c: { source_ref: string; subject: string; predicate: string; object_id: string | null; value: unknown }) =>
  JSON.stringify([c.source_ref, c.subject, c.predicate, c.object_id, c.object_id ? episode(c.value) : '']);

export interface Applied {
  written: number;
  deleted: number;
  /** Facts this graph has no place for. */
  skipped: number;
}

/** Everything public; only the copy is written, but a merge may change an entry of another public layer. */
async function seePublic(tx: Tx): Promise<void> {
  await tx`select rebox_set_view(p.ids, p.ids) from (select array(select id from layer where scope = 'public') as ids) p`;
}
/** Everything there is, to leave alone what someone here still says something about. */
export async function seeAll(tx: Tx): Promise<void> {
  await tx`select rebox_set_view(p.ids, p.ids) from (select array(select id from layer) as ids) p`;
}

/** `entries` as they are now, and `gone` that are no longer there. */
export async function applyEntries(tx: Tx, c: Copy, vocab: Vocab, entries: readonly Entry[], gone: readonly string[]): Promise<Applied> {
  await seePublic(tx);
  const ids = entries.map((e) => e.id);
  const mints = entries.flatMap((e) => (e.merged_into ? [e.id, e.merged_into] : [e.id])).filter((id) => vocab.kinds.has(kindOf(id)));
  const { kept, written, skipped } = await writeCopied(tx, parseLayer(c.layer)!, c.worker, entries.flatMap((e) => claimsOf(c, vocab, e)), mints, vocab);
  const known = await writeCopied(tx, parseLayer(c.layer)!, c.names, entries.flatMap((e) => knownOf(c, vocab, e)), [], vocab);
  const now = new Set([...kept, ...known.kept].map((k) => keyOf({ source_ref: k.source_ref, subject: refId(k.subject), predicate: k.predicate, object_id: k.object ? refId(k.object) : null, value: k.value })));
  const held = await tx<{ id: string; source_ref: string; subject: string; predicate: string; object_id: string | null; value: unknown }[]>`
    select c.id::text as id, c.source_ref, c.subject, c.predicate, c.object_id, c.value from unnest(${ids}::text[]) s(id) join claim c on c.subject = s.id
    where c.layer_id = ${c.layer}`;
  const stale = held.filter((h) => !now.has(keyOf(h))).map((h) => h.id);
  let deleted = stale.length ? (await tx`delete from claim where id = any(${stale}::bigint[])`).count : 0;
  await followMerges(tx, c, entries);
  await joinDuplicates(tx, c, vocab, ids);
  if (gone.length) deleted += await forget(tx, c, gone);
  return { written: written + known.written, deleted, skipped };
}

/** The entries of the copy between two ids that the page covering them did not have. */
export async function missingBetween(tx: Tx, c: Copy, after: string, upTo: string | null, ids: readonly string[]): Promise<string[]> {
  await seePublic(tx);
  const rows = await tx<{ id: string }[]>`
    select e.id from entity e
    where e.id collate "C" > ${after || 'rbx:'} and e.id collate "C" < 'rbx;' ${upTo === null ? tx`` : tx`and e.id collate "C" <= ${upTo}`}
      and e.id <> all(${[...ids]}::text[])
      and (e.home_layer = ${c.layer} or exists (select 1 from claim x where x.subject = e.id and x.layer_id = ${c.layer} offset 0))`;
  return rows.map((r) => r.id);
}

/** What these were merged into here. */
export async function mergedInto(tx: Tx, ids: readonly string[]): Promise<string[]> {
  await seePublic(tx);
  return (await tx<{ root: string }[]>`select distinct root from entity_merge where member = any(${[...ids]}::text[])`).map((r) => r.root);
}

/** Merged there is merged here, and split there is split here, unless a steward of this graph decided otherwise. */
async function followMerges(tx: Tx, c: Copy, entries: readonly Entry[]): Promise<void> {
  const ids = entries.map((e) => e.id);
  const rows = await tx<{ id: string; merged_into: string | null; by: string | null }[]>`
    select e.id, e.merged_into, (select m.actor from merge_log m where m.from_id = e.id order by m.id desc limit 1) as by
    from entity e where e.id = any(${ids}::text[]) order by e.id for update of e`;
  const here = new Map(rows.map((r) => [r.id, r]));
  for (const e of entries) {
    const row = here.get(e.id);
    const into = e.merged_into ?? null;
    if (!row || row.merged_into === into || (row.by !== null && row.by !== c.worker)) continue;
    if (row.merged_into) await splitFrom(tx, e.id, row.merged_into, c.worker);
    if (!into) continue;
    // Its target may be missing (taken down here), or already be part of this one.
    const root = (await canonicalIds(tx, [into])).get(into);
    if (root && root !== e.id) await mergeInto(tx, e.id, into, c.worker);
  }
}

/**
 * Joins what this graph's own bots and people had already found under the same website or handle to the
 * entry of the copy, so what is said here lies on top of it. Private entries are joined by their spaces
 * (`reconcile` in crm/entries.ts), which may know more than everybody should be told.
 */
async function joinDuplicates(tx: Tx, c: Copy, vocab: Vocab, ids: readonly string[]): Promise<void> {
  const identity = [...vocab.predicates.values()].filter((p) => p.meta.identity).map((p) => p.id);
  const twins = await tx<{ id: string; kind: string }[]>`
    select distinct e.id, e.kind
    from unnest(${[...ids]}::text[]) s(id)
    join claim c on c.subject = s.id and c.layer_id = ${c.layer} and c.object_id is null and c.predicate = any(${identity}::text[])
    join claim o on o.predicate = c.predicate and o.value_text = c.value_text and o.object_id is null and not o.retract and o.layer_id <> ${c.layer}
    join entity e on e.id = o.subject and e.merged_into is null and e.kind = split_part(s.id, ':', 2) and e.id <> s.id
    where not exists (select 1 from claim x where x.subject = e.id and x.layer_id = ${c.layer} offset 0)`;
  if (twins.length === 0) return;
  const wanted = new Map(twins.map((t): [string, Wanted] => [t.id, { kind: t.kind, name: null, keys: [] }]));
  for (const f of await foldFacts(tx, { roots: [...wanted.keys()], dir: 'out', attributesOnly: true, predicates: ['name', ...identity] })) {
    const w = wanted.get(f.root)!;
    if (typeof f.value !== 'string') continue;
    if (f.predicate === 'name') w.name = f.value;
    else w.keys.push({ predicate: f.predicate, value: f.value });
  }
  const found = await inspectKeys(tx, [...wanted.values()]);
  const copied = new Set(ids);
  for (const [i, id] of [...wanted.keys()].entries()) {
    const others = found[i]!.candidates.filter((x) => x.id !== id);
    if (others.length !== 1 || others[0]!.conflicts.length || !copied.has(others[0]!.id)) continue;
    const into = others[0]!.id;
    const [parted] = await tx`select 1 from merge_log where op = 'split' and (from_id, into_id) in ((${id}, ${into}), (${into}, ${id})) limit 1`;
    if (!parted) await mergeInto(tx, id, into, c.worker);
  }
}

/**
 * Takes out what is no longer there. An entry goes with its facts, unless someone here has said
 * something about it: that is theirs, and stays, on an entry that then says no more than they did.
 */
export async function forget(tx: Tx, c: Copy, gone: readonly string[]): Promise<number> {
  await seeAll(tx);
  const list = [...gone];
  const facts = await tx`delete from claim where layer_id = ${c.layer} and (subject = any(${list}::text[]) or object_id = any(${list}::text[]))`;
  const alone = (
    await tx<{ id: string }[]>`
      select e.id from entity e where e.id = any(${list}::text[]) and e.home_layer = ${c.layer}
        and not exists (select 1 from claim x where x.subject = e.id offset 0) and not exists (select 1 from claim x where x.object_id = e.id offset 0)`
  ).map((r) => r.id);
  if (alone.length) {
    // What was merged into it there has nothing said about it, and goes with it.
    alone.push(...(
      await tx<{ id: string }[]>`
        select e.id from entity_merge m join entity e on e.id = m.member where m.root = any(${alone}::text[]) and e.home_layer = ${c.layer} and e.id <> all(${alone}::text[])
          and not exists (select 1 from claim x where x.subject = e.id offset 0) and not exists (select 1 from claim x where x.object_id = e.id offset 0)`
    ).map((r) => r.id));
    // What was joined to it stands on its own again.
    const joined = await tx<{ id: string; merged_into: string; layer: string | null }[]>`
      select e.id, e.merged_into, case when l.scope = 'public' then null else l.id end as layer
      from entity e join layer l on l.id = e.home_layer where e.merged_into = any(${alone}::text[]) and e.id <> all(${alone}::text[])`;
    for (const j of joined) await splitFrom(tx, j.id, j.merged_into, c.worker, j.layer);
    await tx`update entity set merged_into = null where merged_into = any(${alone}::text[])`;
    await tx`delete from entity_wiki where entity_id = any(${alone}::text[])`;
    await tx`delete from entity where id = any(${alone}::text[])`;
  }
  await seePublic(tx);
  return facts.count;
}
