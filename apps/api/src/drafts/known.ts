/**
 * The questions that a sentence can turn into (docs/TEMPLATES.md, "In ordinary words"). Each is written out
 * as contracts/templates has it, and is used only where an installed question asks exactly the same. So
 * a graph that words `founders` another way never gets a draft that means something else.
 */
import { isDeepStrictEqual } from 'node:util';
import type { Question, Template } from '../templates/format.js';
import { questionIssues } from '../templates/install.js';
import type { Vocab } from '../vocab.js';

const at = (input: string) => ({ input });
const step = (dir: 'in' | 'out', ...predicates: string[]) => ({ dir, predicates });
const stage = { attr: { predicate: 'stage', eq: at('stage') } };
const investors = step('in', 'led', 'took_part_in');
const firms = { paths: [[investors], [investors, step('out', 'managed_by')]], kinds: ['company'], limit: 100 };
const years = { from: at('since'), to: at('until') };

export const KNOWN = {
  former_role_founders: {
    op: 'discover',
    find: 'person',
    where: [
      { edge: { predicate: 'worked_at', to: at('employer'), past: true, property: { name: 'title', contains: at('role') } } },
      { edge: { predicate: 'founded', start_year: { ...years, fallback: 'founded_year' } } },
    ],
    limit: 100,
  },
  alumni_founders: { op: 'discover', find: 'person', where: [{ edge: { predicate: 'worked_at', to: at('employer'), past: true } }, { edge: { predicate: 'founded' } }], limit: 100 },
  stage_firms: { op: 'discover', from: { find: 'round', where: [stage] }, ...firms },
  stage_firms_in_years: { op: 'discover', from: { find: 'round', where: [stage, { edge: { predicate: 'raised', dir: 'in', start_year: years } }] }, ...firms },
  stage_funds: { op: 'discover', from: { find: 'round', where: [stage] }, paths: [[investors]], include: [step('out', 'managed_by')], kinds: ['fund'], limit: 100 },
  stage_people: { op: 'discover', from: { find: 'round', where: [stage] }, paths: [[investors]], kinds: ['person'], limit: 100 },
  works_by_theme: { op: 'discover', from: at('theme'), paths: [[step('in', 'explores')]], include: [step('in', 'wrote', 'composed')], kinds: ['book', 'poem'], limit: 100 },
  theme_between_works: { op: 'path', from: at('from'), to: at('to'), predicates: ['explores'], depth: 4 },
  connection_path: { op: 'path', from: at('start'), to: at('target'), predicates: ['knows', 'worked_at', 'founded'], depth: 4 },
  shared_contacts: { op: 'shared', from: at('left'), to: at('right'), predicates: ['knows'], kinds: ['person'], limit: 100 },
  shared_companies: { op: 'shared', from: at('left'), to: at('right'), predicates: ['worked_at', 'founded'], kinds: ['company'], limit: 100 },
} as const;
export type Known = keyof typeof KNOWN;

export interface Available {
  template: string;
  question: Question;
}

/** Those of them that this graph has installed and can still ask. */
export function available(templates: readonly Template[], vocab: Vocab): Map<Known, Available> {
  const found = new Map<Known, Available>();
  for (const t of templates) {
    const issues = questionIssues(t, vocab);
    for (const question of t.questions) {
      if (issues.get(question.id)!.length) continue;
      const known = (Object.keys(KNOWN) as Known[]).find((k) => isDeepStrictEqual(KNOWN[k], question.question));
      if (known && !found.has(known)) found.set(known, { template: t.id, question });
    }
  }
  return found;
}
