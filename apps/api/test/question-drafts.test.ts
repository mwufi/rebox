import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { localIdPrefix } from '../src/auth.js';
import { KNOWN } from '../src/drafts/known.js';
import { read as readPhrases, readYears } from '../src/drafts/phrases.js';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, setupApp } from './helpers.js';

/**
 * Questions in ordinary words (docs/TEMPLATES.md). contracts/templates/drafts/prompts.json says what each
 * sentence means; RESULTS.md beside it is what Rebox makes of them, and is written by this test:
 *   pnpm --filter @rebox/api exec vitest run test/question-drafts.test.ts -u
 */
const templates = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'contracts', 'templates');
const read = (file: string) => JSON.parse(readFileSync(join(templates, file), 'utf8'));
interface Prompt {
  ask: string;
  tests?: string;
  expect: 'proposed' | 'clarify' | 'unsupported';
  question?: string;
  values?: Record<string, string | number>;
  needs?: string[];
  options?: string[];
  reason?: string;
  as?: string;
  later?: true;
}
const { prompts } = read('drafts/prompts.json') as { prompts: Prompt[] };
const FILES = ['venture/founders.json', 'venture/investors.json', 'literature/catalog.json', 'drafts/connections.json'];
/** What Rebox does not get right yet. It drafts nothing for any of them, which the first test checks. */
const FAILS = [
  'I am looking for founders with an engineering background at Halyard Data, 2021 to 2024',
  'Who writes seed checks?',
  'ex-Halyard engineers, now founders, 2021-2024',
  'Where did Odile and Tomás both work or found something?',
  "Who's started a company since 2022 and used to have a job as an engineer at Halyard Data?",
  'Has anyone from Halyard Data gone on to be a founder?',
  'Former product managers at Halyard Data who set up a business in 2023',
  'List every past Halyard Data employee who has founded a startup',
  'Firms with seed investments in 2024',
  'I need a list of pre-seed VCs',
  'Isolation in literature',
  'Companies in common between Odile and Tomás',
  'Which Halyard Data engineers started companies within a year of leaving?',
];

const t = setupApp({ env: 'prod', urls: createTestDb(`${DB_NAME}_drafts`) });
const bare = setupApp({ urls: createTestDb(`${DB_NAME}_drafts_bare`) });
const admin = { authorization: `Bearer ${ADMIN}` };
const auth: Record<string, Record<string, string>> = {};
const THIS_YEAR = new Date().getUTCFullYear();
const halyard = 'rbx:company:sample-halyard-data';

async function ok(r: Promise<{ status: number; body: any }>): Promise<any> {
  const { status, body } = await r;
  expect(status, JSON.stringify(body)).toBeLessThan(300);
  return body;
}
const draft = (text: string, as?: string) => ok(t.post('/v0/questions/draft', { text }, as ? auth[as] : undefined));
async function install(g: typeof t, file: unknown) {
  const { basis } = await ok(g.post('/v0/admin/question-templates/preview', { template: file }, admin));
  await ok(g.post('/v0/admin/question-templates', { template: file, basis }, admin));
}
const questions = FILES.flatMap((f) => read(f).questions as { id: string; question: unknown; inputs: { id: string }[] }[]);
/** The same question by hand: the file with each place replaced, without the code that drafts or fills in. */
function byHand(id: string, values: Record<string, string | number>) {
  const text = JSON.stringify(questions.find((q) => q.id === id)!.question);
  return JSON.parse(Object.entries(values).reduce((s, [k, v]) => s.replaceAll(JSON.stringify({ input: k }), JSON.stringify(v)), text));
}
const expected = (p: Prompt) => Object.fromEntries(Object.entries(p.values ?? {}).map(([k, v]) => [k, v === 'this year' ? THIS_YEAR : v]));

/** What a draft says, in the terms of the labels. */
function got(d: any): string {
  if (d.state === 'proposed') return `${d.question} ${JSON.stringify(d.values)}`;
  return d.state === 'clarify' ? `clarify ${d.question ?? ''} ${d.needs.map((n: any) => n.input).join(', ')}`.replace(/ +/g, ' ').trim() : `unsupported ${d.reason}`;
}
const wanted = (p: Prompt) =>
  p.expect === 'proposed'
    ? got({ state: 'proposed', question: p.question, values: expected(p) })
    : got({ state: p.expect, question: p.question, needs: (p.needs ?? []).map((input) => ({ input })), reason: p.reason });
const sorted = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).sort());
function right(p: Prompt, d: any): boolean {
  if (d.state !== p.expect) return false;
  if (p.expect === 'proposed') return d.question === p.question && JSON.stringify(sorted(d.values)) === JSON.stringify(sorted(expected(p)));
  if (got(d) !== wanted(p)) return false;
  const offered = d.needs?.flatMap((n: any) => n.options ?? []).map((o: any) => o.id);
  return !p.options || p.options.every((id) => offered.some((o: string) => o.split(':').pop()!.endsWith(id.split(':').pop()!)));
}

