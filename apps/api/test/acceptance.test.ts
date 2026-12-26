import { randomInt } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, setupApp } from './helpers.js';

/**
 * docs/ACCEPTANCE.md: an owner adds a relationship, a question and a section on a page with data only.
 * The words are made up at every run, so no code can know them. Everything goes through the routes
 * an owner, an editor, a member and a visitor have; nothing is written to the database directly.
 */
const word = () => Array.from({ length: 9 }, () => String.fromCharCode(97 + randomInt(26))).join('');

/** A file for two kinds nobody has seen, a link between them and a field. */
function file() {
  const [thing, trait, link, field] = ['k', 'q', 'l', 'f'].map((c) => c + word()) as [string, string, string, string];
  const label = (id: string) => `L’${id} « ${word()} » & <b>`;
  return {
    words: { thing, trait, link: `${link}_2`, field: `${field}_x` },
    template: {
      version: 1,
      id: `t${word()}`,
      name: `Name ${word()}`,
      description: 'Made up for this run.',
      vocabulary: {
        kinds: [
          { id: thing, one: label(thing), many: `${label(thing)}s` },
          { id: trait, one: label(trait), many: `${label(trait)}s` },
        ],
        predicates: [
          { id: `${link}_2`, subject_kinds: [thing], object_kind: trait, cardinality: 'many', meta: { label: label(link), inverse: label('of'), filterable: true } },
          { id: `${field}_x`, subject_kinds: [thing], cardinality: 'one', meta: { label: label(field), value_type: 'text', options: ['High & dry', 'Low'], filterable: true } },
        ],
      },
      questions: [
        {
          id: 'both',
          show: 'connections',
          title: `What do two ${thing} share?`,
          question: { op: 'shared', from: { input: 'left' }, to: { input: 'right' }, predicates: [`${link}_2`] },
          inputs: [
            { id: 'left', type: 'entry', label: 'One', kinds: [thing] },
            { id: 'right', type: 'entry', label: 'Other', kinds: [thing] },
          ],
          profile: { input: 'left', title: 'In common' },
        },
        {
          id: 'since',
          show: 'connections',
          title: `Which ${thing} have it, since a year?`,
          question: {
            op: 'discover',
            find: thing,
            where: [
              { edge: { predicate: `${link}_2`, to: { input: 'what' }, start_year: { from: { input: 'from' }, to: 2100 } } },
              { attr: { predicate: `${field}_x`, eq: { input: 'level' } } },
            ],
          },
          inputs: [
            { id: 'what', type: 'entry', label: 'What', kinds: [trait] },
            { id: 'from', type: 'year', label: 'From', min: 1900, max: 2100, default: 2015 },
            { id: 'level', type: 'choice', label: 'Level', options: [{ value: 'High & dry' }, { value: 'Low' }], default: 'High & dry' },
          ],
          profile: { input: 'what', title: 'Has it' },
        },
      ],
    },
  };
}

const admin = { authorization: `Bearer ${ADMIN}` };
type Auth = Record<string, string>;
type Graph = ReturnType<typeof setupApp>;
type File = ReturnType<typeof file>;

async function blank(name: string) {
  const urls = createTestDb(`${DB_NAME}_${name}`);
  const t = setupApp({ urls, env: 'prod' });
  // A test database is seeded with every starter template; a new server has none.
  for (const table of ['kind', 'template']) await t.owner.unsafe(`delete from ${table}`);
  await t.owner`delete from predicate where not subject_kinds <@ '{list,graph,view}'`;
  t.reset();
  expect((await t.post('/v0/admin/template', { id: 'blank' }, admin)).status).toBe(200);
  const people = {} as Record<'member' | 'editor' | 'steward', Auth>;
  for (const role of ['member', 'editor', 'steward'] as const) {
    const r = await t.post('/v0/admin/users', { id: role, name: role, role }, admin);
    people[role] = { authorization: `Bearer ${r.body.token}` };
  }
  return { t, urls, people };
}

async function install(t: Graph, template: unknown, who: Auth) {
  const p = await t.post('/v0/admin/question-templates/preview', { template }, who);
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  const r = await t.post('/v0/admin/question-templates', { template, basis: p.body.basis }, who);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.state as string;
}

