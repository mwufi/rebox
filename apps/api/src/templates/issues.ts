/** What is wrong with a file or with values, named by the place to fix. */
import type { z } from 'zod';
import type { Path, Problem } from '../graph/check.js';

/** What is wrong, and where: `questions.0.question.predicates.0`, or `values.left`. */
export interface Issue {
  path: string;
  message: string;
}
export type Result<T> = ({ ok: true } & T) | { ok: false; issues: Issue[] };

export const issue = ({ path, message }: Problem): Issue => ({ path: path.join('.'), message });

/** One issue for each thing wrong. Of a union, the shape that the value came closest to. */
export function zodProblems(issues: readonly z.core.$ZodIssue[], base: Path = []): Problem[] {
  return issues.flatMap((i): Problem[] => {
    const path = [...base, ...(i.path as Path)];
    if (i.code === 'unrecognized_keys') return i.keys.map((k) => ({ path: [...path, k], message: 'unknown field' }));
    if (i.code === 'invalid_union' && i.errors.length) {
      const depth = (e: readonly z.core.$ZodIssue[]) => Math.min(...e.map((x) => x.path.length));
      const [closest] = [...i.errors].sort((a, b) => depth(b) - depth(a) || a.length - b.length);
      return zodProblems(closest!, path);
    }
    return [{ path, message: i.message }];
  });
}
