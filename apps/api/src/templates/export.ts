/** An installed template as a file for another graph (docs/TEMPLATES.md, "Export"). */
import { META, OWN, SHARED } from '../routes/vocabulary.js';
import type { Predicate, Vocab } from '../vocab.js';
import { visit, type Template } from './format.js';

/** Where a question names links and fields, and where it names kinds. */
const WORDS = ['predicate', 'predicates', 'fallback'];
const KINDS = ['find', 'kinds'];

function namedIn(questions: Template['questions'], keys: string[]): string[] {
  const found: string[] = [];
  visit(questions, (v, path) => {
    const key = typeof path.at(-1) === 'number' ? path.at(-2) : path.at(-1);
    if (typeof v === 'string' && keys.includes(String(key))) found.push(v);
  });
  return found;
}

const PLURALS: Record<string, string> = { person: 'people', series: 'series' };
/** The kinds of the starter templates have no name of their own: the explorer makes it from the id, in this way. */
function nameOf(id: string, vocab: Vocab): { one: string; many: string } {
  const named = vocab.names.get(id);
  if (named) return { one: named.one, many: named.many };
  const titled = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const many = PLURALS[id] ?? (/[^aeiou]y$/.test(id) ? `${id.slice(0, -1)}ies` : `${id}${/(s|x|z|ch|sh)$/.test(id) ? 'es' : 's'}`);
  return { one: titled(id), many: titled(many) };
}

/**
 * The file, with every kind, field and link that its questions name, so that a graph which has none of
 * them can take it. Words are given as this graph has them now. No other kind of this graph is named.
 */
export function exportTemplate(t: Template, vocab: Vocab): Template {
  const { kinds: ownKinds = [], predicates: ownWords = [] } = t.vocabulary ?? {};
  const ids = new Set([...ownWords.map((p) => p.id), ...namedIn(t.questions, WORDS)]);
  const used = [...ids].sort().flatMap((id) => vocab.predicates.get(id) ?? []);
  const kinds = new Set([...ownKinds.map((k) => k.id), ...namedIn(t.questions, KINDS)]);
  // Of the fields that every kind has, the other kinds here are nobody's business.
  for (const p of used) if (!SHARED.includes(p.id)) for (const k of [...p.subject_kinds, p.object_kind]) if (k && k !== '*') kinds.add(k);
  for (const k of OWN) kinds.delete(k);
  const all = [...kinds].sort();
  const subjects = (p: Predicate) => all.filter((k) => p.subject_kinds.includes(k) || p.subject_kinds.includes('*'));
  return {
    version: t.version,
    id: t.id,
    name: t.name,
    ...(t.description === undefined ? {} : { description: t.description }),
    vocabulary: {
      kinds: all.map((id) => ({ id, ...nameOf(id, vocab) })),
      predicates: used
        .filter((p) => subjects(p).length)
        .map((p) => ({
          id: p.id,
          subject_kinds: subjects(p),
          object_kind: p.object_kind,
          cardinality: p.cardinality,
          meta: Object.fromEntries(Object.entries(p.meta).filter(([k]) => META.includes(k))),
        })),
    },
    questions: t.questions,
  };
}
