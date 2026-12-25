import postgres from 'postgres';
import { afterAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { nameClaim, setupApp, uid } from './helpers.js';

const t = setupApp();
const other = postgres(inject('ownerUrl'), { max: 1, onnotice: () => {} });
afterAll(() => other.end({ timeout: 5 }));

const LAYERS = ['public/mergemap', 'firm/mergemap'];
let ids: string[] = [];

/** The map must always equal a walk of merged_into from scratch, for every entity in the database. */
async function expectMapMatchesEntity() {
  const wrong = await t.owner`
    with recursive chain(member, parent, root, depth) as (
      select id, merged_into, merged_into, 1 from entity where merged_into is not null
      union all
      select c.member, c.parent, e.merged_into, c.depth + 1
      from chain c join entity e on e.id = c.root
      where e.merged_into is not null and c.depth < 100
    ), expected as (
      select c.member, c.parent, c.root, m.home_layer as member_layer, r.home_layer as root_layer
      from chain c join entity m on m.id = c.member join entity r on r.id = c.root and r.merged_into is null
    )
    (select 'missing' as problem, x.* from (table expected except select member, parent, root, member_layer, root_layer from entity_merge) x)
    union all
    (select 'extra', x.* from (select member, parent, root, member_layer, root_layer from entity_merge except table expected) x)`;
  expect(wrong).toEqual([]);
}

const point = (id: string, into: string | null) => t.owner`update entity set merged_into = ${into} where id = ${id}`;

async function rootOf(id: string) {
  const [r] = await t.owner<{ root: string }[]>`select root from entity_merge where member = ${id}`;
  return r?.root ?? id;
}

/** The map as rebox_app sees it with these layers visible. */
async function visibleRoot(id: string, layers: string[]) {
  return t.db.sql.begin(async (tx) => {
    await tx`select rebox_set_view(${layers}::text[], '{}')`;
    const [r] = await tx<{ root: string }[]>`select root from entity_merge where member = ${id}`;
    return r?.root ?? null;
  });
}

beforeEach(async () => {
  ids = ['a', 'b', 'c', 'd', 'e'].map((x) => uid('person', `mm${x}`));
  const r = await t.write(LAYERS[0]!, ids.map((id, i) => nameClaim(id, `Merge Map ${i}`)));
  expect(r.status).toBe(200);
});

describe('stored merge map', () => {
  it('follows chains however they are built, and splits', async () => {
    const [a, b, c, d, e] = ids as [string, string, string, string, string];
    await point(a, b);
    await point(d, c);
    await point(b, c); // the end of a's group moves
    expect(await Promise.all([a, b, d].map(rootOf))).toEqual([c, c, c]);
    await point(c, e);
    expect(await Promise.all([a, b, c, d].map(rootOf))).toEqual([e, e, e, e]);
    await expectMapMatchesEntity();

    await point(b, null); // a split in the middle takes what hangs below it along
    expect(await Promise.all([a, b, c, d].map(rootOf))).toEqual([b, b, e, e]);
    await expectMapMatchesEntity();

    await point(b, d); // merged again somewhere else in the group
    expect(await rootOf(a)).toBe(e);
    await point(d, a).then(
      () => expect.unreachable('a cycle must be refused'),
      (err) => expect(String(err)).toMatch(/would make a cycle/),
    );
    await expectMapMatchesEntity();
  });

  it('handles many pointers changed by one statement', async () => {
    const [a, b, c, d, e] = ids as [string, string, string, string, string];
    await t.owner`update entity set merged_into = v.into_id
                  from (values (${a}, ${b}), (${b}, ${c}), (${c}, ${d}), (${d}, ${e})) v(id, into_id) where entity.id = v.id`;
    expect(await Promise.all([a, b, c, d].map(rootOf))).toEqual([e, e, e, e]);
    await expectMapMatchesEntity();
    await t.owner`update entity set merged_into = null where id = any(${ids}::text[])`;
    await expectMapMatchesEntity();
  });

  it('stays right when two sessions merge the two ends of a chain at once', async () => {
    const [a, b, c] = ids as [string, string, string];
    let second!: Promise<unknown>;
    await other.begin(async (tx) => {
      await tx`update entity set merged_into = ${b} where id = ${a}`;
      second = point(b, c).execute();
      await new Promise((r) => setTimeout(r, 150)); // the second session is now waiting for this one
    });
    await second;
    expect(await rootOf(a)).toBe(c);
    await expectMapMatchesEntity();
  });

  it('shows a merge only to viewers who can see both ends', async () => {
    const [pub] = ids as [string];
    const mine = uid('person', 'mmprivate').replace('rbx:', 'local:');
    await t.owner`insert into layer (id, scope, source) values (${LAYERS[1]!}, 'firm', 'mergemap') on conflict do nothing`;
    await t.owner`insert into entity (id, kind, home_layer, merged_into) values (${mine}, 'person', ${LAYERS[1]!}, ${pub})`;
    expect(await visibleRoot(mine, LAYERS)).toBe(pub);
    expect(await visibleRoot(mine, [LAYERS[0]!])).toBeNull();
    expect((await t.get(`/v0/entities/${pub}`)).body.merged_from).toEqual([]);

    // Moving the entity to a public layer makes the merge public too.
    await t.owner`update entity set home_layer = ${LAYERS[0]!} where id = ${mine}`;
    expect(await visibleRoot(mine, [LAYERS[0]!])).toBe(pub);
    await expectMapMatchesEntity();
  });

  it('cannot be written or fully read by the app role', async () => {
    const run = (q: string) => t.db.sql.unsafe(q).then(() => 'allowed', (e) => String(e));
    expect(await run('delete from entity_merge')).toMatch(/permission denied/);
    expect(await run('select parent from entity_merge limit 1')).toMatch(/permission denied/);
  });
});