/** Two things with one trait in common, one of them linked in 2010, and one apart. */
async function fill(t: Graph, { words: w }: File, who: Auth) {
  const names: Record<string, string> = { early: 'Early', late: 'Late', apart: 'Apart', common: 'Common', other: 'Other' };
  const kind = (k: string) => (k === 'common' || k === 'other' ? w.trait : w.thing);
  const link = (a: string, b: string, valid_from: string) => ({ op: 'set', subject: { new: a }, predicate: w.link, object: { new: b }, valid_from });
  const r = await t.post('/v0/edits', {
    new: Object.fromEntries(Object.keys(names).map((k) => [k, { kind: kind(k) }])),
    changes: [
      ...Object.entries(names).map(([k, value]) => ({ op: 'set', subject: { new: k }, predicate: 'name', value })),
      ...['early', 'late', 'apart'].map((k) => ({ op: 'set', subject: { new: k }, predicate: w.field, value: 'High & dry' })),
      link('early', 'common', '2010-05-01'),
      link('late', 'common', '2020-05-01'),
      link('apart', 'other', '2020-05-01'),
    ],
    source: 'https://example.org/notes',
  }, who);
  expect(r.body.published, JSON.stringify(r.body)).toBe(true);
  return r.body.entities as Record<string, string>;
}

const names = (r: any) => r.results.map((x: any) => x.entity.name).sort();
async function ask(t: Graph, template: string, question: string, values: Record<string, unknown>, who?: Auth) {
  const { templates } = (await t.get('/v0/questions', who)).body;
  const { revision } = templates.find((x: any) => x.id === template).questions.find((q: any) => q.id === question);
  const filled = await t.post('/v0/questions/fill', { template, question, revision, values }, who);
  expect(filled.status, JSON.stringify(filled.body)).toBe(200);
  const answer = await t.post('/v0/graph', filled.body.request, who);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return { ...filled.body, answer: answer.body, revision };
}

const open: Client[] = [];
afterAll(() => Promise.all(open.map((c) => c.close())));
async function assistant(t: Graph, who?: Auth) {
  const key = who && (await t.post('/v0/me/assistants', { name: 'Claude', sees: 'me' }, who)).body.key;
  const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode: 'legacy' } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL('https://graph.test/mcp'), {
      fetch: async (url, init) => t.app.request(url instanceof URL ? url.href : url, init),
      ...(key ? { requestInit: { headers: { authorization: `Bearer ${key}` } } } : {}),
    }),
  );
  open.push(client);
  return async (question: unknown) => {
    const r = await client.callTool({ name: 'explore_graph', arguments: { question } });
    return JSON.parse((r.content as { text: string }[])[0]!.text);
  };
}

let one: Awaited<ReturnType<typeof blank>>;
let two: Awaited<ReturnType<typeof blank>>;
const first = file();
const second = file();
let ids: Record<string, string>;
const { template } = first;

beforeAll(async () => {
  one = await blank('accept_one');
  two = await blank('accept_two');
  expect(await install(one.t, template, one.people.steward)).toBe('new');
  ids = await fill(one.t, first, one.people.editor);
});

describe('words nobody has seen before', () => {
  it('are asked about, with the facts behind each answer', async () => {
    const { answer } = await ask(one.t, template.id, 'both', { left: ids.early, right: ids.late });
    expect(names(answer)).toEqual(['Common']);
    expect(answer.results[0].facts.map((f: any) => [f.subject.name, f.predicate, f.object.name]).sort()).toEqual([
      ['Early', first.words.link, 'Common'],
      ['Late', first.words.link, 'Common'],
    ]);
    expect(names((await ask(one.t, template.id, 'both', { left: ids.early, right: ids.apart })).answer)).toEqual([]);
  });

  it('take the inputs that are given, and the defaults of the rest', async () => {
    const since = async (values: Record<string, unknown>) => names((await ask(one.t, template.id, 'since', { what: ids.common, ...values })).answer);
    expect(await since({})).toEqual(['Late']);
    expect(await since({ from: 2000 })).toEqual(['Early', 'Late']);
    expect(await since({ from: 2000, level: 'Low' })).toEqual([]);
  });

  it('say which page asks them', async () => {
    const { templates } = (await one.t.get('/v0/questions')).body;
    const of = (id: string) => templates[0].questions.find((q: any) => q.id === id);
    expect([of('both').profile.input, of('since').profile.input]).toEqual(['left', 'what']);
    expect(of('since').inputs[0].kinds).toEqual([first.words.trait]);
  });
});

describe('a second graph', () => {
  it('takes the exported file next to words of its own, and answers about its own entries', async () => {
    const exported = (await one.t.get(`/v0/question-templates/${template.id}`)).body;
    for (const id of Object.values(ids)) expect(JSON.stringify(exported)).not.toContain(id);
    expect(await install(two.t, second.template, two.people.steward)).toBe('new');
    expect(await install(two.t, exported, two.people.steward)).toBe('new');
    expect(await install(two.t, exported, two.people.steward)).toBe('installed');
    expect((await two.t.get(`/v0/question-templates/${template.id}`)).body).toEqual(exported);
    for (const f of [first, second]) {
      const there = await fill(two.t, f, two.people.editor);
      expect(names((await ask(two.t, f.template.id, 'both', { left: there.early, right: there.late })).answer)).toEqual(['Common']);
    }
  });
});

