import { beforeAll, describe, expect, it } from 'vitest';
import { nameClaim, ref, setupApp, uid } from './helpers.js';

const t = setupApp();
const a = uid('person'),
  b = uid('person'),
  c = uid('company'),
  startup = uid('company');
const layer = 'public/periods';
const viewer = { 'x-rebox-viewer': 'stintreader' };
const link = (id: string, key: string, value: unknown, from?: string, to?: string) => ({
  subject: ref(id),
  predicate: 'worked_at',
  object: ref(c),
  value,
  valid_from: from,
  valid_to: to,
  source_ref: key,
  evidence: [{ url: 'https://news.example/work', observed_at: '2025-01-01' }],
});
const first = link(a, 'first', { title: 'Engineer' }, '2010-01-01', '2013-08-02');
const again = link(a, 'first', { title: 'Director', episode: 'return' }, '2016-08-02', '2019-03-05');

beforeAll(async () => {
  const w = await t.write(layer, [
    nameClaim(a, 'Sky'),
    nameClaim(b, 'Jules'),
    nameClaim(c, 'North Lab'),
    nameClaim(startup, 'New Lab'),
    first,
    again,
    link(b, 'bio', { title: 'Engineer', status: 'past' }),
    { subject: ref(a), predicate: 'founded', object: ref(startup), source_ref: 'founder' },
    { subject: ref(startup), predicate: 'founded_year', value: 2022, source_ref: 'year' },
  ]);
  expect(w.status).toBe(200);
  await t.owner`insert into layer (id,scope,owner,source) values ('user/stintreader/log','user','stintreader','log')`;
  await t.owner`insert into claim(layer_id,subject,predicate,object_id,value,source_ref)
    values ('user/stintreader/log',${a},'worked_at',${c},'{"title":"Private role"}','private-ref')`;
});

const query = (edge: object, where: object[] = []) =>
  t.post('/v0/query', {
    find: 'person',
    explain: true,
    count: true,
    where: [{ edge: { predicate: 'worked_at', to: c, ...edge } }, ...where],
  });

