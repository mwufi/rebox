import { beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, nameClaim, ref, setupApp, uid } from './helpers.js';

const t = setupApp({ urls: createTestDb(`${DB_NAME}_operations`) });
const admin = { authorization: `Bearer ${ADMIN}` };
const sample = (kind: string, id: string) => `rbx:${kind}:sample-${id}`;
const odile = sample('person', 'odile-fernsby'),
  tomas = sample('person', 'tomas-reyes-oduya');
const halyard = sample('company', 'halyard-data'),
  quillwork = sample('company', 'quillwork');
const ruth = sample('person', 'ruth-abernathy-lowe'),
  kofi = sample('person', 'kofi-almeida');
const raven = sample('poem', 'the-raven'),
  frank = sample('book', 'frankenstein');
const alex = { 'x-rebox-viewer': 'graph-alex' };
const graph = async (body: object, headers?: Record<string, string>) => {
  const r = await t.post('/v0/graph', body, headers);
  expect(r.status, JSON.stringify([r.body, t.logs.slice(-2)])).toBe(200);
  return r.body;
};
const names = (r: any) => r.results.map((i: any) => i.entity.name);
const who = (r: any) => r.results.map((i: any) => i.entity.id);
beforeAll(async () => {
  for (const id of ['people', 'books']) {
    expect((await t.post('/v0/admin/template', { id, sample: true }, admin)).status).toBe(200);
  }
  await t.owner`insert into layer (id,scope,owner,source) values ('user/graph-alex/log','user','graph-alex','log')`;
  await t.owner`insert into claim (subject,predicate,object_id,layer_id,source_ref) values
    (${odile},'knows',${ruth},'user/graph-alex/log','secret-ref'),
    (${odile},'knows',${kofi},'user/graph-alex/log','secret-ref2'),
    (${tomas},'knows',${kofi},'user/graph-alex/log','secret-ref3')`;
});