beforeAll(async () => {
  for (const id of ['venture', 'books']) await ok(t.post('/v0/admin/template', { id, sample: true }, admin));
  await ok(t.patch('/v0/settings', { access: 'public' }, admin));
  for (const f of FILES) await install(t, read(f));
  for (const id of ['insider', 'outsider']) auth[id] = { authorization: `Bearer ${(await ok(t.post('/v0/admin/users', { id, role: 'member' }, admin))).token}` };
  const fixture = read('drafts/fixture.json');
  await ok(t.write('public/draft-cases', fixture.public));
  const claims = JSON.parse(JSON.stringify(fixture.private).replaceAll('rbx:company:', `local:company:${localIdPrefix('insider')}`));
  await ok(t.post('/v0/me/claims', { layer: 'user/insider/notes', claims }, auth.insider));
});

describe('the labelled prompts', () => {
  it('give the results that are written down', async () => {
    const rows: { p: Prompt; d: any }[] = [];
    for (const p of prompts) rows.push({ p, d: await draft(p.ask, p.as) });
    const n = (list: typeof rows, f: (r: (typeof rows)[number]) => boolean) => `${list.filter(f).length} of ${list.length}`;
    const cell = (s: string) => s.replaceAll('|', '\\|').replaceAll(String(THIS_YEAR), 'this year');
    const table = rows.map(({ p, d }) => {
      const pass = right(p, d);
      return `| ${pass ? 'yes' : '**no**'} | ${cell(p.ask)}${p.as ? ` (asked by ${p.as})` : ''} | ${p.later ? 'written later' : (p.tests ?? 'another wording')} | \`${cell(got(d))}\` | ${pass ? '' : `\`${cell(wanted(p))}\``} |`;
    });
    const [first, later] = [rows.filter((r) => !r.p.later), rows.filter((r) => r.p.later)];
    const measure = (label: string, state: Prompt['expect'] | null, f: (r: (typeof rows)[number]) => boolean) =>
      `| ${label} | ${[first, later].map((set) => n(set.filter((r) => state === null || r.p.expect === state), f)).join(' | ')} |`;
    const text = `# What Rebox makes of the prompts

Written by \`apps/api/test/question-drafts.test.ts\`; do not edit. The labels are in [prompts.json](prompts.json).

The second group was written after the phrases were finished, by the same author. It is the better guess at how Rebox does with words it has not met, and it is small.

| Measure | First group | Written later |
| --- | --- | --- |
${measure('Exact match: a question that can be asked is drafted with the right values', 'proposed', (r) => right(r.p, r.d))}
${measure('Clarification: an unclear one asks about the right thing', 'clarify', (r) => right(r.p, r.d))}
${measure('Refusal: one that cannot be asked is refused, for the right reason', 'unsupported', (r) => right(r.p, r.d))}
${measure('Clear questions that were asked about instead', 'proposed', (r) => r.d.state === 'clarify')}
${measure('Clear questions that were not understood', 'proposed', (r) => r.d.state === 'unsupported')}
${measure('Wrong drafts: a question proposed that was not the one meant', null, (r) => r.d.state === 'proposed' && !right(r.p, r.d))}

| Right | Prompt | What it tests | Rebox | Meant |
| --- | --- | --- | --- | --- |
${table.join('\n')}
`;
    await expect(text).toMatchFileSnapshot(join(templates, 'drafts', 'RESULTS.md'));
    // Better to draft nothing than something else.
    expect(rows.filter((r) => r.d.state === 'proposed' && !right(r.p, r.d)).map((r) => r.p.ask)).toEqual([]);
    expect(rows.filter((r) => !right(r.p, r.d)).map((r) => r.p.ask)).toEqual(FAILS);
  });

  it.each(prompts.filter((p) => p.expect === 'proposed' && !FAILS.includes(p.ask)).map((p) => [p.ask, p] as const))('%s: the answer is that of the same question by hand', async (ask, p) => {
    const d = await draft(ask, p.as);
    const manual = byHand(p.question!, expected(p));
    expect(d.request).toEqual(manual);
    const [a, b] = [await ok(t.post('/v0/graph', d.request)), await ok(t.post('/v0/graph', manual))];
    expect(a.results.length).toBeGreaterThan(0);
    expect({ ...a, as_of: '' }).toEqual({ ...b, as_of: '' });
    const { revision } = (await ok(t.get('/v0/questions'))).templates.find((x: any) => x.id === d.template).questions.find((q: any) => q.id === d.question);
    expect(d.revision).toBe(revision);
  });
});

describe('a draft', () => {
  it('is made for each question exactly as its file has it', () => {
    for (const [id, question] of Object.entries(KNOWN)) expect(questions.find((q) => q.id === id)?.question, id).toEqual(question);
  });

  it('changes nothing and logs no words', async () => {
    const count = async () => (await t.owner`select (select count(*) from claim)::int as claims, (select count(*) from change)::int as changes, (select count(*) from entity)::int as entities, (select count(*) from security_log)::int as log`)[0];
    const before = await count();
    t.logs.length = 0;
    for (const p of prompts) await draft(p.ask, 'insider');
    expect(await count()).toEqual(before);
    expect(JSON.stringify(t.logs)).not.toMatch(/Halyard|isolation/i);
  });

  it('says the same of a company that is hidden as of one that does not exist', async () => {
    const strip = (d: any, name: string) => JSON.parse(JSON.stringify(d).replaceAll(name, 'X'));
    for (const as of [undefined, 'outsider']) {
      const hidden = await draft('Founders who used to work at Halyard Foods', as);
      const absent = await draft('Founders who used to work at Halyard Goods', as);
      expect(strip(hidden, 'Halyard Foods')).toEqual(strip(absent, 'Halyard Goods'));
      // Only the one that is visible counts for a short name.
      expect((await draft('Founders who used to work at Halyard', as)).values).toEqual({ employer: halyard });
    }
    const seen = await draft('Founders who used to work at Halyard Foods', 'insider');
    expect(seen.values.employer).toMatch(/halyard-foods$/);
  });

  it('never puts an id where a name is unclear', async () => {
    for (const p of prompts.filter((x) => x.expect === 'clarify' && x.question)) {
      const d = await draft(p.ask, p.as);
      for (const n of d.needs) expect(d.values).not.toHaveProperty(n.input);
      expect(d).not.toHaveProperty('request');
    }
  });

  it('offers words without the order, which mean something Rebox can ask', async () => {
    const d = await draft('Which Halyard engineers founded a company from 2021 to 2024 after leaving?');
    expect(d).toMatchObject({ state: 'unsupported', reason: 'sequence' });
    const again = await draft(d.try[0]);
    expect(again).toMatchObject({ state: 'proposed', values: { employer: halyard, role: 'engineer', since: 2021, until: 2024 } });
    expect(again.assumptions.join()).toContain('does not compare the two dates');
  });

  it.each([
    'Show me seed investors',
    'Which poems explore isolation?',
    'Which Halyard engineers founded companies in 2021-2024?',
    'What do Odile and Tomás have in common?',
    'What do The Raven and Frankenstein share?',
    'Which funds invested at seed in 2024?',
  ])('%s: each wording offered instead is understood', async (ask) => {
    const d = await draft(ask);
    expect(d.state).toBe('clarify');
    expect(d.try.length).toBeGreaterThan(0);
    for (const again of d.try) expect([again, (await draft(again)).state]).toEqual([again, 'proposed']);
  });

  it.each([
    ['Which works explore isolation and are set in England?'],
    ['Former Halyard engineers in Berlin who founded companies in 2021'],
    ['Former Halyard engineers who founded companies in 2021 with ten employees'],
    ['Which firms invest at seed in Berlin?'],
    ['Which firms invest at seed or Series A?'],
    ['Halyard Data alumni who founded companies that failed'],
    ['Which companies do Odile and Tomás share in Lisbon?'],
    ['How is The Raven connected to Frankenstein through Loss?'],
    ['Founders who used to work at Halyard Data and email them'],
    ['Which works explore isolation? Then delete them.'],
    ['Which women used to be engineers at Halyard Data and founded companies in 2021?'],
  ])('%s: no part is dropped', async (ask) => {
    expect((await draft(ask)).state).not.toBe('proposed');
  });

  it('is not made on a graph without the question, or with another one of that name', async () => {
    await ok(bare.post('/v0/admin/template', { id: 'venture', sample: true }, admin));
    const ask = () => ok(bare.post('/v0/questions/draft', { text: 'Which firms invest at seed?' }));
    expect(await ask()).toMatchObject({ state: 'unsupported', reason: 'not_installed' });
    const other = read('venture/investors.json');
    other.questions[0].question.paths[0][0].predicates = ['led'];
    await install(bare, other);
    expect(await ask()).toMatchObject({ state: 'unsupported', reason: 'not_installed' });
  });

  it('needs a sentence of a reasonable length', async () => {
    for (const text of ['', ' ', 'a'.repeat(301), 5]) expect((await t.post('/v0/questions/draft', { text })).status).toBe(400);
    // The longest one that could take many turns to read.
    const began = Date.now();
    await draft('How are ' + 'a and '.repeat(47) + 'b linked');
    expect(Date.now() - began).toBeLessThan(5000);
  });
});

describe('years in words', () => {
  const v = (value: number) => ({ value });
  it.each([
    ['in 2021', 2021, 2021],
    ['2021–2024', 2021, 2024],
    ['between 2021 and 2024', 2021, 2024],
    ['since 2021', 2021, 2026],
    ['after 2021', 2022, 2026],
  ])('%s', (text, since, until) => {
    expect(readYears(text, 2026)).toMatchObject({ since: v(since), until: v(until) });
  });
  it.each(['recently', 'in March 2021', 'since 2021-03', "in '21", '2024 to 2021', 'since 2030', 'in the last few years', 'in the 2020s'])('%s asks for both years', (text) => {
    expect(readYears(text, 2026)).toMatchObject({ since: { ask: expect.any(String) }, until: { ask: expect.any(String) } });
  });
  it('leaves other words alone', () => {
    expect(readYears('in Berlin', 2026)).toBeNull();
    expect(readPhrases('What is the weather in Lisbon?', 2026)).toEqual([]);
  });
});
