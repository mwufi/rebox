/**
 * A template as a file (docs/TEMPLATES.md): words a graph needs, and questions with places left open.
 * Everything here is data. `parseTemplate` looks at the file alone; `checkTemplate` (check.ts) also asks
 * whether each question can be asked of a graph's vocabulary.
 */
import { z } from 'zod';
import type { Path, Problem } from '../graph/check.js';
import { kindBody, predicate } from '../routes/vocabulary.js';
import { ENTITY_ID_RE } from '../writer.js';
import { issue, zodProblems, type Result } from './issues.js';

export const VERSION = 1;
export const MAX_TEXT = 200;
export const YEARS = { min: 1000, max: 9999 };
/** Of a file as JSON. */
export const MAX_TEMPLATE = 64_000;

const id = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, 'must match [a-z][a-z0-9_]*');
const label = z.string().trim().min(1).max(100);
const title = z.string().trim().min(1).max(200);
const note = z.string().trim().min(1).max(1000);
const year = z.number().int().min(YEARS.min).max(YEARS.max);

const common = { id, label, help: z.string().trim().min(1).max(300).optional() };
const input = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('entry'),
      ...common,
      kinds: z.array(z.string().regex(/^[a-z]+$/, 'must match [a-z]+')).min(1).max(16),
      default: z.undefined({ error: 'an entry cannot be a default: another graph does not have it, and its id may be private' }).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('choice'),
      ...common,
      options: z.array(z.object({ value: z.string().min(1).max(MAX_TEXT), label: label.optional() }).strict()).min(1).max(50),
      default: z.string().optional(),
    })
    .strict(),
  z.object({ type: z.literal('text'), ...common, default: z.string().optional() }).strict(),
  z.object({ type: z.literal('year'), ...common, min: year.optional(), max: year.optional(), default: year.optional() }).strict(),
]);
export type Input = z.infer<typeof input>;

const question = z
  .object({
    id,
    /** These four are a `connections` block of a view (CONTRACTS §27), except that values in `question` may be left open. */
    show: z.literal('connections'),
    title,
    note: note.optional(),
    question: z.record(z.string(), z.unknown()),
    inputs: z.array(input).max(8),
    /** Also ask it on the page of each entry that fits this input. */
    profile: z.object({ input: id, title: title.optional() }).strict().optional(),
  })
  .strict();
export type Question = z.infer<typeof question>;

export const templateSchema = z
  .object({
    version: z.literal(VERSION, { error: `must be ${VERSION}, the version this server reads` }),
    id,
    name: z.string().trim().min(1).max(100),
    description: note.optional(),
    /** The body of POST /v0/vocabulary (PROTOCOL.md, "Declare"): added where the graph does not have it. */
    vocabulary: z.object({ kinds: z.array(kindBody.omit({ hidden: true })).max(50).default([]), predicates: z.array(predicate).max(200).default([]) }).strict().optional(),
    questions: z.array(question).min(1).max(50),
  })
  .strict();
export type Template = z.infer<typeof templateSchema>;

// ── Places that may be left open ──

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The name of the input that belongs here, when this is a place left open. */
export const inputAt = (v: unknown): string | null => (isObject(v) && typeof v.input === 'string' && Object.keys(v).length === 1 ? v.input : null);

const FILTERS = '(?:from\\.)?where\\.\\d+\\.';
const TEXT = new RegExp(`^${FILTERS}(?:name|attr\\.(?:eq|contains)|edge\\.property\\.contains)$`);
/** Everything else is fixed: the operation, the links and their directions, the kinds, the limits. */
const PLACES: Record<Input['type'], RegExp> = {
  entry: new RegExp(`^(?:from|to|via|network\\.(?:from|list|ids\\.\\d+)|${FILTERS}edge\\.to)$`),
  choice: TEXT,
  text: TEXT,
  year: new RegExp(`^${FILTERS}(?:attr\\.(?:eq|gte|lte)|edge\\.start_year\\.(?:from|to))$`),
};
/** What belongs to one reading of an answer, or to one graph. */
const NOT_SHARED: Record<string, string> = {
  cursor: 'a page of an answer is not part of a question',
  since: 'what somebody has seen is not part of a question',
  crm: 'pipelines and custom fields belong to one private space',
};
const HOLDS_ID = /\b(?:rbx|local):[a-z]+:[a-z0-9-]+/;

/** A question nests far less than this. */
const MAX_DEPTH = 24;
const nests = (v: unknown, left: number): boolean => typeof v === 'object' && v !== null && (left === 0 || Object.values(v).some((x) => nests(x, left - 1)));

