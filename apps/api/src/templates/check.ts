/** Whether a template can be used on a graph. It only compares words, so an owner can be told before anything is saved. */
import { clash, covers } from '../declare.js';
import type { Path, Problem } from '../graph/check.js';
import { OWN, SHARED } from '../routes/vocabulary.js';
import type { Predicate, Vocab } from '../vocab.js';
import { fill, requestProblems } from './bind.js';
import { inputAt, parseTemplate, repeats, visit, YEARS, type Question, type Template } from './format.js';
import { issue, type Result } from './issues.js';

/** The graph's vocabulary as it will be once the template's words are added, by the rules of `declare`. */
export function withVocabulary(vocab: Vocab, added: Template['vocabulary']): { vocab: Vocab; problems: Problem[] } {
  if (!added) return { vocab, problems: [] };
  const at: Path = ['vocabulary'];
  const problems = [...repeats(added.kinds, [...at, 'kinds']), ...repeats(added.predicates, [...at, 'predicates'])];
  const predicates = new Map(vocab.predicates);
  const kinds = new Set(vocab.kinds);
  const names = new Map(vocab.names);
  const widen = (p: Predicate, more: string[]) => predicates.set(p.id, { ...p, subject_kinds: [...p.subject_kinds, ...more.filter((k) => !covers(p, k))] });
  added.kinds.forEach(({ id, one, many }, i) => {
    if (OWN.includes(id)) problems.push({ path: [...at, 'kinds', i, 'id'], message: `${id} is what people keep for themselves` });
    if (kinds.has(id)) return;
    kinds.add(id);
    names.set(id, { one, many });
    for (const p of SHARED) if (predicates.has(p)) widen(predicates.get(p)!, [id]);
  });
  added.predicates.forEach((want, i) => {
    const path = [...at, 'predicates', i];
    want.subject_kinds.forEach((k, n) => !kinds.has(k) && problems.push({ path: [...path, 'subject_kinds', n], message: `list the kind ${k} under vocabulary.kinds` }));
    if (want.object_kind && want.object_kind !== '*' && !kinds.has(want.object_kind)) problems.push({ path: [...path, 'object_kind'], message: `list the kind ${want.object_kind} under vocabulary.kinds` });
    const has = predicates.get(want.id);
    const why = has && clash(has, want);
    if (why) problems.push({ path, message: `${want.id} ${why}` });
    else if (has) widen(has, want.subject_kinds);
    else predicates.set(want.id, { id: want.id, subject_kinds: want.subject_kinds, object_kind: want.object_kind ?? null, cardinality: want.cardinality, meta: want.meta ?? {} });
  });
  return { vocab: { predicates, kinds, names }, problems };
}

/** Each input at a value it allows, then every other kind and option in turn, so none is offered that cannot be asked. */
function* examples(q: Question): Generator<{ values: Map<string, string | number>; from?: Path }> {
  const entry = (id: string, kind: string) => `${kind === 'list' ? 'local' : 'rbx'}:${kind}:${id.replaceAll('_', '-')}`;
  const base = new Map<string, string | number>();
  const others: { id: string; value: string; from: Path }[] = [];
  q.inputs.forEach((input, i) => {
    const more = (key: string, values: string[]) => {
      base.set(input.id, values[0]!);
      values.slice(1).forEach((value, n) => others.push({ id: input.id, value, from: ['inputs', i, key, n + 1] }));
    };
    if (input.type === 'entry') more('kinds', input.kinds.map((k) => entry(input.id, k)));
    if (input.type === 'choice') more('options', input.options.map((o) => o.value));
    if (input.type === 'text') base.set(input.id, 'text');
    if (input.type === 'year') {
      // The end of a range is at its latest, the rest at their earliest.
      let end = false;
      visit(q.question, (v, path) => void (end ||= inputAt(v) === input.id && ['to', 'lte'].includes(String(path.at(-1)))));
      base.set(input.id, end ? (input.max ?? YEARS.max) : (input.min ?? YEARS.min));
    }
  });
  yield { values: base };
  for (const { id, value, from } of others) yield { values: new Map(base).set(id, value), from };
}

/** Whether a file can be used on a graph with this vocabulary: its words fit, and every question can be asked. */
export function checkTemplate(raw: unknown, graph: Vocab): Result<{ template: Template; vocab: Vocab }> {
  const parsed = parseTemplate(raw);
  if (!parsed.ok) return parsed;
  const { template } = parsed;
  const { vocab, problems } = withVocabulary(graph, template.vocabulary);
  template.questions.forEach((q, i) => {
    const at: Path = ['questions', i];
    const before = problems.length;
    q.inputs.forEach((input, n) => {
      if (input.type !== 'entry') return;
      input.kinds.forEach((k, m) => !vocab.kinds.has(k) && problems.push({ path: [...at, 'inputs', n, 'kinds', m], message: `unknown kind ${JSON.stringify(k)}` }));
    });
    if (problems.length > before) return;
    for (const { values, from } of examples(q)) {
      const found = requestProblems(fill(q.question, values), vocab);
      // What is wrong with the first example is wrong with the question; after that, with the value that changed.
      if (from) problems.push(...found.slice(0, 1).map((p) => ({ path: [...at, ...from], message: p.message })));
      else problems.push(...found.map((p) => ({ ...p, path: [...at, 'question', ...p.path] })));
      if (!from && found.length) break;
    }
  });
  return problems.length ? { ok: false, issues: problems.map(issue) } : { ok: true, template, vocab };
}
