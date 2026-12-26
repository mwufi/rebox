/** One identity check for imports, interactive edits and programmatic lookup. */
import { z } from 'zod';
import type { Tx } from './db.js';
import { canonicalIds, entityRefs } from './entities.js';
import { badRequest } from './errors.js';
import { foldFacts } from './fold.js';
import { isShared, MAX_HOLDERS } from './keys.js';
import { isNormalizerName, normalizers } from './normalize.js';
import type { Vocab } from './vocab.js';

export interface Key {
  predicate: string;
  value: string;
}

/** Stable order for the id of a newly created entry. */
const KEY_ORDER = ['wikidata', 'domain', 'open_library', 'isbn', 'cosign_id', 'x_id', 'linkedin', 'x_handle', 'github', 'email', 'website', 'url'];
export const rank = (p: string) => (KEY_ORDER.includes(p) ? KEY_ORDER.indexOf(p) : KEY_ORDER.length);

/** Normalizes an identity value the way every other writer does; null when it is not one. */
export function normalizeKey(vocab: Vocab, kind: string, predicate: string, raw: string): Key | null {
  const p = vocab.predicates.get(predicate);
  if (!p?.meta.identity || !p.subject_kinds.includes(kind) || !isNormalizerName(p.meta.normalize)) return null;
  const value = normalizers[p.meta.normalize](raw);
  if (value === null || value.length > 1000 || (p.meta.normalize !== 'exact' && /\s/.test(value))) return null;
  return { predicate, value };
}

export interface Wanted {
  kind: string;
  name: string | null;
  keys: Key[];
}

/** The keys that say who this is; `info@acme.com` or `linktr.ee` is kept as a fact only. */
export const telling = (w: Wanted) => w.keys.filter((k) => !isShared(w.kind, k.predicate, k.value, w.name));

/** Un-merged entities whose visible name is exactly this one, ignoring case. */
export async function findByName(tx: Tx, wanted: readonly { kind: string; name: string }[]): Promise<string[][]> {
  if (wanted.length === 0) return [];
  const rows = wanted.map((w, i) => ({ i, kind: w.kind, name: w.name.trim().toLowerCase() }));
  if (rows.every((r) => !r.name)) return rows.map(() => []);
  const hits = await tx<{ i: number; id: string }[]>`
    with x as materialized (select * from jsonb_to_recordset(${tx.json(rows as never)}::jsonb) as x(i int, kind text, name text)),
    own as materialized (
      select c.subject, lower(c.value_text) as name from claim c join layer l on l.id = c.layer_id
      where l.scope <> 'public' and c.layer_id = any(rebox_visible()) and c.predicate = 'name' and not c.retract)
    select x.i, e.id from x join search_name s on lower(s.name) = x.name and s.layer_id = any(rebox_visible())
      join entity e on e.id = s.entity_id and e.kind = x.kind
    union
    select x.i, e.id from x join own o on o.name = x.name join entity e on e.id = o.subject and e.kind = x.kind`;
  const canon = await canonicalIds(
    tx,
    hits.map((h) => h.id),
  );
  // The search index can still contain a previous name, a merged alias, or a name
  // overridden in this view. Check the actual winning name before offering it.
  const names = new Map<string, string>();
  for (const f of await foldFacts(tx, { roots: [...new Set(canon.values())], dir: 'out', attributesOnly: true, predicates: ['name'] })) {
    if (typeof f.value === 'string') names.set(f.root, f.value.trim().toLowerCase());
  }
  const out: string[][] = wanted.map(() => []);
  for (const h of hits) {
    const id = canon.get(h.id);
    if (id && names.get(id) === rows[h.i]!.name && !out[h.i]!.includes(id)) out[h.i]!.push(id);
  }
  return out;
}

interface Candidate {
  id: string;
  matched: string[];
  conflicts: string[];
}

interface Inspection {
  id: string | null;
  review: boolean;
  candidates: Candidate[];
  ignored: string[];
}

const stable = ['wikidata', 'open_library', 'cosign_id', 'x_id'];
/** A person's own accounts, and the addresses that people share. Two people with one address and
 * different accounts are not joined without asking (the worker's ACCOUNT_KEYS and WEAK_KEYS). */
const accounts = ['github', 'linkedin', 'x_handle', 'hn_user'];
const shareable = ['email'];
const people = ['person', 'author'];

/** Retrieve possible holders via the text index, then check the effective facts. A withdrawn
 * identifier, a name alone or a key shared by many entries can never decide a match. */
