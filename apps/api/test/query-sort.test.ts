/** A sorted table is read in one of two ways, by size (query-set.ts). Both must give the same rows. */
import { beforeAll, describe, expect, it } from 'vitest';
import { createVocabCache } from '../src/vocab.js';
import { planQuery, runQuery } from '../src/query.js';
import { nameClaim, ref, setupApp } from './helpers.js';

const t = setupApp({ env: 'dev' });
const vocab = createVocabCache(t.db);
const place = (n: number | string) => `rbx:place:qs-${n}`;
const person = (n: number | string) => `rbx:person:qs-${n}`;
const PUBLIC = ['public/qsort', 'public/qsort2', 'public/people'];
const MINE = 'user/qsort/notes';
const NAMES = ['Ann', 'bob', 'Bob', 'Çelik', 'dora', 'Eve', 'eve', 'Zoë', '李雷', '42 North'];

beforeAll(async () => {
  await t.owner`insert into layer (id, scope, owner, source) values (${MINE}, 'user', 'qsort', 'notes') on conflict do nothing`;
  const ok = async (r: Promise<{ status: number; body: unknown }>) => {
    const { status, body } = await r;
    expect([status, body]).toEqual([200, body]);
  };
  const people = Array.from({ length: 24 }, (_, i) => i);
  await ok(t.write('public/qsort', [
    nameClaim(place('hub'), 'Hub'),
    nameClaim(place('old'), 'Old hub'),
    ...people.map((i) => nameClaim(person(i), `${NAMES[i % NAMES.length]}${i % 3 ? '' : ` ${i}`}`)),
    // No name at all.
    ...[30, 31].map((i) => ({ ...nameClaim(person(i), ''), predicate: 'headline', value: 'Nameless', source_ref: `qs:h${i}` })),
    ...[...people, 30, 31].filter((i) => i % 2 === 0).map((i) => ({ subject: ref(person(i)), predicate: 'based_in', object: ref(place(i % 4 ? 'hub' : 'old')), source_ref: `qs:b${i}` })),
    ...people.filter((i) => i % 5 === 0).map((i) => ({ subject: ref(person(i)), predicate: 'location', value: `Line ${i % 2}`, source_ref: `qs:l${i}` })),
    ...people.filter((i) => i % 3 === 0).map((i) => ({ subject: ref(person(i)), predicate: 'x_followers', value: (i * 7) % 5, source_ref: `qs:f${i}` })),
  ]));
  // A second source agrees about one, and has other names for two.
  await ok(t.write('public/qsort2', [nameClaim(person(1), 'bob'), nameClaim(person(2), 'Zed'), nameClaim(person(4), 'Aaron')]));
  // Mine: a name of my own, one taken back, a link taken back, and one that only I have.
  await ok(t.write(MINE, [
    nameClaim(person(5), 'Mine'),
    { ...nameClaim(person(7), 'x'), retract: true },
    { subject: ref(person(8)), predicate: 'based_in', object: ref(place('old')), source_ref: 'qs:no', retract: true },
    { subject: ref(person(9)), predicate: 'based_in', object: ref(place('hub')), source_ref: 'qs:yes' },
    { subject: ref(person(30)), predicate: 'name', value: 'Known to me', source_ref: 'qs:n30' },
  ]));
  await t.owner`update entity set merged_into = ${place('hub')} where id = ${place('old')}`;
  await t.owner`update entity set merged_into = ${person(10)} where id in (${person(11)}, ${person(12)})`;
  await t.owner`update entity set merged_into = ${person(31)} where id = ${person(13)}`;
});

async function read(visible: string[], body: object, walkMin?: number) {
  const out: { id: string; name: string | null }[] = [];
  let cursor: string | null = null;
  do {
    const plan = planQuery({ find: 'person', limit: 4, cursor, ...body }, await vocab.get());
    const page = await t.db.withView({ visible, writable: [] }, (tx) => runQuery(tx, plan, walkMin));
    out.push(...page.results.map(({ id, name }) => ({ id, name })));
    cursor = page.next;
  } while (cursor);
  return out;
}

