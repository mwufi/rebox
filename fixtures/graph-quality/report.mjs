#!/usr/bin/env node
/**
 * Puts the results of both test suites into one report, as Markdown on stdout.
 *
 *   node fixtures/graph-quality/report.mjs <folder>              the folder that GRAPH_QUALITY_OUT named
 *   node fixtures/graph-quality/report.mjs <folder> --sign-off   also exits 1 when a failure blocks sign-off
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [folder, flag] = process.argv.slice(2);
if (!folder) {
  console.error('usage: report.mjs <folder> [--sign-off]');
  process.exit(2);
}
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const known = read(join(dirname(fileURLToPath(import.meta.url)), 'known-failures.json'));
const results = ['worker', 'api'].flatMap((name) => read(join(folder, `${name}.json`)).results).sort((a, b) => a.id.localeCompare(b.id));

const measures = { false_merge: 'False merges', missed_match: 'Missed matches', false_departure: 'False departures', evidence_mismatch: 'Evidence mismatches', leak: 'Private details visible', wrong_answer: 'Other wrong answers' };
const blocking = ['false_merge', 'false_departure', 'leak'];

/** An expectation counts once, however often it was played, and fails when any play fails. */
const tally = new Map();
const add = (category, measure, bad) => {
  const key = `${category} ${measure}`;
  const n = tally.get(key) ?? [0, 0];
  tally.set(key, [n[0] + (bad ? 1 : 0), n[1] + 1]);
};
const held = new Map();
for (const r of results) {
  const checks = new Map();
  for (const o of r.plays.flatMap((p) => p.outcomes)) if (o.measure) checks.set(o.key, { measure: o.measure, bad: (checks.get(o.key)?.bad ?? false) || o.held === false });
  for (const { measure, bad } of checks.values()) add(r.category, measure, bad);
  const h = held.get(r.category) ?? [0, 0];
  for (const p of r.plays) (h[0] += p.asked ?? 0), (h[1] += p.records ?? 0);
  held.set(r.category, h);
}
const categories = [...new Set(results.map((r) => r.category))];
const cell = (n) => (n?.[1] ? `${n[0]} / ${n[1]}` : '');
const sum = (measure) => categories.map((c) => tally.get(`${c} ${measure}`) ?? [0, 0]).reduce(([a, b], [c, d]) => [a + c, b + d], [0, 0]);
const row = (cells) => `| ${cells.join(' | ')} |`;

const failing = results.filter((r) => r.failed.length);
const blocks = blocking.filter((m) => sum(m)[0]);
const out = [
  '# Can the graph be trusted?',
  '',
  `${results.length} made-up scenarios, ${results.length - failing.length} pass and ${failing.length} fail. Sign-off is ${blocks.length ? `blocked by ${blocks.map((m) => measures[m].toLowerCase()).join(' and ')}` : 'not blocked by any wrong merge, invented departure or leak'}.`,
  '',
  '## Failures out of expectations',
  '',
  row(['', ...Object.values(measures), 'Records held for review']),
  row(['---', ...Object.keys(measures).map(() => '---:'), '---:']),
  ...categories.map((c) => row([c, ...Object.keys(measures).map((m) => cell(tally.get(`${c} ${m}`))), cell(held.get(c))])),
  row(['**all**', ...Object.keys(measures).map((m) => cell(sum(m))), cell([...held.values()].reduce(([a, b], [c, d]) => [a + c, b + d], [0, 0]))]),
  '',
  'An expectation counts once and fails if any play of it fails. Records held for review count every play, because what is held depends on what came first.',
  '',
  '## What fails',
  '',
  ...failing.flatMap((r) => [`- **${r.id}, ${r.title.toLowerCase()}.** ${known[r.id]?.what ?? `Not on record: ${r.failed.join(', ')}.`}${known[r.id] ? ` For ${known[r.id].for.length > 1 ? 'briefs' : 'brief'} ${known[r.id].for.join(', ')}.\n  - ${known[r.id].where}` : ''}`]),
  '',
  '## Nobody could tell',
  '',
  'Questions without a right answer in these records. They are in none of the numbers above.',
  '',
  ...results.flatMap((r) => {
    const answers = new Map();
    for (const u of r.plays.flatMap((p) => p.unknowns)) answers.set(u.question, (answers.get(u.question) ?? new Set()).add(Array.isArray(u.answer) ? u.answer.join(', ') || 'nothing' : String(u.answer)));
    return [...answers].map(([q, a]) => `- ${r.id}: ${q} Rebox said: ${[...a].join('; or, in another order, ')}.`);
  }),
  '',
  '## Real data',
  '',
  'Unmeasured. No authorized, redacted sample exists, so nothing here says how often these errors happen in a real graph.',
];
console.log(out.join('\n'));
if (flag === '--sign-off' && blocks.length) process.exit(1);