describe('native graph operations', () => {
  it('finds shared neighbors only once even if several facts link them', async () => {
    const r = await graph({ op: 'shared', from: odile, to: tomas, predicates: ['founded', 'worked_at'] });
    expect(who(r)).toEqual([halyard, quillwork]);
    expect(r.results[0].facts.map((f: any) => f.subject.id)).toEqual([odile, tomas]);
    expect(r.truncated).toBe(false);
    expect((await graph({ op: 'shared', from: odile, to: tomas, limit: 1 })).truncated).toBe(true);
  });

  it('can restrict mutual connections to people without exposing private relationships', async () => {
    const q = { op: 'shared', from: odile, to: tomas, kinds: ['person'], limit: 1 };
    expect(who(await graph(q))).toEqual([]);
    const mine = await graph(q, alex);
    expect(who(mine)).toEqual([kofi]);
    expect(mine.truncated).toBe(false);
    expect(mine.results[0].facts.map((f: any) => f.predicate)).toEqual(['knows', 'knows']);
  });

  it('traverses the shortest visible path with original directions, avoiding cycles', async () => {
    const q = { op: 'path', from: odile, to: ruth, predicates: ['worked_at', 'knows'] };
    const r = await graph(q);
    expect(r.results[0].facts.map((f: any) => f.predicate)).toEqual(['worked_at', 'worked_at']);
    expect(r.results[0].facts[1].subject.id).toBe(ruth);
    expect((await graph({ ...q, depth: 1 })).results).toEqual([]);
    expect((await graph({ ...q, dir: 'out' })).results).toEqual([]);
    expect((await graph(q, alex)).results[0].facts[0].source_ref).toBe('secret-ref');
    expect((await graph({ ...q, to: odile })).results[0].facts).toEqual([]);
    expect((await graph({ ...q, to: frank })).results).toEqual([]);
  });

  it('finds overlaps between actual intervals, and reports unknown dates separately', async () => {
    const unknown = uid('person');
    await t.write('public/ops', [
      nameClaim(unknown, 'Unknown'),
      { subject: ref(unknown), predicate: 'worked_at', object: ref(halyard), source_ref: 'unknown' },
    ]);
    const q = { op: 'overlap', predicate: 'worked_at', via: halyard };
    const r = await graph({ ...q, from: odile });
    expect(who(r)).toContain(tomas);
    expect(who(r)).not.toContain(ruth);
    expect(who(r)).not.toContain(unknown);
    expect(r.unknown_dates).toBe(1);
    expect(r.results.find((i: any) => i.entity.id === tomas).overlap).toEqual({ from: '2017-03-01T00:00:00.000Z', to: '2021-08-31T00:00:00.000Z' });
    const at = await graph({ ...q, during: { from: '2018-01-01', to: '2018-12-31' } });
    expect(at.results.length).toBeGreaterThan(3);
    expect(at.results.every((i: any) => i.entity.id !== ruth && i.related.id !== ruth && i.overlap.from.startsWith('2018'))).toBe(true);
    expect(who(await graph({ op: 'overlap', from: odile, predicate: 'worked_at' }))).toContain(tomas);
  });

  it('ranks by shared facts, with bounded explanations', async () => {
    const r = await graph({ op: 'similar', from: odile, predicates: ['worked_at', 'founded'] });
    expect(r.results[0]).toMatchObject({ entity: { id: tomas }, score: 0.75, shared: 3 });
    expect(r.results[0].facts).toHaveLength(6);
    expect(who(r)).not.toContain(odile);
  });

  it('finds former engineers who became founders and lets the caller follow their evidence', async () => {
    const q = {
      op: 'discover',
      find: 'person',
      where: [
        { edge: { predicate: 'worked_at', to: halyard, past: true, property: { name: 'title', contains: 'engineer' } } },
        { edge: { predicate: 'founded', start_year: { from: 2022, to: 2024, fallback: 'founded_year' } } },
      ],
    };
    const first = await graph({ ...q, limit: 1 });
    expect(first.next).toBeTruthy();
    const second = await graph({ ...q, limit: 1, cursor: first.next });
    expect([...who(first), ...who(second)].sort()).toEqual([tomas, kofi].sort());
    expect(second.next).toBeNull();
    expect(second.results[0].facts).toHaveLength(3);
    const investors = await graph({ op: 'discover', find: 'company', where: [{ edge: { predicate: 'invested_in', to: quillwork } }] });
    expect(names(investors)).toEqual(['Pebble Ventures']);
  });

  it('monitors new departures, respecting the viewer, the date of the event and later edits', async () => {
    const q = {
      op: 'monitor',
      network: { from: odile, predicates: ['knows'] },
      predicate: 'worked_at',
      event: 'ended',
      during: { from: '2021-01-01', to: '2023-01-01' },
    };
    expect((await graph(q)).results).toEqual([]);
    const r = await graph(q, alex);
    expect(who(r)).toEqual([kofi]);
    expect(r.results[0].event_at).toBe('2022-01-31T00:00:00.000Z');
    expect((await graph({ ...q, since: r.as_of }, alex)).results).toEqual([]);
    const late = { subject: ref(kofi), predicate: 'worked_at', object: ref(halyard), valid_to: '2022-02-04', source_ref: 'corrected' };
    expect((await t.write('public/ops', [late])).status).toBe(200);
    const updated = await graph({ ...q, since: r.as_of }, alex);
    expect(who(updated)).toEqual([kofi]);
    await t.write('public/ops', [{ ...late, value: { title: 'Changed title' } }]);
    expect((await graph({ ...q, since: updated.as_of }, alex)).results).toEqual([]);
    // Another source that says the same is shown from now on, and is no new departure either.
    await t.write('public/ops', [{ ...late, source_ref: 'confirmed' }]);
    const confirmed = await graph(q, alex);
    expect(confirmed.results[0].facts[0].source_ref).toBe('confirmed');
    expect(confirmed.results[0].noticed_at).toBe(updated.results[0].noticed_at);
    expect((await graph({ ...q, since: updated.as_of }, alex)).results).toEqual([]);
  });

  it('applies the same operations to literature, with no people edges required', async () => {
    const q = { from: raven, predicates: ['explores'] };
    expect(names(await graph({ ...q, op: 'shared', to: frank }))).toEqual(['Isolation']);
    const related = await graph({ ...q, op: 'similar', kinds: ['book'] });
    expect(names(related)[0]).toBe('The Last Man');
    expect(names(related)).toContain('Frankenstein');
    const path = await graph({ ...q, op: 'path', to: frank });
    expect(path.results[0].facts[1].object.name).toBe('Isolation');
    const poems = await graph({ op: 'discover', find: 'poem', where: [{ edge: { predicate: 'explores', to: sample('concept', 'loss') } }] });
    expect(names(poems)).toEqual(['Annabel Lee', 'The Raven']);
  });

  it('uses merged ids and hides private or retracted steps even in discovery and counts', async () => {
    const alias = uid('person');
    await t.write('public/ops', [nameClaim(alias, 'Alias')]);
    await t.owner`update entity set merged_into=${odile} where id=${alias}`;
    const q = { op: 'shared', from: alias, to: tomas, predicates: ['worked_at'] };
    expect(who(await graph(q))).toContain(halyard);
    await t.owner`insert into claim(subject,predicate,object_id,retract,layer_id,source_ref)
      values (${alias},'worked_at',${halyard},true,'user/graph-alex/log','hide')`;
    expect(who(await graph(q, alex))).not.toContain(halyard);
    expect(who(await graph(q))).toContain(halyard);
  });

  it('meets at a large company and signals any incomplete neighborhood', async () => {
    const company = uid('company');
    const prefix = 'rbx:person:hub-';
    await t.write('public/ops', [nameClaim(company, 'Crowded')]);
    await t.owner`insert into entity(id,kind,home_layer)
      select ${prefix} || lpad(i::text,4,'0'),'person','public/ops' from generate_series(1,1250) i`;
    await t.owner`insert into claim(layer_id,subject,predicate,object_id,source_ref)
      select 'public/ops',${prefix} || lpad(i::text,4,'0'),'worked_at',${company},'job'
      from generate_series(1,1250) i`;
    const to = prefix + '1250';
    const q = { op: 'path', from: prefix + '1249', to, predicates: ['worked_at'] };
    const two = await graph(q);
    expect(two.results[0].facts.map((f: any) => f.object.id)).toEqual([company, company]);
    expect(two.truncated).toBe(false);
    expect((await graph({ ...q, dir: 'out' })).results).toEqual([]);
    const direct = await graph({ ...q, from: company, dir: 'in', depth: 1 });
    expect(direct.results[0].facts).toMatchObject([{ subject: { id: to }, object: { id: company } }]);
    const large = await graph({ op: 'overlap', via: company, predicate: 'worked_at' });
    expect(large.truncated).toBe(true);
    expect(large.unknown_dates).toBe(1200);
  });

  it('validates ids, limits, predicate filters and bounds', async () => {
    for (const q of [
      { op: 'monitor', network: { ids: [kofi] }, predicate: 'worked_at', event: 'ended', since: '2026-03-01T12:00+24:01' },
      { op: 'path', from: odile, to: ruth, depth: 8 },
      { op: 'similar', from: odile, predicates: ['name'] },
      { op: 'overlap', predicate: 'worked_at' },
      { op: 'shared', from: odile, to: odile },
      { op: 'overlap', via: halyard, predicate: 'worked_at', during: { from: '2020-12-31', to: '2019-12-31' } },
      { op: 'path', from: odile, to: ruth, predicates: ['includes'] },
    ])
      expect((await t.post('/v0/graph', q)).status).toBe(400);
    expect((await t.post('/v0/graph', { op: 'path', from: odile, to: 'local:person:missing' })).status).toBe(404);
  });
});
