import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { TEMPLATES } from '../src/templates/index.js';
import { sampleCount } from '../src/templates/sample.js';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, setupApp } from './helpers.js';

const admin = { authorization: `Bearer ${ADMIN}` };
const t = setupApp({ urls: createTestDb(`${DB_NAME}_templates`) });

/** Back to a graph nobody has picked a template for. */
beforeEach(async () => {
  await t.owner`delete from entity`;
  await t.owner`delete from predicate`;
  await t.owner`delete from template`;
  await t.owner`update graph_setting set access = null, writes = 'reviewed'`;
  t.reset();
});

const apply = (id: string, sample = false) => t.post('/v0/admin/template', { id, sample }, admin);
const card = async () => (await t.get('/v0/server', admin)).body;

describe('starter templates', () => {
  it('lists what a graph can start as', async () => {
    const r = await t.get('/v0/templates');
    expect(r.status).toBe(200);
    expect(r.body.map((x: any) => x.id)).toEqual(['people', 'venture', 'market', 'community', 'research', 'books', 'blank']);
    expect(r.body[5]).toMatchObject({ name: 'Authors and books', access: 'public', writes: 'reviewed', kinds: ['author', 'book', 'series', 'genre', 'poem', 'concept'] });
  });

  it.each(TEMPLATES)('$id: its vocabulary and every sample entry are accepted', async (template) => {
    expect(await card()).toMatchObject({ needs_template: true, kinds: [] });
    const r = await apply(template.id, true);
    expect(r.status).toBe(200);
    expect(r.body.sample_facts > 0).toBe(template.sample.length > 0);

    const now = await card();
    expect(now).not.toHaveProperty('needs_template');
    expect(now).toMatchObject({ access: template.access, writes: template.writes });
    expect(now.kinds).toEqual(expect.arrayContaining(template.kinds));

    // Every entry has a name: a link to a misspelled one would have made a nameless entry.
    const nameless = await t.owner`select id from entity e where not exists (select 1 from claim where subject = e.id and predicate = 'name')`;
    expect(nameless.map((e) => e.id)).toEqual([]);
    const [{ n }] = (await t.owner`select count(*)::int as n from entity`) as unknown as [{ n: number }];
    expect(n).toBe(sampleCount(template.sample));
    expect((await apply(template.id, true)).body.sample_facts).toBe(0);
  });

  it('starts a members-only graph of people and companies with a Deals pipeline', async () => {
    const pipelines = () => t.owner`select p.name, p.created_by, (select count(*)::int from crm_stage s where s.pipeline_id = p.id) as stages from crm_pipeline p`;
    await t.owner`delete from crm_pipeline`;
    await t.patch('/v0/settings', { access: 'public' }, admin);
    await apply('people');
    expect(await pipelines()).toEqual([]);

    await t.owner`delete from predicate`;
    await t.owner`update graph_setting set access = null`;
    t.reset();
    await apply('people');
    expect(await pipelines()).toEqual([{ name: 'Deals', created_by: 'admin', stages: 7 }]);

    // Taken out by the team, it does not come back with the next template.
    await t.owner`delete from crm_pipeline`;
    await apply('people');
    expect(await pipelines()).toEqual([]);
  });

  it('adds funds and rounds on top of people and companies', async () => {
    await apply('venture', true);
    expect((await t.owner`select id from template order by id`).map((r) => r.id)).toEqual(['people', 'venture']);
    const q = await t.post('/v0/query', { find: 'round', where: [{ attr: { predicate: 'amount', gte: 15e6 } }, { edge: { predicate: 'led', dir: 'in', to: 'rbx:fund:sample-saltmarsh-growth-iii' } }] }, admin);
    expect(q.body.results.map((r: any) => r.name).sort()).toEqual(['Larkspur Robotics Series A', 'Tidewater Labs Series A']);
  });

  it('adds products and valuations on top of both, and the stages that were missing, once', async () => {
    await apply('market', true);
    await apply('market');
    expect((await t.owner`select id from template order by id`).map((r) => r.id)).toEqual(['market', 'people', 'venture']);
    const [stage] = await t.owner`select meta->'options' as options from predicate where id = 'stage'`;
    expect(stage!.options).toEqual(['Pre-seed', 'Seed', 'Series A', 'Series B', 'Series C', 'Series D or later', 'Debt', 'Secondary', 'Growth', 'Tender offer', 'IPO', 'Other']);
    const q = await t.post('/v0/query', { find: 'product', where: [{ edge: { predicate: 'makes', dir: 'in', to: 'rbx:company:sample-copperleaf-ai' } }] }, admin);
    expect(q.body.results.map((r: any) => r.name).sort()).toEqual(['Copperleaf Index', 'Copperleaf Review']);
  });

  it('builds an investor shortlist from round leads, participants and managers with the original proof', async () => {
    await apply('venture', true);
    const investors = { dir: 'in', predicates: ['led', 'took_part_in'] };
    const managers = { dir: 'out', predicates: ['managed_by'] };
    const q = await t.post('/v0/graph', {
      op: 'discover', from: { find: 'round', where: [{ attr: { predicate: 'stage', eq: 'Seed' } }] },
      paths: [[investors], [investors, managers]], kinds: ['person', 'company'],
    }, admin);
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    expect(q.body.results.map((r: any) => r.entity.name).sort()).toEqual(['Pebble Ventures', 'Ruth Abernathy-Lowe', 'Saltmarsh Capital']);
    expect(q.body.results.find((r: any) => r.entity.name === 'Saltmarsh Capital').facts.map((f: any) => f.predicate))
      .toEqual(['stage', 'led', 'managed_by']);
    const company = await t.post('/v0/graph', {
      op: 'discover', from: 'rbx:company:sample-brightkiln',
      paths: [[{ dir: 'out', predicates: ['raised'] }, investors]],
    }, admin);
    expect(company.body.results.map((r: any) => r.entity.name).sort()).toEqual(['Pebble Fund II', 'Saltmarsh Growth III']);
    expect(company.body.truncated).toBe(false);
  });

  it('uses the same paths to find literature and its authors from a theme', async () => {
    await apply('books', true);
    const related = { dir: 'in', predicates: ['explores'] };
    const query = { op: 'discover', from: 'rbx:concept:sample-isolation', paths: [[related], [related, { dir: 'in', predicates: ['composed', 'wrote'] }]] };
    const q = await t.post('/v0/graph', query, admin);
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    expect(q.body.results.map((r: any) => r.entity.name)).toEqual(expect.arrayContaining(['Edgar Allan Poe', 'The Raven', 'Mary Shelley', 'Frankenstein']));
    const works = await t.post('/v0/graph', { ...query, paths:[[related]],include:[{dir:'in',predicates:['wrote','composed']}] },admin);
    expect(works.body.results.find((r: any) => r.entity.name === 'The Raven')).toMatchObject({
      facts:[{predicate:'explores'}], context:[{predicate:'composed',subject:{name:'Edgar Allan Poe'}}],
    });
    const partial = await t.post('/v0/graph', { ...query, limit: 1 }, admin);
    expect(partial.body.truncated).toBe(true);
    expect(partial.body.results).toHaveLength(1);
  });

  it('keeps who can read when the owner chose it before the template', async () => {
    await t.patch('/v0/settings', { access: 'public' }, admin);
    await apply('people');
    expect(await card()).toMatchObject({ access: 'public', writes: 'closed' });
  });

  it('runs the documented graph questions on the combined samples', async () => {
    await apply('venture', true);
    await apply('books', true);
    const guide = readFileSync(new URL('../../../docs/GRAPH.md', import.meta.url), 'utf8');
    const questions = [...guide.matchAll(/```json\n([^`]*)```/g)].map((m) => JSON.parse(m[1]!));
    expect(new Set(questions.map((q) => q.op)).size).toBe(6);
    for (const q of questions) {
      const answer = await t.post('/v0/graph', q, admin);
      expect(answer.status, JSON.stringify(q)).toBe(200);
      expect(answer.body.truncated).toBe(false);
      expect(answer.body.results.length).toBeGreaterThan(0);
    }
  });

  it('leaves the switches and the changed fields of a graph in use alone', async () => {
    await apply('books');
    await t.patch('/v0/settings', { access: 'public', writes: 'open' }, admin);
    await t.owner`update predicate set meta = '{"label":"Title","value_type":"text"}' where id = 'name'`;
    await apply('people');
    expect(await card()).toMatchObject({ access: 'public', writes: 'open' });
    const name = (await t.get('/v0/predicates')).body.find((p: any) => p.id === 'name');
    expect(name.meta.label).toBe('Title');
    expect(name.subject_kinds).toEqual(expect.arrayContaining(['author', 'book', 'person', 'company']));
  });

  it('removes the sample but not what somebody has written about it, private notes included', async () => {
    await apply('books', true);
    const mary = 'rbx:author:sample-mary-shelley';
    const note = await t.write('public/test', [{ subject: { id: mary }, predicate: 'website', value: 'https://shelley.example', source_ref: 'n' }]);
    expect(note.status).toBe(200);
    await t.owner`insert into layer (id, scope, owner, source) values ('user/ada/notes', 'user', 'ada', 'notes') on conflict do nothing`;
    await t.owner`
      insert into claim (layer_id, subject, predicate, value, source_ref)
      values ('user/ada/notes', 'rbx:book:sample-emma', 'description', '"Lend to Ruth"', 'n')`;
    await t.owner`insert into crm_record (layer_id, entity_id, kind, added_by) values ('firm/crm', 'rbx:book:sample-frankenstein', 'book', 'ada')`;

    const r = await t.del('/v0/admin/sample', admin);
    expect(r.body).toEqual({ removed: TEMPLATES.find((x) => x.id === 'books')!.sample.length - 3, kept: 3 });
    expect((await t.get(`/v0/entities/${mary}`)).body.name).toBe('Mary Shelley');
    expect(await t.owner`select value from claim where layer_id = 'user/ada/notes'`).toHaveLength(1);
    expect((await t.get('/v0/entities/rbx:book:sample-dracula')).status).toBe(404);
  });

  it('is the owner’s to use', async () => {
    expect((await t.post('/v0/admin/template', { id: 'books' })).status).toBe(401);
    expect((await t.del('/v0/admin/sample')).status).toBe(401);
    expect((await t.post('/v0/admin/template', { id: 'nope' }, admin)).status).toBe(400);
  });
});
