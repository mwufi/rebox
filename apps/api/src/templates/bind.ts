/**
 * Filling in a question (docs/TEMPLATES.md): puts a person's values in the places that a definition left
 * open, and gives back an ordinary body of POST /v0/graph. It runs nothing and looks nothing up, so whoever
 * runs the result is answered with what they may see.
 */
import { graphProblems, type Path, type Problem } from '../graph/check.js';
import { graphRequest, type GraphRequest } from '../graph/operations.js';
import type { Block } from '../pages.js';
import type { Vocab } from '../vocab.js';
import { inputAt, isObject, valueProblem, type Question } from './format.js';
import { issue, zodProblems, type Issue, type Result } from './issues.js';

export function fill(question: unknown, values: ReadonlyMap<string, string | number>): unknown {
  const input = inputAt(question);
  if (input !== null) return values.get(input);
  if (Array.isArray(question)) return question.map((v) => fill(v, values));
  if (isObject(question)) return Object.fromEntries(Object.entries(question).map(([k, v]) => [k, fill(v, values)]));
  return question;
}

/** What is wrong with a question whose places are all filled in. */
export function requestProblems(request: unknown, vocab: Vocab): Problem[] {
  const parsed = graphRequest.safeParse(request);
  return parsed.success ? graphProblems(parsed.data, vocab) : zodProblems(parsed.error.issues);
}

/** Where the definition says what `path` of the filled-in question is: an input, or null when it is fixed. */
function inputOn(question: unknown, path: Path): string | null {
  let at = question;
  for (const key of path) {
    if (typeof at !== 'object' || at === null) return null;
    at = (at as Record<string | number, unknown>)[key];
    const input = inputAt(at);
    if (input !== null) return input;
  }
  return null;
}

/** Fills in a question that `checkTemplate` accepted. `values` is keyed by input id. */
export function bindQuestion(q: Question, values: Readonly<Record<string, unknown>>, vocab: Vocab): Result<{ request: GraphRequest }> {
  const issues: Issue[] = [];
  const say = (id: string, message: string) => void issues.push(issue({ path: ['values', id], message }));
  const filled = new Map<string, string | number>();
  for (const id of Object.keys(values)) if (!q.inputs.some((i) => i.id === id)) say(id, 'unknown input');
  for (const input of q.inputs) {
    const value = Object.hasOwn(values, input.id) ? values[input.id] : 'default' in input ? input.default : undefined;
    if (value === undefined) {
      say(input.id, 'is needed');
      continue;
    }
    const problem = valueProblem(input, value);
    if (problem) say(input.id, problem);
    else filled.set(input.id, value as string | number);
  }
  if (issues.length) return { ok: false, issues };
  const request = fill(q.question, filled);
  const problems = requestProblems(request, vocab);
  if (problems.length) {
    return {
      ok: false,
      issues: problems.map((p) => {
        const input = inputOn(q.question, p.path);
        return issue(input === null ? { ...p, path: ['question', ...p.path] } : { ...p, path: ['values', input] });
      }),
    };
  }
  return { ok: true, request: request as GraphRequest };
}

/** The filled-in question as a block of a saved view (CONTRACTS §27), which is how an answer is kept. */
export const asBlock = (q: Question, request: GraphRequest): Block => ({ show: q.show, title: q.title, ...(q.note ? { note: q.note } : {}), question: request });
