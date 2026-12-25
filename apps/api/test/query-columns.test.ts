import { beforeAll, describe, expect, it } from 'vitest';
import { nameClaim, ref, setupApp } from './helpers.js';

const t = setupApp({ env: 'dev' });
const co = (s: string) => `rbx:company:qc-${s}`;
const [ada, bo, cy, del] = ['ada', 'bo', 'cy', 'del'].map(co) as [string, string, string, string];
const kim = 'rbx:person:qc-kim';
const lee = 'rbx:person:qc-lee';
const sf = 'rbx:place:qc-sf';
const mine = [{ name: 'Qcorp' }];

const q = (body: object, headers?: Record<string, string>) => t.post('/v0/query', body, headers);
const ids = (r: { body: { results: { id: string }[] } }) => r.body.results.map((x) => x.id);
const row = (r: { body: { results: { id: string; cells: any }[] } }, id: string) => r.body.results.find((x) => x.id === id)!;

beforeAll(async () => {
  await t.owner`insert into layer (id, scope, owner, source) values ('user/alice/notes', 'user', 'alice', 'notes') on conflict do nothing`;
  const job = (s: string, o: string, title: string, from: string, to: string | null) => ({
    subject: ref(s), predicate: 'worked_at', object: ref(o), value: { title }, valid_from: from, valid_to: to, source_ref: `qc:${s}:${o}:${title}`,
  });
  const r = await t.write('public/qctest', [
    nameClaim(ada, 'Qcorp ada'),
    nameClaim(bo, 'Qcorp Bo'),
    nameClaim(cy, 'Qcorp cy'),
    nameClaim(del, 'Qcorp Del'),
    nameClaim(kim, 'Kim Qc'),
    nameClaim(lee, 'Lee Qc'),
    nameClaim(sf, 'Qc City'),
    { subject: ref(ada), predicate: 'headcount', value: 9, source_ref: 'qc:1' },
    { subject: ref(bo), predicate: 'headcount', value: 120, source_ref: 'qc:2' },
    { subject: ref(cy), predicate: 'headcount', value: 30, source_ref: 'qc:3' },
    { subject: ref(ada), predicate: 'domain', value: 'qc-ada.example', source_ref: 'qc:4' },
    { subject: ref(ada), predicate: 'based_in', object: ref(sf), source_ref: 'qc:5' },
    job(kim, ada, 'CTO', '2020-01-01', '2021-01-01'),
    job(lee, ada, 'CEO', '2019-01-01', null),
    job(kim, bo, 'CEO', '2021-02-01', null),
    ...Array.from({ length: 5 }, (_, i) => job(lee, cy, `Advisor ${i}`, `201${i}-01-01`, `201${i}-06-01`)),
  ]);
  expect(r.status).toBe(200);
  expect((await t.write('user/alice/notes', [{ subject: ref(ada), predicate: 'headcount', value: 500, source_ref: 'qc:mine' }])).status).toBe(200);
});

describe('query columns', () => {
  it('returns cells for attributes and edges in both directions, and leaves empty ones out', async () => {
    const r = await q({
      find: 'company',
      where: mine,
      columns: [{ predicate: 'headcount' }, { predicate: 'domain' }, { predicate: 'based_in' }, { predicate: 'worked_at', dir: 'in' }],
    });
    expect(r.status).toBe(200);
    const a = row(r, ada).cells;
    expect(a.headcount.items).toEqual([{ value: 9, source: 'qctest' }]);
    expect(a.domain.items[0].value).toBe('qc-ada.example');
    expect(a.based_in.items).toEqual([{ entity: { id: sf, kind: 'place', name: 'Qc City' }, source: 'qctest' }]);
    // Current first.
    expect(a['in:worked_at'].items.map((i: any) => [i.entity.name, i.value.title])).toEqual([['Lee Qc', 'CEO'], ['Kim Qc', 'CTO']]);
    expect(row(r, del).cells).toEqual({});
  });

  it('refuses a column that does not fit the kind', async () => {
    const r = await q({ find: 'person', where: [], columns: [{ predicate: 'headcount' }, { predicate: 'nope' }, { predicate: 'worked_at', dir: 'in' }] });
    expect(r.status).toBe(400);
    expect(r.body.details.map((d: any) => d.message)).toEqual([
      'headcount (dir out) does not apply to kind person',
      'unknown predicate "nope"',
      'worked_at (dir in) does not apply to kind person',
    ]);
  });

  it('carries the avatar and leaves cells out when none are asked for', async () => {
    const r = await q({ find: 'company', where: mine });
    expect(row(r, ada)).toEqual({ id: ada, kind: 'company', name: 'Qcorp ada', reasons: ['name Qcorp ada'] });
  });
});