describe('Repeated links', () => {
  it('pages across a return without losing either period and keeps timeline keys distinct', async () => {
    const profile = (await t.get(`/v0/entities/${a}`)).body;
    expect(profile.facts_counts.worked_at).toBe(2);
    const url = `/v0/entities/${a}/edges?predicate=worked_at&limit=1`;
    const one = (await t.get(url)).body;
    expect(one.edges[0]).toMatchObject({ value: { title: 'Engineer' }, observed_at: '2025-01-01', recorded_at: expect.any(String) });
    const two = (await t.get(url + '&cursor=' + one.next)).body;
    expect(two.edges[0].value.title).toBe('Director');
    expect(two.next).toBeNull();
    const jobs = (await t.get(`/v0/entities/${a}/timeline`)).body.events.filter((e: any) => e.predicate === 'worked_at');
    expect(new Set(jobs.map((e: any) => e.key)).size).toBe(4);
    expect(jobs.map((e: any) => e.kind)).toEqual(['left', 'joined', 'left', 'joined']);
    const inc = (await t.get(`/v0/entities/${c}`)).body;
    expect(inc.incoming_counts.worked_at).toBe(3);
  });

  it('does not bridge the gap or turn an undated former role into overlap', async () => {
    const inYear = (y: number) => query({ during: { from: `${y}-01-01`, to: `${y}-12-31` } });
    expect((await inYear(2011)).body.count).toBe(1);
    expect((await inYear(2014)).body.count).toBe(0);
    expect((await inYear(2017)).body.results[0].facts[0].value.title).toBe('Director');
    expect((await query({ ended: { from: '2019-01-01', to: '2025-12-31' } })).body.count).toBe(1);
    expect((await query({ past: true })).body.count).toBe(2);
    expect((await query({ started: { from: '2016-01-01' }, property: { name: 'title', contains: 'engineer' } })).body.count).toBe(0);
  });

  it('combines properties with a linked year and explains the matching claims', async () => {
    const run = (year: number) =>
      query({ past: true, property: { name: 'title', contains: 'engineer' } }, [
        { edge: { predicate: 'founded', start_year: { from: year, to: 2026, fallback: 'founded_year' } } },
      ]);
    const r = await run(2021);
    expect(r.status, JSON.stringify(t.logs.slice(-3))).toBe(200);
    expect(r.body.count).toBe(1);
    expect(r.body.results[0].facts.map((f: any) => f.predicate)).toEqual(['worked_at', 'founded', 'founded_year']);
    expect((await run(2023)).body.count).toBe(0);
  });

  it('compares visible evidence for the same episode only', async () => {
    await t.write(layer, [
      { ...first, source_ref: 'same' },
      { ...first, source_ref: 'disagrees', valid_to: '2013-07-01' },
    ]);
    const q = { subject: a, predicate: 'worked_at', object: c };
    const read = (headers?: typeof viewer) => t.post('/v0/evidence', q, headers);
    const pub = await read();
    expect(pub.status, JSON.stringify(t.logs.slice(-3))).toBe(200);
    expect(pub.body.sources).toHaveLength(3);
    expect(pub.body.sources[0].verdict).toBe('selected');
    expect(pub.body.sources.filter((s: any) => s.verdict === 'differs')).toHaveLength(2);
    expect(JSON.stringify(pub.body)).not.toContain('private-ref');
    expect((await read(viewer)).body.sources[0].fact.source_ref).toBe('private-ref');
    expect((await t.post('/v0/evidence', { ...q, value: again.value })).body.sources).toHaveLength(1);
    await t.write(layer, [{ ...first, source_ref: 'confirmed' }]);
    expect((await read()).body.sources.filter((s: any) => s.verdict === 'supports')).toHaveLength(2);
  });

  it('attributes a check to the exact input version and never to a replacement observation', async () => {
    const id = uid('person'),
      external = `item-${process.pid}`;
    await t.write(layer, [nameClaim(id, 'Story')]);
    await t.owner`insert into raw_record(layer_id,source,external_id,content_hash,store_key,fetched_at,checked_at)
      values ('public','period_fixture',${external},'one','internal/path','2023-02-01','2025-06-01')`;
    await t.owner`insert into claim_origin(claim_id,layer_id,version_at,source,external_id,content_hash,observed_at,source_url)
      select id,layer_id,updated_at,'period_fixture',${external},'one','2023-02-01','https://example.org/p'
        from claim where layer_id=${layer} and subject=${id} and predicate='name'`;
    const check = async () => (await t.post('/v0/evidence', { subject: id, predicate: 'name' })).body.sources[0];
    expect(await check()).toMatchObject({
      superseded: false,
      checked_at: '2025-06-01T00:00:00.000Z',
      fact: { observed_at: '2023-02-01T00:00:00.000Z', evidence: [{ url: 'https://example.org/p' }] },
    });
    expect(JSON.stringify(await check())).not.toContain('internal/path');
    await t.owner`update raw_record set content_hash='two',checked_at='2026-02-01'
      where layer_id='public' and source='period_fixture' and external_id=${external}`;
    expect(await check()).toMatchObject({ superseded: true, checked_at: null });
    await t.write(layer, [nameClaim(id, 'Revised')]);
    const latest = await check();
    expect(latest).toMatchObject({ superseded: false, checked_at: null, fact: { value: 'Revised' } });
    expect(latest.fact.observed_at).toBeFalsy();
  });

  it('retracts just the named return', async () => {
    await t.write(layer, [{ ...again, retract: true }]);
    expect((await query({ during: { from: '2016-01-01' } })).body.count).toBe(0);
    expect((await t.get(`/v0/entities/${a}`)).body.facts_counts.worked_at).toBe(1);
  });
});
