import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { blockSchema } from '../src/pages.js';
import { asBlock, bindQuestion } from '../src/templates/bind.js';
import { checkTemplate } from '../src/templates/check.js';
import type { Question } from '../src/templates/format.js';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, setupApp } from './helpers.js';

/** The literary catalog (contracts/templates/literature): its questions on three graphs, and what they must not say. */
const templates = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'contracts', 'templates');
const read = (file: string) => JSON.parse(readFileSync(join(templates, file), 'utf8'));
const catalog = read('literature/catalog.json');
const { examples } = read('literature/examples.json') as {
  examples: { ask: string; question: string; values: Record<string, string>; request: Record<string, unknown>; names: string[] }[];
};

const graphs = {
  'Authors and books alone': setupApp({ urls: createTestDb(`${DB_NAME}_literature_books`) }),
  'beside the venture templates': setupApp({ urls: createTestDb(`${DB_NAME}_literature_both`) }),
  /** Knows only the words of catalog.json, and holds the invented works. */
  blank: setupApp({ urls: createTestDb(`${DB_NAME}_literature_blank`) }),
};
type Graph = (typeof graphs)['blank'];
const { 'Authors and books alone': books, 'beside the venture templates': both, blank } = graphs;
const samples = [
  ['Authors and books alone', books],
  ['beside the venture templates', both],
] as const;
const admin = { authorization: `Bearer ${ADMIN}` };
const sample = (kind: string, id: string) => `rbx:${kind}:sample-${id}`;
const raven = sample('poem', 'the-raven');
const isolation = sample('concept', 'isolation');
const [ferry, clock, waiting, kites, ines] = ['rbx:poem:last-ferry', 'rbx:book:station-clock', 'rbx:concept:waiting', 'rbx:book:a-field-guide-to-kites', 'rbx:author:ines-varga'];
const reader = { 'x-rebox-viewer': 'lit-reader' };

async function check(t: Graph, raw: unknown = catalog) {
  const r = checkTemplate(raw, await t.deps.vocab.get());
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r;
}
async function bind(t: Graph, id: string, values: Record<string, unknown>) {
  const { template, vocab } = await check(t);
  const question = template.questions.find((q) => q.id === id)!;
  const r = bindQuestion(question, values, vocab);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return { question, request: r.request };
}
async function ask(t: Graph, id: string, values: Record<string, unknown>, headers?: Record<string, string>) {
  const r = await t.post('/v0/graph', (await bind(t, id, values)).request, headers);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.truncated).toBe(false);
  return r.body;
}
const names = (r: any): string[] => r.results.map((i: any) => i.entity.name).sort();
/** A link as it is stored, whichever way it was followed. */
const said = (f: any) => `${f.subject.name} ${f.predicate} ${f.object.name}`;
const evidence = async (t: Graph, f: any, headers?: Record<string, string>) => {
  const r = await t.post('/v0/evidence', { subject: f.subject.id, predicate: f.predicate, object: f.object.id, value: f.value }, headers);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.sources as any[];
};