describe('who sees what', () => {
  it('is the same over HTTP, in a block and for an assistant', async () => {
    const { steward, member } = one.people;
    // The steward alone knows that Apart has the common trait too.
    const kept = await one.t.post('/v0/me/claims', {
      layer: 'user/steward/graphs',
      claims: [{ subject: { id: ids.apart }, predicate: first.words.link, object: { id: ids.common }, valid_from: '2021-01-01', source_ref: 'mine' }],
    }, steward);
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    for (const [who, want] of [[steward, ['Apart', 'Late']], [member, ['Late']], [undefined, ['Late']]] as const) {
      const { request, block, answer } = await ask(one.t, template.id, 'since', { what: ids.common }, who);
      const drawn = await one.t.post('/v0/views/run', { block }, who);
      const told = await (await assistant(one.t, who))(request);
      expect(names(answer)).toEqual(want);
      expect(names(drawn.body)).toEqual(want);
      expect(names(told)).toEqual(want);
      if (who !== steward) expect(JSON.stringify([answer, drawn.body, told])).not.toContain('Apart');
    }
  });

  it('is nothing for a stranger on a graph for members', async () => {
    const closed = setupApp({ urls: one.urls, env: 'prod', config: { access: 'private' } });
    const [q] = (await one.t.get('/v0/questions')).body.templates[0].questions;
    for (const r of [
      await closed.get('/v0/questions'),
      await closed.get(`/v0/question-templates/${template.id}`),
      await closed.post('/v0/questions/fill', { template: template.id, question: 'both', revision: q.revision, values: { left: ids.early, right: ids.late } }),
      await closed.post('/v0/graph', { op: 'similar', from: ids.early }),
    ]) {
      expect(r.status).toBe(401);
      expect(JSON.stringify(r.body)).not.toMatch(new RegExp([template.name, ...Object.values(first.words)].join('|')));
    }
    expect((await closed.get('/v0/questions', one.people.member)).status).toBe(200);
  });

  it('gives installing to stewards alone', async () => {
    for (const who of [one.people.member, one.people.editor, undefined]) {
      expect([401, 403]).toContain((await one.t.post('/v0/admin/question-templates/preview', { template: second.template }, who)).status);
    }
  });
});

describe('later', () => {
  it('a saved answer stays, and an old address says that the question changed', async () => {
    const { steward } = one.people;
    const { block, revision, answer } = await ask(one.t, template.id, 'since', { what: ids.common, from: 2000 }, steward);
    const saved = await one.t.post('/v0/views', { space: 'me', name: 'Kept', blocks: [block] }, steward);
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const newer = structuredClone(template);
    newer.questions[1]!.question.where = newer.questions[1]!.question.where!.slice(0, 1);
    newer.questions[1]!.inputs = newer.questions[1]!.inputs.slice(0, 2);
    expect(await install(one.t, newer, steward)).toBe('changed');
    const old = await one.t.post('/v0/questions/fill', { template: template.id, question: 'since', revision, values: { what: ids.common } }, steward);
    expect([old.status, old.body.error]).toEqual([409, 'other_revision']);
    const view = (await one.t.get(`/v0/views/${saved.body.id}`, steward)).body;
    expect(names((await one.t.post('/v0/views/run', { block: view.blocks[0] }, steward)).body)).toEqual(names(answer));
    expect((await one.t.get(`/v0/views/${saved.body.id}`, one.people.member)).status).toBe(404);
  });

  it('an answer that is cut short says so, everywhere', async () => {
    const { link, thing } = first.words;
    // A trait that more things have than one request may follow (docs/GRAPH.md, "Limits").
    await one.t.write('public/accept', Array.from({ length: 1000 }, (_, i) => ({ subject: { mint: { id: `rbx:${thing}:many-${i}`, kind: thing } }, predicate: link, object: { id: ids.common }, source_ref: `a${i}` })));
    await one.t.write('public/accept', Array.from({ length: 1000 }, (_, i) => ({ subject: { mint: { id: `rbx:${thing}:more-${i}`, kind: thing } }, predicate: link, object: { id: ids.common }, source_ref: `b${i}` })));
    const question = { op: 'similar', from: ids.early, predicates: [link] };
    const block = { show: 'connections', question };
    const answers = [
      (await one.t.post('/v0/graph', question)).body,
      (await one.t.post('/v0/views/run', { block })).body,
      await (await assistant(one.t))(question),
    ];
    expect(answers.map((a) => a.truncated)).toEqual([true, true, true]);
  });
});
