import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, INGEST, nameClaim, setupApp, uid } from './helpers.js';

const t = setupApp();
const admin = { authorization: `Bearer ${ADMIN}` };
const ingest = { authorization: `Bearer ${INGEST}` };

let sam: string, other: string, own: string, review: string, id: string;
const row = async () => (await t.owner`select * from held_identity where id = ${id}`)[0]!;
const jobs = async () => (await t.owner`select id from job where kind = 'held' and payload->>'held' = ${id}`).length;
const root = async (e: string) => (await t.owner`select merged_into from entity where id = ${e}`)[0]?.merged_into ?? null;
const itemStatus = async () => (await t.owner`select status, resolved_by from review_item where id = ${review}`)[0];
const decide = (entity: string | null) => t.post(`/v0/admin/held/${id}`, { entity }, admin);
const written = () => t.post(`/internal/held/${id}/written`, {}, ingest);
/** What the worker does in between. */
const write = () => t.write('public/heldtest', [nameClaim(own, 'Sam Okoro')]);
const wait = async (candidates: string[], layer = 'public') => {
  const [r] = await t.owner<{ id: string }[]>`
    insert into review_item (kind, entity_ids, reason, layer_id) values ('ambiguous_match', ${candidates}, 'held', ${layer}) returning id::text as id`;
  review = r!.id;
  const [h] = await t.owner<{ id: string }[]>`
    insert into held_identity (layer_id, review_id, source, external_id, content_hash, fingerprint, entity_id, identity, candidates)
    values (${layer}, ${review}, 'heldtest', ${own}, 'sha256:1', 'f', ${own}, ${t.owner.json({ kind: 'person', name: 'Sam Okoro', keys: [['github', 'sokoro-dev']] })}, ${candidates})
    returning id::text as id`;
  id = h!.id;
};

beforeEach(async () => {
  [sam, other, own] = [uid('person'), uid('person'), uid('person')];
  await t.write('public/heldtest', [nameClaim(sam, 'Sam Okoro'), nameClaim(other, 'Sam Okoro Jr')]);
  await wait([sam]);
});

describe('a held person', () => {
  it('is listed with what the record says, and joined to the chosen entry once', async () => {
    const mine = async () => (await t.get('/v0/review', admin)).body.find((i: any) => String(i.id) === review);
    expect((await mine()).held).toMatchObject([{ id: Number(id), source: 'heldtest', name: 'Sam Okoro', keys: [{ predicate: 'github', value: 'sokoro-dev' }], status: 'open' }]);
    const twice = await Promise.all([decide(sam), decide(sam)]);
    expect(twice.map((r) => [r.status, r.body.status, r.body.entity])).toEqual([[200, 'adding', sam], [200, 'adding', sam]]);
    expect(await jobs()).toBe(1);
    expect((await decide(null)).status).toBe(409);
    expect((await mine()).held[0].status).toBe('adding');

    // Nothing is joined before the facts are there.
    expect((await written()).status).toBe(409);
    await write();
    expect((await Promise.all([written(), written()])).map((r) => r.body)).toEqual([{ status: 'applied' }, { status: 'applied' }]);
    expect(await root(own)).toBe(sam);
    expect(await t.owner`select op, into_id, actor from merge_log where from_id = ${own}`).toEqual([{ op: 'merge', into_id: sam, actor: 'admin' }]);
    expect(await itemStatus()).toEqual({ status: 'merged', resolved_by: 'admin' });
    expect((await decide(sam)).body.status).toBe('applied');
    expect((await decide(null)).status).toBe(409);
    expect(await jobs()).toBe(1);

    expect((await t.post('/v0/admin/split', { id: own }, admin)).status).toBe(200);
    expect((await t.get(`/v0/entities/${own}`)).body.id).toBe(own);
    await written();
    expect(await root(own)).toBeNull();
  });

  it('can be somebody new, and is not asked about as a duplicate again', async () => {
    await decide(null);
    await write();
    expect((await written()).body.status).toBe('applied');
    expect(await root(own)).toBeNull();
    expect(await itemStatus()).toMatchObject({ status: 'dismissed' });
    expect(await t.owner`select status from review_item where kind = 'possible_duplicate' and entity_ids = ${[sam, own].sort()}`).toEqual([{ status: 'dismissed' }]);
  });

  it('follows a later merge, and asks again after a split or a removal', async () => {
    await decide(sam);
    await write();
    await t.post('/v0/admin/merge', { from: sam, into: other }, admin);
    expect((await t.get('/v0/review', admin)).body.find((i: any) => String(i.id) === review).held).toHaveLength(1);
    await t.post('/v0/admin/split', { id: sam }, admin);
    expect((await written()).body.status).toBe('open');
    expect(await root(own)).toBeNull();
    expect(await row()).toMatchObject({ status: 'open', target: null, note: 'The chosen entry has been split since.' });
    await decide(sam);
    await t.post('/v0/admin/merge', { from: sam, into: other }, admin);
    expect((await written()).body.status).toBe('applied');
    expect(await root(own)).toBe(other);
  });

  it('takes a candidate only, and says when it is no longer asked', async () => {
    expect((await decide(other)).status).toBe(400);
    expect((await decide('rbx:person:nobody')).status).toBe(404);
    expect((await t.post('/v0/admin/held/999999999', { entity: null }, admin)).status).toBe(404);
    expect((await t.post(`/v0/admin/held/${id}`, {}, admin)).status).toBe(400);
    await t.owner`update held_identity set status = 'superseded', note = 'the record has changed' where id = ${id}`;
    expect((await decide(sam)).status).toBe(409);
    expect(await jobs()).toBe(0);
  });

  it('can be decided again when the worker gave up', async () => {
    await decide(sam);
    await t.owner`update job set status = 'failed' where kind = 'held' and payload->>'held' = ${id}`;
    expect((await t.get('/v0/review', admin)).body.find((i: any) => String(i.id) === review).held[0].status).toBe('failed');
    expect((await decide(null)).body).toMatchObject({ status: 'adding', entity: null });
    expect(await jobs()).toBe(2);
  });

  it('is settled when its candidates turn out to be one', async () => {
    const third = uid('person');
    await t.write('public/heldtest', [nameClaim(third, 'Sam O')]);
    own = uid("person");
    await wait([sam, other, third]);
    await t.post('/v0/admin/merge', { from: other, into: sam, review_id: Number(review) }, admin);
    expect(await itemStatus()).toMatchObject({ status: 'open' });
    expect((await row()).status).toBe('open');
    await t.post('/v0/admin/merge', { from: third, into: sam, review_id: Number(review) }, admin);
    expect(await row()).toMatchObject({ status: 'decided', target: sam, decided_by: 'admin' });
  });

  it('does not match by being dismissed', async () => {
    await t.post(`/v0/admin/review/${review}/dismiss`, {}, admin);
    await write();
    expect((await written()).status).toBe(409);
    expect(await root(own)).toBeNull();
    expect(await jobs()).toBe(0);
  });

  it('is out of sight and reach when it waits in a private layer', async () => {
    await t.owner`insert into layer (id, scope, source) values ('firm/heldtest', 'firm', 'heldtest') on conflict do nothing`;
    await wait([sam], 'firm/heldtest');
    expect((await t.get('/v0/review', admin)).body.map((i: any) => String(i.id))).not.toContain(review);
    expect((await decide(sam)).status).toBe(404);
    expect((await written()).status).toBe(404);
  });

  it('is forgotten with an entry that is taken down', async () => {
    const r = await t.post(`/v0/entities/${sam}/remove`, { reason: 'asked' }, admin);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await row()).toBeUndefined();
  });
});