const filters: Record<string, object[]> = {
  'no filter': [],
  'a link': [{ edge: { predicate: 'based_in', to: place('hub') } }],
  'a link through a merged place': [{ edge: { predicate: 'based_in', to: place('old') } }],
  'a name': [{ name: 'b' }],
  'an attribute': [{ attr: { predicate: 'location', contains: 'line' } }],
  'a link and a name': [{ edge: { predicate: 'based_in', to: place('hub') } }, { name: 'e' }],
};

describe('a sorted table', () => {
  for (const [who, visible] of [['a visitor', PUBLIC], ['its member', [...PUBLIC, MINE]]] as const) {
    for (const [what, where] of Object.entries(filters)) {
      it(`${who}, ${what}: the same rows either way, each once and in order`, async () => {
        const unsorted = new Set((await read([...visible], { where }, 10_000)).map((r) => r.id));
        for (const sort of [{ predicate: 'name' }, { predicate: 'name', order: 'desc' }, { predicate: 'x_followers', order: 'desc' }, { predicate: 'location' }, { predicate: 'based_in', order: 'desc' }]) {
          const small = await read([...visible], { where, sort }, 10_000);
          expect(await read([...visible], { where, sort }, 1)).toEqual(small);
          expect(await read([...visible], { where, sort })).toEqual(small);
          expect(small).toHaveLength(unsorted.size);
          expect(new Set(small.map((r) => r.id))).toEqual(unsorted);
          if (sort.predicate !== 'name') continue;
          const names = small.map((r) => r.name).filter((n) => n !== null);
          expect(small.slice(names.length).every((r) => r.name === null)).toBe(true);
          const [sorted] = await t.owner<{ v: string[] }[]>`select array_agg(lower(n) order by lower(n)) as v from unnest(${names}::text[]) n`;
          expect(names.map((n) => n!.toLowerCase())).toEqual(sort.order === 'desc' ? sorted!.v.reverse() : sorted!.v);
        }
        const plan = planQuery({ find: 'person', where, sort: { predicate: 'name' }, count: true }, await vocab.get());
        expect((await t.db.withView({ visible: [...visible], writable: [] }, (tx) => runQuery(tx, plan))).count).toBe(unsorted.size);
      });
    }
  }

  it('filters by the value a page shows: a person\'s correction outranks a newer write by a bot', async () => {
    const id = 'rbx:company:qs-trust';
    const headcount = (value: number) => ({ subject: ref(id), predicate: 'headcount', value, source_ref: 'qs:hc' });
    const ok = async (r: ReturnType<typeof t.write>) => expect((await r).status).toBe(200);
    await ok(t.write('public/qsort', [nameClaim(id, 'Qsort Headcount')]));
    await ok(t.write('public/people', [headcount(50)]));
    await t.owner`update claim set worker_id = 'people-external-000000' where subject = ${id}`;
    await ok(t.write('public/qsort', [headcount(5000)]));
    const found = async (gte: number) => (await t.post('/v0/query', { find: 'company', where: [{ name: 'Qsort Headcount' }, { attr: { predicate: 'headcount', gte } }] })).body.results.length;
    expect([await found(40), await found(1000)]).toEqual([1, 0]);
  });

  it('refuses a sort that would have to fold every value of a very large kind', async () => {
    const sorted = (predicate: string, where: object[] = []) => t.post('/v0/query', { find: 'person', where, sort: { predicate }, count: true });
    const grow = (n: number) => t.owner`update entity_count set entities = entities + ${n} where kind = 'person' and layer_id = 'public/qsort'`;
    await grow(200_000);
    try {
      const refused = await sorted('location');
      expect([refused.status, refused.body.details[0].message]).toEqual([400, expect.stringContaining('add a filter')]);
      expect((await sorted('follows')).status).toBe(400);
      expect((await sorted('name')).body.results.length).toBeGreaterThan(0);
      expect((await sorted('x_followers')).status).toBe(200);
      expect((await sorted('location', filters['a link'])).status).toBe(200);
    } finally {
      await grow(-200_000);
    }
  });
});