beforeAll(async () => {
  const start = async (t: Graph, ids: string[]) => {
    // The test database is seeded with the words of People and companies. Those for lists and views are part of every graph.
    await t.owner`delete from predicate where not subject_kinds <@ '{list,graph,view}'`;
    t.reset();
    for (const id of ids) expect((await t.post('/v0/admin/template', { id, sample: true }, admin)).status).toBe(200);
    expect((await t.patch('/v0/settings', { access: 'public' }, admin)).status).toBe(200);
  };
  await start(books, ['books']);
  await start(both, ['venture', 'books']);
  await start(blank, ['blank']);
  const { token } = (await blank.post('/v0/admin/users', { id: 'lit-owner', role: 'owner' }, admin)).body;
  const added = await blank.post('/v0/vocabulary', catalog.vocabulary, { authorization: `Bearer ${token}` });
  expect(added.status, JSON.stringify(added.body)).toBe(200);
  for (const { layer, claims } of ['contested', 'unrelated'].flatMap((f) => read(`literature/${f}.json`).writes)) {
    const r = await blank.write(layer, claims);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
});

describe.each(samples)('the literary catalog on %s', (_, t) => {
  it('needs no word that the graph does not have', async () => {
    const { vocabulary: _words, ...questions } = catalog;
    expect((await check(t, questions)).template.questions).toHaveLength(4);
  });

  it.each(examples.map((e) => [e.ask, e] as const))('%s', async (_ask, e) => {
    expect((await bind(t, e.question, e.values)).request).toEqual(e.request);
    expect(names(await ask(t, e.question, e.values))).toEqual(e.names);
  });

  it('leads from a theme to the author of each work, in the words for books and for poems', async () => {
    const r = await ask(t, 'works_by_theme', { theme: isolation });
    const by = Object.fromEntries(r.results.map((m: any) => [m.entity.name, m.context.map(said)]));
    expect(by['The Raven']).toEqual(['Edgar Allan Poe composed The Raven']);
    expect(by.Frankenstein).toEqual(['Mary Shelley wrote Frankenstein']);
    for (const m of r.results) expect(m.facts.map(said)).toEqual([`${m.entity.name} explores Isolation`]);
  });

  it('keeps both links of a path pointing at the theme, in the evidence too', async () => {
    const r = await ask(t, 'theme_between_works', { from: raven, to: sample('book', 'frankenstein') });
    const way = ['The Raven explores Isolation', 'Frankenstein explores Isolation'];
    expect(r.results[0].facts.map(said)).toEqual(way);
    const sources = await Promise.all(r.results[0].facts.map((f: any) => evidence(t, f)));
    expect(sources.map((s) => said(s[0].fact))).toEqual(way);
  });

  it('explains each related work by the themes it shares', async () => {
    const r = await ask(t, 'related_works', { work: raven });
    for (const m of r.results) {
      const themes = [m.entity.name, 'The Raven'].map((work) => m.facts.filter((f: any) => f.subject.name === work && f.predicate === 'explores').map((f: any) => f.object.name));
      expect(themes[0].length).toBe(m.shared);
      expect(themes[0]).toEqual(themes[1]);
    }
  });
});

describe('beside the venture templates', () => {
  it('a poem has no words of employment, and none of the questions about companies', async () => {
    const { predicates } = await both.deps.vocab.get();
    expect(predicates.has('worked_at')).toBe(true);
    const page = (await both.get(`/v0/entities/${raven}`)).body;
    expect([...new Set([...page.facts, ...page.incoming].map((f: any) => f.predicate))].sort()).toEqual(['composed', 'explores', 'language', 'name']);
    const onPage = async (raw: unknown, kind: string) =>
      (await check(both, raw)).template.questions
        .filter((q: Question) => q.profile && q.inputs.some((i) => i.id === q.profile!.input && i.type === 'entry' && i.kinds.includes(kind)))
        .map((q) => q.id);
    for (const [kind, ids] of [['poem', ['related_works']], ['book', ['related_works']], ['company', []]] as const) expect(await onPage(catalog, kind)).toEqual(ids);
    for (const other of ['core/founders.json', 'core/ventures.json']) for (const kind of ['poem', 'book', 'author', 'concept']) expect(await onPage(read(other), kind)).toEqual([]);
  });

  it('a mixed reading list is kept, and only its owner sees it', async () => {
    const { token } = (await both.post('/v0/admin/users', { id: 'lit-lena', name: 'Lena' }, admin)).body;
    const lena = { authorization: `Bearer ${token}` };
    const { you } = (await both.get('/v0/server', lena)).body;
    const list = `local:list:${you.local_ids}reading`;
    const found = await ask(both, 'works_by_theme', { theme: isolation }, lena);
    const keep = [...found.results.map((m: any) => m.entity.id), isolation, sample('author', 'edgar-allan-poe')].sort();
    const saved = await both.post(
      '/v0/me/claims',
      {
        layer: 'user/lit-lena/lists',
        claims: [
          { subject: { mint: { id: list, kind: 'list' } }, predicate: 'name', value: 'To read', source_ref: list },
          ...keep.map((id) => ({ subject: { id: list }, predicate: 'includes', object: { id }, value: null, source_ref: list })),
        ],
      },
      lena,
    );
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const mine = (await both.get(`/v0/entities/${list}`, lena)).body;
    expect(mine.facts.filter((f: any) => f.predicate === 'includes').map((f: any) => f.object.id).sort()).toEqual(keep);
    expect((await both.get(`/v0/entities/${list}`)).status).toBe(404);
    // A list is not a theme that its works have in common.
    expect((await ask(both, 'related_works', { work: raven }, lena)).results).toEqual((await ask(both, 'related_works', { work: raven })).results);
  });

  it('every filled-in question can be kept as a block of a view', async () => {
    for (const e of examples) {
      const { question, request } = await bind(both, e.question, e.values);
      expect(blockSchema.parse(asBlock(question, request))).toMatchObject({ show: 'connections', note: question.note, question: e.request });
    }
  });
});

describe('a theme is somebody’s reading', () => {
  it('two sources that differ are both there, each with its own quote', async () => {
    const r = await ask(blank, 'works_by_theme', { theme: waiting });
    const poem = r.results.find((m: any) => m.entity.id === ferry);
    expect(poem.facts).toHaveLength(1);
    const sources = await evidence(blank, poem.facts[0]);
    expect(sources.map((s) => s.verdict)).toEqual(['selected', 'differs']);
    expect(Object.fromEntries(sources.map((s) => [s.fact.value.reading, s.fact.evidence.map((e: any) => [e.author, e.url])]))).toEqual({
      'Waiting as devotion': [['A. Moreau', 'https://harbor-review.example/last-ferry']],
      'Waiting as paralysis': [['J. Okafor', 'https://tide-quarterly.example/on-last-ferry']],
    });
  });

  it('a work without a known author is still found', async () => {
    const r = await ask(blank, 'works_by_theme', { theme: waiting });
    expect(names(r)).toEqual(['Last Ferry', 'The Station Clock']);
    expect(r.results.find((m: any) => m.entity.id === clock).context).toEqual([]);
  });

  it('a book by the same author that shares no theme stays out', async () => {
    expect(names(await ask(blank, 'works_by_author', { author: ines }))).toEqual(['A Field Guide to Kites', 'Last Ferry']);
    expect(names(await ask(blank, 'related_works', { work: ferry }))).toEqual(['The Station Clock']);
    expect(names(await ask(blank, 'related_works', { work: kites }))).toEqual([]);
    expect(names(await ask(blank, 'theme_between_works', { from: ferry, to: kites }))).toEqual([]);
  });

  it('a private reading changes nothing that others see, and no count', async () => {
    const see = async (headers?: Record<string, string>) => {
      const { as_of: _, ...theme } = await ask(blank, 'works_by_theme', { theme: waiting }, headers);
      const { as_of: _too, ...related } = await ask(blank, 'related_works', { work: kites }, headers);
      const fact = theme.results.find((m: any) => m.entity.id === ferry).facts[0];
      return { theme, related, sources: await evidence(blank, fact, headers), page: (await blank.get(`/v0/entities/${ferry}`, headers)).body };
    };
    const before = await see();
    await blank.owner`insert into layer (id, scope, owner, source) values ('user/lit-reader/log', 'user', 'lit-reader', 'log')`;
    await blank.owner`insert into claim (subject, predicate, object_id, value, layer_id, source_ref) values
      (${ferry!}, 'explores', ${waiting!}, ${blank.owner.json({ reading: 'My own reading' })}, 'user/lit-reader/log', 'note'),
      (${kites!}, 'explores', ${waiting!}, null, 'user/lit-reader/log', 'note')`;
    expect(await see()).toEqual(before);
    const mine = await see(reader);
    expect(mine.sources.map((s: any) => s.fact.value.reading)).toContain('My own reading');
    expect(mine.sources).toHaveLength(3);
    expect(names(mine.theme)).toContain('A Field Guide to Kites');
  });
});
