/** What the source panel says about age and disagreement (docs/GRAPH.md, "What the evidence means"). */
import { beforeAll, describe, expect, it } from 'vitest';
import { difference } from '../src/evidence.js';
import { nameClaim, ref, setupApp, uid } from './helpers.js';

const t = setupApp();
const DAY = 86_400_000;
const NOW = Date.now();
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const [source, plain, ann] = [`fresh${process.pid}`, `plain${process.pid}`, `ann${process.pid}`];
const layer = `public/${source}`;
let bot = '';

/** What the worker keeps: the page a claim came from, and how reading it again went. */
async function read(subject: string, more: { layer?: string; source?: string; checked?: string; failed?: string; failure?: string; version?: string } = {}) {
  const raw = { layer: 'public', source, checked: ago(1), version: 'one', ...more };
  await t.owner`insert into raw_record (layer_id, source, external_id, content_hash, store_key, fetched_at, checked_at, failed_at, failure)
    values (${raw.layer}, ${raw.source}, ${subject}, ${raw.version}, 'k', ${ago(90)}, ${raw.checked}, ${raw.failed ?? null}, ${raw.failure ?? null})`;
  await t.owner`insert into claim_origin (claim_id, layer_id, version_at, source, external_id, content_hash, observed_at)
    select id, layer_id, updated_at, ${raw.source}, ${subject}, 'one', ${ago(90)} from claim where subject = ${subject} and predicate = 'name'
      and layer_id = ${raw.layer === 'public' ? layer : raw.layer}`;
}
async function person() {
  const id = uid('person');
  await t.write(layer, [nameClaim(id, 'Fay')], { worker: bot });
  return id;
}
const sources = async (subject: string, who?: Record<string, string>) => (await t.post('/v0/evidence', { subject, predicate: 'name' }, who)).body.sources;
const policy = (days: number | null, next = ago(-2)) => t.owner`
  insert into connector_state (source, recheck_days, next_run_at) values (${source}, ${days}, ${next})
  on conflict (source) do update set recheck_days = excluded.recheck_days, next_run_at = excluded.next_run_at`;

beforeAll(async () => {
  bot = await t.worker(layer, { name: source });
});

describe('when a source is checked again', () => {
  const nothing = { due_at: null, next_run_at: null, failed_at: null, failure: null };

  it('tells a check that is due from one that is not', async () => {
    await policy(30);
    const [recent, old] = [await person(), await person()];
    await read(recent, { checked: ago(1) });
    await read(old, { checked: ago(40) });
    expect((await sources(recent))[0]).toMatchObject({ checked_at: ago(1), refresh: { ...nothing, state: 'scheduled', due_at: ago(-29), next_run_at: ago(-2) } });
    expect((await sources(old))[0]).toMatchObject({ checked_at: ago(40), refresh: { ...nothing, state: 'due', due_at: ago(10), next_run_at: ago(-2) } });
    await policy(30, ago(3)); // the worker has not run since
    expect((await sources(old))[0].refresh).toMatchObject({ state: 'due', next_run_at: null });
  });

  it('says so when it is turned off, and when nobody can know', async () => {
    const id = await person();
    await read(id);
    await policy(0);
    expect((await sources(id))[0]).toMatchObject({ checked_at: ago(1), refresh: { ...nothing, state: 'off' } });
    await policy(null);
    expect((await sources(id))[0].refresh).toEqual({ ...nothing, state: 'unknown' });
    // A fact of the same bot from before it kept track of its pages.
    expect((await sources(await person()))[0]).toMatchObject({ checked_at: null, refresh: { ...nothing, state: 'unknown' } });
  });

  it('has nothing to say about what somebody wrote by hand', async () => {
    const id = uid('person');
    await t.write(`public/${plain}`, [{ ...nameClaim(id, 'Gil'), evidence: [{ url: 'https://news.example/gil' }] }], { worker: await t.worker(`public/${plain}`, { name: plain }) });
    expect((await sources(id))[0]).toMatchObject({ checked_at: null, refresh: { ...nothing, state: 'none' } });
  });

  it('never takes a failed attempt for a check, and forgets it after a good one', async () => {
    await policy(30);
    const [failing, healed] = [await person(), await person()];
    await read(failing, { checked: ago(40), failed: ago(2), failure: 'missing' });
    await read(healed, { checked: ago(1), failed: ago(9), failure: 'limited' });
    expect((await sources(failing))[0]).toMatchObject({ checked_at: ago(40), refresh: { state: 'due', failed_at: ago(2), failure: 'missing' } });
    expect((await sources(healed))[0].refresh).toMatchObject({ failed_at: null, failure: null });
  });

  it('says nothing about a version that was replaced', async () => {
    await policy(30);
    const id = await person();
    await read(id, { version: 'two', failed: ago(0), failure: 'missing' });
    expect((await sources(id))[0]).toMatchObject({ checked_at: null, superseded: true, refresh: null });
  });

  it('keeps a private page, its checks and its failures to those who can see it', async () => {
    await policy(30);
    const id = await person();
    await read(id, { checked: ago(5) });
    const mine = `user/${ann}/notes`;
    await t.owner`insert into layer (id, scope, owner, source) values (${mine}, 'user', ${ann}, 'notes') on conflict do nothing`;
    await t.owner`insert into claim (layer_id, subject, predicate, value, source_ref) values (${mine}, ${id}, 'name', '"Fay Private"', 'p')`;
    await read(id, { layer: mine, checked: ago(50), failed: ago(1), failure: 'unavailable' });
    const everyone = await sources(id);
    expect(everyone).toHaveLength(1);
    expect(everyone[0]).toMatchObject({ checked_at: ago(5), refresh: { state: 'scheduled', failed_at: null } });
    const own = await sources(id, { 'x-rebox-viewer': ann });
    expect(own.map((s: any) => [s.fact.value, s.checked_at, s.refresh.failure])).toEqual([['Fay Private', ago(50), 'unavailable'], ['Fay', ago(5), null]]);
  });
});

