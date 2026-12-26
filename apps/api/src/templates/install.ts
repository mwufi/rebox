/**
 * Installing a template file (docs/TEMPLATES.md, "Install"). A preview and an installation make the same
 * plan, so what was shown is what is done, or the installation is refused.
 */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Tx } from '../db.js';
import { declare, lockVocabulary, missingWords, needsTemplateFirst, type Added } from '../declare.js';
import { ApiError } from '../errors.js';
import type { Problem } from '../graph/check.js';
import { readVocab, type Vocab } from '../vocab.js';
import { checkTemplate } from './check.js';
import { exportTemplate } from './export.js';
import { visit, type Question, type Template } from './format.js';
import { issue, type Issue } from './issues.js';

const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 32);

/** Which version of a question this is. It stays the same when others of the template change. */
export const revisionOf = (q: Question): string => digest(q);

export const refused = (error: 'invalid_template' | 'invalid_values', issues: Issue[]) =>
  new ApiError(400, error, issues.map((i) => [i.path, i.message].filter(Boolean).join(': ')).join('; '), undefined, { issues });

export interface Preview {
  id: string;
  name: string;
  /** installed: this graph has all of it, and nothing would change. */
  state: 'new' | 'changed' | 'installed';
  /** What it is called now, when that would change. */
  was?: { name: string; description?: string };
  kinds: { adds: { id: string; one: string; many: string }[]; has: string[] };
  fields: { adds: { id: string; label: string; subject_kinds: string[]; object_kind: string | null }[]; widens: { id: string; kinds: string[] }[]; has: string[] };
  /** `pages`: the kinds of entry whose page shows it. */
  questions: { id: string; title: string; state: 'new' | 'changed' | 'same'; pages: string[] }[];
  removes: { id: string; title: string }[];
  /** Stands for this plan. An installation has to name it. */
  basis: string;
}

export async function installed(tx: Tx): Promise<Template[]> {
  return (await tx<{ file: Template }[]>`select file from question_template order by installed_at, id`).map((r) => r.file);
}

export async function installedOne(tx: Tx, id: string): Promise<Template | null> {
  const [row] = await tx<{ file: Template }[]>`select file from question_template where id = ${id}`;
  return row?.file ?? null;
}

const pagesOf = (q: Question): string[] => q.inputs.flatMap((i) => (i.type === 'entry' && i.id === q.profile?.input ? i.kinds : []));

/** Whether the graph has the words of `file` already, as part of the template `now`. */
function sameWords(file: Template, now: Template, vocab: Vocab): boolean {
  const mine = exportTemplate(now, vocab).vocabulary!;
  const within = (want: { id: string }[] = [], has: { id: string }[]) => want.every((w) => has.some((h) => h.id === w.id));
  return within(file.vocabulary?.kinds, mine.kinds) && within(file.vocabulary?.predicates, mine.predicates);
}

/** Checks a file against the graph as it is, and says what installing it would do. Writes nothing. */
export async function previewTemplate(tx: Tx, raw: unknown): Promise<{ template: Template; preview: Preview }> {
  const { vocab, rows } = await readVocab(tx);
  if (!vocab.predicates.has('name')) throw needsTemplateFirst();
  const checked = checkTemplate(raw, vocab);
  if (!checked.ok) throw refused('invalid_template', checked.issues);
  const { template } = checked;
  const problems: Problem[] = [];
  visit(template, (v, path) => {
    if (typeof v === 'string' && /[\0\p{Cs}]/u.test(v)) problems.push({ path, message: 'has a character that cannot be stored' });
  });
  const { kinds = [], predicates = [] } = template.vocabulary ?? {};
  const missing = missingWords(rows, kinds, predicates)!;
  problems.push(...missing.details.map((d) => ({ path: ['vocabulary', 'predicates', d.index], message: d.message })));
  if (problems.length) throw refused('invalid_template', problems.map(issue));

  const now = await installedOne(tx, template.id);
  const { newKinds, fresh, wider } = missing;
  const adds = newKinds.length + fresh.length + wider.length > 0;
  const about = ({ name, description }: Template) => ({ name, ...(description === undefined ? {} : { description }) });
  const renamed = now !== null && !isDeepStrictEqual(about(now), about(template));
  const same = now !== null && !adds && !renamed && isDeepStrictEqual(now.questions, template.questions) && sameWords(template, now, vocab);
  const without = (all: { id: string }[], gone: { id: string }[]) => all.map((x) => x.id).filter((id) => !gone.some((g) => g.id === id));
  const plan: Omit<Preview, 'basis'> = {
    id: template.id,
    name: template.name,
    state: now === null ? 'new' : same ? 'installed' : 'changed',
    ...(renamed ? { was: about(now) } : {}),
    kinds: { adds: newKinds.map(({ id, one, many }) => ({ id, one, many })), has: without(kinds, newKinds) },
    fields: {
      adds: fresh.map((p) => ({ id: p.id, label: p.meta?.label ?? p.id, subject_kinds: p.subject_kinds, object_kind: p.object_kind ?? null })),
      widens: wider.map((w) => ({ id: w.id, kinds: w.more })),
      has: without(predicates, [...fresh, ...wider]),
    },
    questions: template.questions.map((q) => {
      const was = now?.questions.find((x) => x.id === q.id);
      return { id: q.id, title: q.title, state: !was ? 'new' : isDeepStrictEqual(was, q) ? 'same' : 'changed', pages: pagesOf(q) };
    }),
    removes: (now?.questions ?? []).filter((q) => !template.questions.some((x) => x.id === q.id)).map(({ id, title }) => ({ id, title })),
  };
  return { template, preview: { ...plan, basis: digest([template, now, plan]) } };
}

/** Does what the preview with this `basis` said, all of it or nothing. Installing what is there already changes nothing. */
export async function installTemplate(tx: Tx, raw: unknown, basis: string, actor: string): Promise<{ template: Template; state: Preview['state']; added: Added }> {
  await lockVocabulary(tx);
  const { template, preview } = await previewTemplate(tx, raw);
  const { state } = preview;
  if (state === 'installed') return { template, state, added: { kinds: [], predicates: [] } };
  if (preview.basis !== basis) throw new ApiError(409, 'stale_preview', 'this is not what the preview showed; look at the new one', undefined, { preview });
  const { added } = await declare(tx, template.vocabulary?.kinds ?? [], template.vocabulary?.predicates ?? []);
  await tx`
    insert into question_template (id, file, installed_by) values (${template.id}, ${JSON.stringify(template)}::text::json, ${actor})
    on conflict (id) do update set file = excluded.file, installed_by = excluded.installed_by, updated_at = now()`;
  return { template, state, added };
}

/** What keeps each installed question from being asked, now that the graph's words may have changed. */
export function questionIssues(t: Template, vocab: Vocab): Map<string, Issue[]> {
  return new Map(
    t.questions.map((q) => {
      const { vocabulary: _, ...bare } = t;
      const r = checkTemplate({ ...bare, questions: [q] }, vocab);
      return [q.id, r.ok ? [] : r.issues.map((i) => ({ ...i, path: i.path.replace(/^questions\.0\.?/, '') }))];
    }),
  );
}
