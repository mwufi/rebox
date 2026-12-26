/** Making sure this graph knows the words of a program or of another graph (docs/PROTOCOL.md, "Declare"). It only adds. */
import type { Tx } from './db.js';
import { ApiError, validation, type ErrorDetail } from './errors.js';
import { SHARED, type PredicateIn } from './routes/vocabulary.js';
import type { Predicate } from './vocab.js';

export interface Added {
  kinds: string[];
  predicates: string[];
}

export interface Clash {
  id: string;
  why: string;
}

export const covers = (p: { subject_kinds: string[] }, kind: string) => p.subject_kinds.includes(kind) || p.subject_kinds.includes('*');

/** Why a predicate the graph has cannot stand for the one declared. */
export function clash(has: Predicate, want: PredicateIn): string | null {
  if ((has.object_kind === null) !== (want.object_kind == null)) return `is ${has.object_kind === null ? 'a field' : 'a link'} here`;
  if (has.object_kind !== null && has.object_kind !== '*' && has.object_kind !== want.object_kind) return `links to ${has.object_kind} here`;
  if (has.cardinality !== want.cardinality) return `holds ${has.cardinality} here`;
  const [a, b] = [has.meta.value_type ?? 'text', want.meta?.value_type ?? 'text'];
  return has.object_kind === null && a !== b ? `is of type ${a} here` : null;
}

type KindIn = { id: string; one: string; many: string };

/** What a graph with the predicates `rows` lacks of the words declared, or null when it has no vocabulary to add to. */
export function missingWords(rows: readonly Predicate[], kinds: readonly KindIn[], predicates: readonly PredicateIn[]) {
  const has = new Map(rows.map((r) => [r.id, r]));
  const name = has.get('name');
  if (!name) return null;
  const newKinds = kinds.filter((k) => !covers(name, k.id));
  const coming = new Set(newKinds.map((k) => k.id));

  const details: ErrorDetail[] = [];
  predicates.forEach((w, index) => {
    for (const kind of [...w.subject_kinds, w.object_kind]) {
      if (kind && kind !== '*' && !coming.has(kind) && !covers(name, kind)) details.push({ index, message: `${w.id}: list the kind ${kind} under kinds` });
    }
  });
  const clashes: Clash[] = predicates.flatMap((w) => {
    const why = has.has(w.id) ? clash(has.get(w.id)!, w) : null;
    return why ? [{ id: w.id, why }] : [];
  });
  const fitting = predicates.filter((w) => !clashes.some((c) => c.id === w.id));

  const fresh = fitting.filter((w) => !has.has(w.id));
  const wider = fitting.flatMap((w) => {
    const now = has.get(w.id);
    const more = now ? w.subject_kinds.filter((k) => !covers(now, k)) : [];
    return more.length ? [{ id: w.id, more }] : [];
  });
  return { newKinds, fresh, wider, clashes, details };
}

export const needsTemplateFirst = () => new ApiError(409, 'needs_template', 'the owner has to pick a template first');

/** Until the transaction ends, nobody else adds words or changes the ones there are. */
export async function lockVocabulary(tx: Tx): Promise<void> {
  await tx`select pg_advisory_xact_lock(hashtextextended('rebox.vocabulary', 0))`;
  await tx`select 1 from predicate for update`;
}

/** Adds what is missing. Predicates that exist with another shape are left alone and named in `clashes`. `check` runs before anything is written, and can refuse. */
export async function declare(
  tx: Tx,
  kinds: readonly KindIn[],
  predicates: readonly PredicateIn[],
  check: (missing: Added, clashes: Clash[]) => void = () => {},
): Promise<{ added: Added; clashes: Clash[] }> {
  await lockVocabulary(tx);
  const missing = missingWords(await tx<Predicate[]>`select id, subject_kinds, object_kind, cardinality, meta from predicate`, kinds, predicates);
  if (!missing) throw needsTemplateFirst();
  const { newKinds, fresh, wider, clashes, details } = missing;
  if (details.length) throw validation(details);
  const added = { kinds: newKinds.map((k) => k.id), predicates: [...fresh, ...wider].map((w) => w.id) };
  check(added, clashes);

  for (const k of newKinds) {
    await tx`
      update predicate set subject_kinds = array_append(subject_kinds, ${k.id})
      where id = any(${SHARED}::text[]) and not (subject_kinds && ${[k.id, '*']}::text[])`;
    await tx`insert into kind (id, one, many) values (${k.id}, ${k.one}, ${k.many}) on conflict (id) do nothing`;
  }
  for (const w of wider) {
    await tx`
      update predicate set subject_kinds = subject_kinds || array(select k from unnest(${w.more}::text[]) k where not k = any(subject_kinds)) where id = ${w.id}`;
  }
  for (const w of fresh) {
    await tx`
      insert into predicate (id, subject_kinds, object_kind, cardinality, meta)
      values (${w.id}, ${[...new Set(w.subject_kinds)]}, ${w.object_kind ?? null}, ${w.cardinality}, ${tx.json((w.meta ?? {}) as never)})`;
  }
  return { added, clashes };
}