describe('why two accounts differ', () => {
  const at = (value: unknown, from?: string, to?: string) => ({ value, valid_from: from ? new Date(from) : null, valid_to: to ? new Date(to) : null });

  it.each([
    ['another title', at({ title: 'CTO' }), at({ title: 'CEO' }), { conflicts: ['title'], gaps: [] }],
    ['no end date', at({ title: 'CTO' }, '2019-01-01'), at({ title: 'CTO' }, '2019-01-01', '2023-05-31'), { conflicts: [], gaps: ['valid_to'] }],
    ['another start, and a team', at({ title: 'CTO', team: 'Core' }, '2019-01-01'), at({ title: 'CTO' }, '2018-01-01'), { conflicts: ['valid_from'], gaps: ['team'] }],
    ['no details at all', at(null, '2019-01-01'), at({ title: 'CTO' }, '2019-01-01'), { conflicts: [], gaps: ['title'] }],
    ['another number', at(10), at(20), { conflicts: ['value'], gaps: [] }],
    ['the same list', at({ tags: ['a'] }), at({ tags: ['a'], note: '' }), { conflicts: [], gaps: [] }],
  ])('%s', (_what, account, shown, want) => expect(difference(account, shown)).toEqual(want));

  it('is only there for an account that differs from the one shown', async () => {
    const [who, where] = [uid('person'), uid('company')];
    const job = (ref_: string, title: string, to?: string) => ({ subject: ref(who), predicate: 'worked_at', object: ref(where), value: { title }, valid_from: '2019-01-01', valid_to: to, source_ref: ref_ });
    await t.write(layer, [nameClaim(who, 'Hal'), nameClaim(where, 'Isle'), job('a', 'CTO', '2023-05-31')], { worker: bot });
    await t.owner`update claim set updated_at = now() - interval '1 day' where subject = ${who}`;
    await t.write(layer, [job('b', 'CTO')], { worker: bot });
    const { body } = await t.post('/v0/evidence', { subject: who, predicate: 'worked_at', object: where });
    expect(body.sources.map((s: any) => [s.verdict, s.difference])).toEqual([['selected', null], ['differs', { conflicts: [], gaps: ['valid_to'] }]]);
  });
});
