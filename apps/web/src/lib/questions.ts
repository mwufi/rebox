/**
 * The questions installed on a graph (docs/TEMPLATES.md), and filling them in. The server puts the values in
 * their places and gives back an ordinary graph question; nothing here reads what a question means.
 */
import { useEffect, useMemo } from 'react';
import { ApiError, type GraphQuestion, type Issue, type QuestionInput, type QuestionTemplate } from '../api';
import type { Values } from './explore';
import { askAgain, useApi, useAsync, useDebounced } from './hooks';

/** A question with the template it came in. */
export type InstalledQuestion = QuestionTemplate['questions'][number] & { template: string; from: string };

/** `op` in the address while an installed question is asked. The rest of the address is `q`, `v` and `in.<input>`. */
export const ASK = 'ask';
export const inputKey = (id: string) => `in.${id}`;
export const isInputKey = (key: string) => key.startsWith('in.');
export const nameOf = (q: InstalledQuestion) => `${q.template}.${q.id}`;

export function askLink(q: InstalledQuestion, given: Values = {}) {
  const params = new URLSearchParams({ op: ASK, q: nameOf(q), v: q.revision });
  for (const [id, value] of Object.entries(given)) if (value !== undefined) params.set(inputKey(id), value);
  return `/explore?${params}`;
}

/** The cache key of what is installed. */
export const QUESTIONS_KEY = 'questions';

/** None, on a server from before questions could be installed. */
export function useQuestions() {
  const client = useApi();
  const { data, error } = useAsync(QUESTIONS_KEY, (signal) =>
    client.questions({ signal }).catch((err: unknown) => {
      if (err instanceof ApiError && err.status === 404) return { templates: [] };
      throw err;
    }),
  );
  const questions = useMemo(() => data?.templates.flatMap((t) => t.questions.map((q): InstalledQuestion => ({ ...q, template: t.id, from: t.name }))), [data]);
  return { templates: data?.templates, questions, error };
}

/** What an input holds: what was given, or else its default. Cleared is not the same as not given. */
export const heldBy = (input: QuestionInput, given: Values) => given[input.id] ?? ('default' in input && input.default !== undefined ? String(input.default) : '');

/** The values to send, or what is still to do before there is something to send. */
export function readValues(q: InstalledQuestion, given: Values): { values: Record<string, string | number>; missing: QuestionInput[]; hint?: string } {
  const values: Record<string, string | number> = {};
  const missing: QuestionInput[] = [];
  let hint: string | undefined;
  for (const input of q.inputs) {
    const text = heldBy(input, given).trim();
    if (!text) missing.push(input);
    else if (input.type !== 'year') values[input.id] = text;
    else if (/^\d{4}$/.test(text)) values[input.id] = Number(text);
    else hint = `Enter a four-digit year in “${input.label}”.`;
  }
  if (missing.length) hint = `Fill in ${new Intl.ListFormat('en').format(missing.map((i) => `“${i.label}”`))} to see an answer.`;
  return { values, missing, hint };
}

export interface Filled {
  /** Exactly what is asked of the graph. */
  question?: GraphQuestion;
  hint?: string;
  missing: QuestionInput[];
  /** What the server would not accept, by input. */
  problems: ReadonlyMap<string, string>;
  /** What is wrong with no input in particular. */
  error?: string;
  /** The question on the graph is not the one this address was made for. */
  changed: boolean;
}

const NOTHING: Pick<Filled, 'missing' | 'problems' | 'changed'> = { missing: [], problems: new Map(), changed: false };

/** Fills in one revision of a question. An address that names another revision is not filled in, since it may mean something else. */
export function useFilled(q: InstalledQuestion | undefined, given: Values, revision?: string): Filled {
  const client = useApi();
  const changed = !!q && !!revision && revision !== q.revision;
  const read = q && readValues(q, given);
  const usable = q && read && !changed && !q.issues?.length;
  const body = usable && !read.hint ? { template: q.template, question: q.id, revision: q.revision, values: read.values } : null;
  const raw = body && JSON.stringify(body);
  const settled = useDebounced(raw, 180);
  const { data, error } = useAsync(raw && settled === raw ? `fill:${raw}` : null, (signal) => client.fillQuestion(body!, { signal }));
  const overtaken = error instanceof ApiError && error.body?.error === 'other_revision';
  useEffect(() => {
    if (overtaken) askAgain(QUESTIONS_KEY);
  }, [overtaken]);
  return useMemo(() => {
    if (!q || !read) return NOTHING;
    if (changed || overtaken) return { ...NOTHING, changed: true };
    if (!usable) return NOTHING;
    if (read.hint) return { ...NOTHING, hint: read.hint, missing: read.missing };
    const issues: Issue[] = (error instanceof ApiError && error.body?.issues) || [];
    const at = (i: Issue) => q.inputs.find((input) => i.path === `values.${input.id}`)?.id;
    const other = issues.filter((i) => !at(i)).map((i) => i.message);
    return {
      ...NOTHING,
      question: data?.request,
      problems: new Map(issues.flatMap((i) => (at(i) ? [[at(i)!, i.message]] : []))),
      error: other.length ? other.join('; ') : error && !issues.length ? error.message : undefined,
    };
    // `read` follows from the others.
  }, [q, raw, read?.hint, changed, data, error]);
}