export async function inspectKeys(tx: Tx, wanted: readonly Wanted[], publicOnly = false): Promise<Inspection[]> {
  const result: Inspection[] = wanted.map(() => ({ id: null, review: false, candidates: [], ignored: [] }));
  const rows = wanted.flatMap((w, i) =>
    w.keys.flatMap((k) => {
      if (!isShared(w.kind, k.predicate, k.value, w.name)) return [{ i, kind: w.kind, ...k }];
      result[i]!.ignored.push(k.predicate);
      return [];
    }),
  );
  if (!rows.length) return result;
  // Never fold an unbounded set of candidates for a shared key. Count distinct
  // canonical holders, not the sources repeating one person's identifier.
  const buckets = await tx<{ i: number; predicate: string; value: string; ids: string[] }[]>`
    select distinct x.i, x.predicate, x.value, array(
      select distinct coalesce(m.root, e.id) as id
      from claim c join entity e on e.id = c.subject and e.kind = x.kind
      left join entity_merge m on m.member = e.id
      where c.predicate = x.predicate and c.value_text = x.value and c.object_id is null and not c.retract
        and ${publicOnly ? tx`c.layer_id in (select id from layer where scope = 'public')` : tx`true`}
      limit ${MAX_HOLDERS + 1}
    ) as ids
    from jsonb_to_recordset(${tx.json(rows as never)}::jsonb) as x(i int, kind text, predicate text, value text)
    order by x.i, x.predicate, x.value`;
  const hits = buckets.flatMap(({ i, predicate, value, ids }) => {
    if (ids.length <= MAX_HOLDERS) return ids.sort().map((id) => ({ i, predicate, value, id }));
    if (!result[i]!.ignored.includes(predicate)) result[i]!.ignored.push(predicate);
    return [];
  });
  const roots = [...new Set(hits.map((h) => h.id))];
  const values = new Map<string, Set<string>>();
  const predicates = [...new Set([...stable, ...accounts, ...rows.map((k) => k.predicate)])];
  for (const f of await foldFacts(tx, { roots, dir: 'out', attributesOnly: true, predicates })) {
    if (typeof f.value !== 'string') continue;
    const k = `${f.root} ${f.predicate}`;
    values.set(k, (values.get(k) ?? new Set()).add(f.value));
  }
  const active = hits.filter((h) => values.get(`${h.id} ${h.predicate}`)?.has(h.value));
  for (const h of active) {
    const out = result[h.i]!;
    let candidate = out.candidates.find((c) => c.id === h.id);
    if (!candidate) {
      const w = wanted[h.i]!;
      const conflicts = stable.filter((p) => {
        if (p === 'x_id' && w.kind !== 'person') return false;
        const mine = w.keys.filter((k) => k.predicate === p);
        const theirs = values.get(`${h.id} ${p}`);
        return mine.length && theirs && !mine.some((k) => theirs.has(k.value));
      });
      candidate = { id: h.id, matched: [], conflicts };
      out.candidates.push(candidate);
    }
    if (!candidate.matched.includes(h.predicate)) candidate.matched.push(h.predicate);
  }
  for (const [i, out] of result.entries()) {
    const w = wanted[i]!;
    if (people.includes(w.kind)) {
      const doubtful = out.candidates.filter((c) => {
        if (c.conflicts.length || !c.matched.every((p) => shareable.includes(p))) return false;
        c.conflicts = accounts.filter((p) => w.keys.some((k) => k.predicate === p) && values.has(`${c.id} ${p}`));
        return c.conflicts.length > 0;
      });
      // An account of their own says who it is, whoever else has the address.
      if (out.candidates.some((c) => !c.conflicts.length && c.matched.some((p) => accounts.includes(p)))) out.candidates = out.candidates.filter((c) => !doubtful.includes(c));
    }
    const ambiguous = stable.filter(
      (p) => (p !== 'x_id' || w.kind === 'person') && new Set(w.keys.filter((k) => k.predicate === p).map((k) => k.value)).size > 1,
    );
    if (ambiguous.length) {
      out.review = true;
      for (const c of out.candidates) c.conflicts = [...new Set([...c.conflicts, ...ambiguous])];
      continue;
    }
    out.candidates.sort((a, b) => Math.min(...a.matched.map(rank)) - Math.min(...b.matched.map(rank)));
    const valid = out.candidates.filter((c) => !c.conflicts.length);
    // A stable id can distinguish two successive owners of the same handle.
    if (valid.length === 1 && (out.candidates.length === 1 || valid[0]!.matched.some((p) => stable.includes(p)))) out.id = valid[0]!.id;
    out.review = !out.id && out.candidates.length > 0;
  }
  return result;
}

export async function findByKeys(tx: Tx, wanted: readonly Wanted[]): Promise<string[][]> {
  return (await inspectKeys(tx, wanted)).map((m) => m.candidates.map((c) => c.id));
}

export const resolveRequest = z
  .object({
    kind: z.string().min(1).max(100),
    name: z.string().trim().min(1).max(300).optional(),
    keys: z.record(z.string().min(1).max(100), z.string().trim().min(1).max(1000)).default({}),
  })
  .strict()
  .refine((q) => Object.keys(q.keys).length <= 20 && (!!q.name || Object.keys(q.keys).length > 0));

export async function resolveIdentity(tx: Tx, vocab: Vocab, q: z.infer<typeof resolveRequest>) {
  if (!vocab.kinds.has(q.kind)) throw badRequest('Unknown kind');
  const keys = Object.entries(q.keys).map(([p, raw]) => {
    const key = normalizeKey(vocab, q.kind, p, raw);
    if (!key) throw badRequest(`Invalid identity key or value for ${q.kind} (${p})`);
    return key;
  });
  const match = (await inspectKeys(tx, [{ kind: q.kind, name: q.name ?? null, keys }]))[0]!;
  if (!match.candidates.length && q.name) {
    const [names] = await findByName(tx, [{ kind: q.kind, name: q.name }]);
    for (const id of names!.sort().slice(0, 10)) match.candidates.push({ id, matched: ['name'], conflicts: [] });
  }
  const refs = await entityRefs(
    tx,
    match.candidates.map((c) => c.id),
  );
  const candidates = match.candidates.flatMap(({ id, matched, conflicts }) => {
    const entity = refs.get(id);
    if (!entity || (matched[0] === 'name' && entity.name?.trim().toLowerCase() !== q.name?.toLowerCase())) return [];
    return [{ entity, matched, conflicts }];
  });
  return { status: match.id ? 'matched' : candidates.length ? 'review' : 'unmatched', id: match.id, candidates, ignored: match.ignored };
}
