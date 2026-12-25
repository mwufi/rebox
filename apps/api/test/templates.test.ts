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
    expect(r.body.map((x: any) => x.id)).toEqual(['people', 'venture', 'community', 'research', 'books', 'blank']);
    expect(r.body[4]).toMatchObject({ name: 'Authors and books', access: 'public', writes: 'reviewed', kinds: ['author', 'book', 'series', 'genre'] });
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

  it('keeps who can read when the owner chose it before the template', async () => {
    await t.patch('/v0/settings', { access: 'public' }, admin);
    await apply('people');
    expect(await card()).toMatchObject({ access: 'public', writes: 'closed' });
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