describe('query sort and count', () => {
  const sorted = async (sort: object, limit = 50) => {
    const out: string[] = [];
    let cursor: string | null = null;
    do {
      const r: any = await q({ find: 'company', where: mine, sort, limit, cursor });
      expect(r.status).toBe(200);
      out.push(...ids(r));
      cursor = r.body.next;
    } while (cursor);
    return out;
  };

  it('sorts numbers as numbers, entities without a value last, the same at every page size', async () => {
    for (const limit of [1, 2, 3, 50]) {
      expect(await sorted({ predicate: 'headcount' }, limit)).toEqual([ada, cy, bo, del]);
      expect(await sorted({ predicate: 'headcount', order: 'desc' }, limit)).toEqual([bo, cy, ada, del]);
    }
  });

  it('sorts names without case', async () => {
    expect(await sorted({ predicate: 'name' }, 3)).toEqual([ada, bo, cy, del]);
  });

  it('sorts an edge column by how many it has', async () => {
    const r = await q({ find: 'company', where: mine, sort: { predicate: 'worked_at', dir: 'in', order: 'desc' } });
    expect(ids(r)).toEqual([ada, bo, cy, del]);
  });

  it('counts every match, not the page', async () => {
    const r = await q({ find: 'company', where: mine, limit: 1, count: true });
    expect([r.body.results.length, r.body.count]).toEqual([1, 4]);
    const all = await q({ find: 'place', where: [], limit: 1, count: true, sort: { predicate: 'name' } });
    expect(all.body.count).toBeGreaterThanOrEqual(1);
  });

  it('uses the value the viewer sees', async () => {
    const body = { find: 'company', where: mine, sort: { predicate: 'headcount', order: 'desc' }, columns: [{ predicate: 'headcount' }] };
    const alice = await q(body, { 'x-rebox-viewer': 'alice' });
    expect(ids(alice)).toEqual([ada, bo, cy, del]);
    expect(row(alice, ada).cells.headcount.items[0]).toEqual({ value: 500, source: 'notes', layer: 'user/alice/notes' });
    expect(ids(await q(body))).toEqual([bo, cy, ada, del]);
  });

  it('follows merges: a merged-away duplicate counts for its target', async () => {
    const dup = co('dup');
    await t.write('public/qctest', [nameClaim(dup, 'Qcorp cy dup'), { subject: ref(dup), predicate: 'domain', value: 'qc-cy.example', source_ref: 'qc:dup' }]);
    expect((await t.post('/v0/admin/merge', { from: dup, into: cy }, { authorization: 'Bearer test-admin-token' })).status).toBe(200);
    const r = await q({ find: 'company', where: mine, sort: { predicate: 'domain' }, columns: [{ predicate: 'domain' }] });
    expect(ids(r)).toEqual([ada, cy, bo, del]);
    expect(row(r, cy).cells.domain.items[0].value).toBe('qc-cy.example');
  });

  it('refuses a cursor from another order', async () => {
    const r = await q({ find: 'company', where: mine, limit: 1 });
    expect((await q({ find: 'company', where: mine, sort: { predicate: 'name' }, cursor: r.body.next })).status).toBe(400);
  });
});
