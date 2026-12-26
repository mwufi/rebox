import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { blockSchema } from '../src/pages.js';
import { asBlock, bindQuestion } from '../src/templates/bind.js';
import { checkTemplate } from '../src/templates/check.js';
import { parseTemplate, type Template } from '../src/templates/format.js';
import type { Vocab } from '../src/vocab.js';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, nameClaim, ref, setupApp } from './helpers.js';

/** docs/TEMPLATES.md. The files in contracts/templates/core are also what the installer and the explorer are built against. */
const core = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'contracts', 'templates', 'core');
const read = (file: string) => JSON.parse(readFileSync(join(core, file), 'utf8'));
const { cases } = read('filled.json') as { cases: { name: string; template: string; question: string; values: Record<string, unknown>; request: Record<string, unknown> }[] };
const invalid = read('invalid.json') as {
  templates: { name: string; template: string; set: { at: string; value: unknown }; issues: string[] }[];
  values: { name: string; template: string; question: string; values: Record<string, unknown>; issues: string[] }[];
};
const files = readdirSync(core).filter((f) => !['filled.json', 'invalid.json'].includes(f));

const blank = setupApp({ urls: createTestDb(`${DB_NAME}_format_blank`) });
const full = setupApp({ urls: createTestDb(`${DB_NAME}_format_full`) });
const admin = { authorization: `Bearer ${ADMIN}` };
/** The two files with a vocabulary of their own are for a Blank graph, the others for one with the templates they name. */
const graphOf = (file: string) => (read(file).vocabulary ? blank : full);
const vocabs = new Map<unknown, Vocab>();
const vocabOf = (file: string) => vocabs.get(graphOf(file))!;

function accepted(raw: unknown, vocab: Vocab): { template: Template; vocab: Vocab } {
  const r = checkTemplate(raw, vocab);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r;
}
function bind(file: string, question: string, values: Record<string, unknown>, raw = read(file)) {
  const { template, vocab } = accepted(raw, vocabOf(file));
  return bindQuestion(template.questions.find((q) => q.id === question)!, values, vocab);
}
function changed(raw: any, at: string, value: unknown) {
  const keys = at.split('.');
  const last = keys.pop()!;
  const parent = keys.reduce((v, k) => v[k], raw);
  parent[last] = value;
  return raw;
}

beforeAll(async () => {
  expect((await blank.post('/v0/admin/template', { id: 'blank' }, admin)).status).toBe(200);
  for (const id of ['venture', 'books']) expect((await full.post('/v0/admin/template', { id, sample: true }, admin)).status).toBe(200);
  // What a test database is seeded with is not part of a Blank graph.
  await blank.owner`delete from predicate where id not in ('name', 'description', 'website', 'related_to')`;
  await blank.owner`update predicate set subject_kinds = '{topic}'`;
  blank.reset();
  for (const g of [blank, full]) vocabs.set(g, await g.deps.vocab.get());
});

describe('a template file', () => {
  it.each(files)('%s is accepted, and says the same after a round trip', (file) => {
    const { template } = accepted(read(file), vocabOf(file));
    expect(template).toEqual(read(file));
    expect(accepted(JSON.parse(JSON.stringify(template)), vocabOf(file)).template).toEqual(template);
  });

  it.each(invalid.templates.map((c) => [c.name, c] as const))('is refused with %s', (_, c) => {
    const r = checkTemplate(changed(read(c.template), c.set.at, c.set.value), vocabOf(c.template));
    expect(r.ok ? [] : r.issues.map((i) => i.path)).toEqual(c.issues);
  });

  it('needs its words, from itself or from the graph', () => {
    const { vocabulary: _, ...bare } = read('ventures.json');
    expect(parseTemplate(bare).ok).toBe(true);
    const r = checkTemplate(bare, vocabOf('ventures.json'));
    expect(r.ok ? [] : r.issues.map((i) => i.path)).toEqual(['questions.0.inputs.0.kinds.0', 'questions.0.inputs.1.kinds.0']);
    // Another file can use the words once a graph has them.
    expect(checkTemplate(bare, accepted(read('ventures.json'), vocabOf('ventures.json')).vocab).ok).toBe(true);
  });

  it('is refused, not followed, when it is no template at all', () => {
    let deep: unknown = 1;
    for (let i = 0; i < 5000; i++) deep = [deep];
    for (const raw of [null, undefined, 1, 'x', [], {}, deep, { ...read('ventures.json'), name: 'x'.repeat(70_000) }]) expect(parseTemplate(raw).ok).toBe(false);
  });

  it('leaves the vocabulary it was checked against as it was', () => {
    const before = JSON.stringify([...vocabOf('ventures.json').predicates]);
    accepted(read('ventures.json'), vocabOf('ventures.json'));
    expect(JSON.stringify([...vocabOf('ventures.json').predicates])).toBe(before);
  });
});