/** Why an input cannot have this value. */
export function valueProblem(input: Input, value: unknown): string | null {
  switch (input.type) {
    case 'entry': {
      const kind = typeof value === 'string' && value.length <= 240 ? ENTITY_ID_RE.exec(value)?.[2] : undefined;
      if (!kind) return 'must be the id of an entry';
      return input.kinds.includes(kind) ? null : `must be a ${input.kinds.join(' or ')}, not a ${kind}`;
    }
    case 'choice':
      return input.options.some((o) => o.value === value) ? null : `must be one of ${input.options.map((o) => o.value).join(', ')}`;
    case 'text':
      return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_TEXT ? null : `must be 1 to ${MAX_TEXT} characters of text`;
    case 'year': {
      const { min = YEARS.min, max = YEARS.max } = input;
      return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? null : `must be a year from ${min} to ${max}`;
    }
  }
}

/** Calls `see` for every value in the file, objects and lists included. */
export function visit(v: unknown, see: (v: unknown, path: Path) => void, path: Path = []): void {
  see(v, path);
  if (typeof v !== 'object' || v === null) return;
  for (const [k, x] of Object.entries(v)) visit(x, see, [...path, Array.isArray(v) ? Number(k) : k]);
}

export function repeats(items: readonly { id: string }[], path: Path): Problem[] {
  return items.flatMap(({ id }, i) => (items.findIndex((x) => x.id === id) < i ? [{ path: [...path, i, 'id'], message: `${id} appears twice` }] : []));
}

function questionProblems(q: Question): Problem[] {
  const problems = repeats(q.inputs, ['inputs']);
  const say = (path: Path, message: string) => void problems.push({ path, message });
  const inputs = new Map(q.inputs.map((i) => [i.id, i]));
  const used = new Set<string>();
  visit(q.question, (v, path) => {
    const at = path.join('.');
    const here: Path = ['question', ...path];
    const key = path.at(-1);
    if (typeof key === 'string' && Object.hasOwn(NOT_SHARED, key)) say(here, NOT_SHARED[key]!);
    if (isObject(v) && 'input' in v) {
      const name = inputAt(v);
      const input = inputs.get(name ?? '');
      if (name === null) return say(here, 'a place left open is {"input": "<id>"} and nothing else');
      used.add(name);
      if (!input) say(here, `there is no input ${JSON.stringify(name)}`);
      else if (!PLACES[input.type].test(at)) {
        const open = Object.values(PLACES).some((p) => p.test(at));
        say(here, open ? `an input of type ${input.type} does not go here` : 'this part of a question is fixed');
      }
    } else if (typeof v === 'string' && PLACES.entry.test(at)) {
      say(here, 'an entry has to be an input, so that the question works on another graph');
    }
  });
  q.inputs.forEach((input, i) => {
    if (!used.has(input.id)) say(['inputs', i], 'the question does not use this input');
    if (input.type === 'year' && (input.min ?? YEARS.min) > (input.max ?? YEARS.max)) say(['inputs', i, 'min'], 'must not be after max');
    else if ('default' in input && input.default !== undefined) {
      const problem = valueProblem(input, input.default);
      if (problem) say(['inputs', i, 'default'], problem);
    }
  });
  if (q.profile && inputs.get(q.profile.input)?.type !== 'entry') say(['profile', 'input'], 'must be one of the inputs of type entry');
  return problems;
}

/** Reads a file. What it says about the graph's words is `checkTemplate`'s to judge. */
export function parseTemplate(raw: unknown): Result<{ template: Template }> {
  if (nests(raw, MAX_DEPTH)) return { ok: false, issues: [{ path: '', message: 'is nested too deeply' }] };
  const size = JSON.stringify(raw)?.length ?? 0;
  if (size > MAX_TEMPLATE) return { ok: false, issues: [{ path: '', message: `must be at most ${MAX_TEMPLATE} characters of JSON` }] };
  const parsed = templateSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, issues: zodProblems(parsed.error.issues).map(issue) };
  const template = parsed.data;
  const problems: Problem[] = repeats(template.questions, ['questions']);
  visit(template, (v, path) => {
    if (typeof v === 'string' && HOLDS_ID.test(v)) problems.push({ path, message: 'holds the id of an entry, which means nothing on another graph and may be private' });
  });
  template.questions.forEach((q, i) => problems.push(...questionProblems(q).map((p) => ({ ...p, path: ['questions', i, ...p.path] }))));
  // An id written where an entry belongs is found twice.
  const once = problems.filter((p, i) => problems.findIndex((x) => x.path.join('.') === p.path.join('.')) === i);
  return once.length ? { ok: false, issues: once.map(issue) } : { ok: true, template };
}