describe('a filled-in question', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_, c) => {
    expect(bind(c.template, c.question, c.values)).toEqual({ ok: true, request: c.request });
  });

  it.each(invalid.values.map((c) => [c.name, c] as const))('is refused with %s', (_, c) => {
    const r = bind(c.template, c.question, c.values);
    expect(r.ok ? [] : r.issues.map((i) => i.path)).toEqual(c.issues);
  });

  it('does not depend on what things are called', () => {
    const { question, values, request } = cases[0]!;
    const raw = read('ventures.json');
    raw.name = 'Autre';
    raw.vocabulary.kinds[0].one = 'Jeune pousse';
    raw.vocabulary.predicates[0].meta.label = 'Financée par';
    raw.questions[0].title = 'Quels investisseurs en commun ?';
    raw.questions[0].inputs[0].label = 'Entreprise';
    expect(bind('ventures.json', question, values, raw)).toEqual({ ok: true, request });
  });

  it('takes a text as text', () => {
    const role = '{"input":"since"} %_ \' or 1=1';
    const r = bind('founders.json', 'former_colleagues', { ...cases[2]!.values, role });
    expect(r.ok && (r.request as any).where[0].edge.property.contains).toBe(role);
  });

  it('is a block of a view', () => {
    for (const c of cases) {
      const { template } = accepted(read(c.template), vocabOf(c.template));
      const r = bind(c.template, c.question, c.values);
      const block = r.ok && asBlock(template.questions.find((q) => q.id === c.question)!, r.request);
      expect(blockSchema.parse(block)).toMatchObject({ show: 'connections', question: c.request });
    }
  });
});

describe('the answers', () => {
  const ask = async (file: string, question: string, values: Record<string, unknown>, headers?: Record<string, string>) => {
    const r = bind(file, question, values);
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    return graphOf(file).post('/v0/graph', r.request, headers);
  };
  const names = (r: { body: any }) => r.body.results.map((i: any) => i.entity.name).sort();

  it('come from two new vocabularies on a Blank graph, through the same code', async () => {
    for (const file of ['ventures.json', 'literature.json']) {
      const { kinds, predicates } = read(file).vocabulary;
      for (const kind of kinds) expect((await blank.post('/v0/admin/kinds', kind, admin)).status).toBe(201);
      expect((await blank.post('/v0/admin/predicates', { predicates }, admin)).status).toBe(200);
    }
    const link = (from: string, predicate: string, to: string) => ({ subject: ref(from), predicate, object: ref(to), source_ref: `${from}|${to}` });
    const written = await blank.write('public/format', [
      ...[['startup:bracken', 'Bracken'], ['startup:linden', 'Linden'], ['startup:cobalt', 'Cobalt'], ['backer:juniper-seed', 'Juniper Seed'], ['backer:red-oak', 'Red Oak'],
        ['poem:last-ferry', 'Last Ferry'], ['poem:station-clock', 'Station Clock'], ['motif:waiting', 'Waiting']].map(([id, name]) => nameClaim(`rbx:${id}`, name!)),
      link('rbx:startup:bracken', 'backed_by', 'rbx:backer:juniper-seed'),
      link('rbx:startup:linden', 'backed_by', 'rbx:backer:juniper-seed'),
      link('rbx:startup:cobalt', 'backed_by', 'rbx:backer:red-oak'),
      link('rbx:poem:last-ferry', 'has_motif', 'rbx:motif:waiting'),
      link('rbx:poem:station-clock', 'has_motif', 'rbx:motif:waiting'),
    ]);
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    expect(names(await ask('ventures.json', 'shared_backers', cases[0]!.values))).toEqual(['Juniper Seed']);
    expect(names(await ask('literature.json', 'shared_motifs', cases[1]!.values))).toEqual(['Waiting']);
    expect(names(await ask('ventures.json', 'shared_backers', { left: 'rbx:startup:bracken', right: 'rbx:startup:cobalt' }))).toEqual([]);
  });

  it('are what whoever asks may see', async () => {
    await blank.owner`insert into layer (id, scope, owner, source) values ('user/format-ada/log', 'user', 'format-ada', 'log')`;
    await blank.owner`insert into claim (subject, predicate, object_id, layer_id, source_ref) values
      ('rbx:startup:cobalt', 'backed_by', 'rbx:backer:juniper-seed', 'user/format-ada/log', 'private')`;
    const values = { left: 'rbx:startup:bracken', right: 'rbx:startup:cobalt' };
    expect(names(await ask('ventures.json', 'shared_backers', values))).toEqual([]);
    expect(names(await ask('ventures.json', 'shared_backers', values, { 'x-rebox-viewer': 'format-ada' }))).toEqual(['Juniper Seed']);
    // Filling in says nothing about whether an entry exists; asking does.
    expect((await ask('ventures.json', 'shared_backers', { ...values, right: 'local:startup:t-hidden' })).status).toBe(404);
  });

  it('are the documented ones on the samples', async () => {
    const by = (name: string) => cases.find((c) => c.name.startsWith(name))!;
    const run = (name: string) => ask(by(name).template, by(name).question, by(name).values);
    expect(names(await run('founders since 2022'))).toEqual(['Kofi Almeida', 'Tomás Reyes-Oduya']);
    expect(names(await run('founders since 2021'))).toEqual(['Idris Calloway', 'Kofi Almeida', 'Tomás Reyes-Oduya']);
    expect(names(await run('firms in seed rounds'))).toEqual(['Pebble Ventures', 'Saltmarsh Capital']);
    expect(names(await run('works about isolation'))).toHaveLength(5);
    expect(names(await run('works like a poem'))).toContain('Frankenstein');
  });
});
