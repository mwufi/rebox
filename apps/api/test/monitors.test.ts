/** Monitors that go on with the browser closed (CONTRACTS §29). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { localIdPrefix } from '../src/auth.js';
import { createDb } from '../src/db.js';
import { runDue, watchMonitors, type MonitorDeps } from '../src/monitors.js';
import { createVocabCache } from '../src/vocab.js';
import { ADMIN, mint, nameClaim, ref, setupApp, uid } from './helpers.js';

const t = setupApp({ env: 'prod' });
const admin = { authorization: `Bearer ${ADMIN}` };
const tag = `${process.pid}`;

let ahead = 0;
/** The server's clock in these tests: it runs ahead of the real one by as much as a test says. */
const now = () => new Date(Date.now() + ahead);
const logs: Record<string, unknown>[] = [];
const server = (more: Partial<MonitorDeps> = {}): MonitorDeps => ({ db: t.db, vocab: t.deps.vocab, log: (l) => logs.push(l), now, ...more });
/** A minute or so later the server looks at what is due. */
async function pass(minutes = 1.1, deps = server()) {
  ahead += minutes * 60_000;
  return runDue(deps);
}

type Auth = Record<string, string>;
async function account(name: string, role: string): Promise<{ id: string; auth: Auth }> {
  const id = `mon_${name}_${tag}`;
  const r = await t.post('/v0/admin/users', { id, role }, admin);
  expect(r.status).toBe(201);
  return { id, auth: { authorization: `Bearer ${r.body.token}` } };
}
async function ok(r: Promise<{ status: number; body: any }>, status = 200) {
  const { status: got, body } = await r;
  expect([got, body]).toEqual([status, body]);
  return body;
}

let lists = 0;
async function list(who: { id: string; auth: Auth }, people: string[], team = false): Promise<string> {
  const id = `local:list:${team ? 't-' : localIdPrefix(who.id)}${tag}${++lists}`;
  await ok(t.post('/v0/me/claims', {
    layer: team ? 'firm/lists' : `user/${who.id}/lists`,
    claims: [nameClaim(id, `List ${lists}`), ...people.map((p) => ({ subject: ref(id), predicate: 'includes', object: ref(p), source_ref: id }))],
  }, who.auth));
  return id;
}
const include = (who: { id: string; auth: Auth }, id: string, person: string) =>
  ok(t.post('/v0/me/claims', { layer: `user/${who.id}/lists`, claims: [{ subject: ref(id), predicate: 'includes', object: ref(person), source_ref: id }] }, who.auth));

const acme = uid('company', 'acme');
async function person(name: string): Promise<string> {
  const id = uid('person', name.toLowerCase());
  expect((await t.write('public/mon', [nameClaim(id, name)])).status).toBe(200);
  return id;
}
/** What a source says about a job. */
async function job(id: string, more: Record<string, unknown> = {}, source = 'cv', layer = 'public/mon') {
  expect((await t.write(layer, [{ subject: ref(id), predicate: 'worked_at', object: ref(acme), source_ref: `${source}:${id}`, ...more }])).status).toBe(200);
}

const question = (id: string, more = {}) => ({ op: 'monitor', network: { list: id }, predicate: 'worked_at', event: 'ended', during: { from: '2020-01-01' }, ...more });
const follow = async (who: { auth: Auth }, id: string, more = {}) => (await ok(t.post('/v0/me/monitors', { question: question(id, more) }, who.auth), 201)).id as string;
const events = (who: { auth: Auth }, id: string, query = '') => ok(t.get(`/v0/me/monitors/${id}/events${query}`, who.auth));
const seen = async (who: { auth: Auth }, id: string) => (await events(who, id)).events.map((e: any) => [e.entity.name, e.event_at.slice(0, 10), e.read]);

let zen: { id: string; auth: Auth };
beforeAll(async () => {
  zen = await account('zen', 'member');
  expect((await t.write('public/mon', [nameClaim(acme, 'Acme Monitors')])).status).toBe(200);
});
// Facts are recorded by the real clock, so each test starts from there, with no monitors but its own.
beforeEach(async () => {
  ahead = 0;
  await t.owner`delete from monitor`;
});
afterAll(async () => {
  await t.owner`delete from monitor`;
});

describe('following a departure', () => {
  it('reports a late departure once, over two runs and a restart, and nothing from before', async () => {
    const [ana, old] = [await person('Ana'), await person('Old')];
    await job(ana, { value: { title: 'Engineer' }, valid_from: '2019-01-01' });
    await job(old, { valid_to: '2022-02-02' });
    const id = await follow(zen, await list(zen, [ana, old]));
    expect(await ok(t.get(`/v0/me/monitors/${id}`, zen.auth))).toMatchObject({ state: 'active', answer: 'waiting', unread: 0, checked_at: null });
    await pass();
    expect(await events(zen, id)).toMatchObject({ monitor: { answer: 'complete', unread: 0 }, events: [], next: null });

    const before = new Date().toISOString();
    await job(ana, { value: { title: 'Engineer' }, valid_from: '2019-01-01', valid_to: '2024-03-01' });
    await pass();
    const { monitor, events: [event, ...rest] } = await events(zen, id);
    expect(rest).toEqual([]);
    expect(monitor.unread).toBe(1);
    expect(event).toMatchObject({ event_at: '2024-03-01T00:00:00.000Z', read: false, entity: { id: ana, name: 'Ana' }, facts: [{ predicate: 'worked_at', object: { id: acme } }] });
    expect(event.noticed_at >= before).toBe(true);

    await pass();
    const again = createDb(t.deps.config.databaseUrl, { max: 2 });
    await pass(1.1, server({ db: again, vocab: createVocabCache(again) }));
    await again.close();
    expect((await events(zen, id)).events).toEqual([event]);

    // Neither another title, nor a second source, nor taking it back and saying it again is news.
    await ok(t.post(`/v0/me/monitors/${id}/read`, { events: [event.id] }, zen.auth));
    await job(ana, { value: { title: 'Principal engineer' }, valid_from: '2019-01-01', valid_to: '2024-03-01' });
    await pass();
    await job(ana, { valid_from: '2019-01-01', valid_to: '2024-03-01' }, 'press');
    await job(old, { valid_to: '2022-02-02' }, 'press');
    await pass();
    for (const retract of [true, false]) {
      await job(old, { valid_to: '2022-02-02', retract }, 'press');
      await job(old, { valid_to: '2022-02-02', retract });
      await pass();
    }
    expect(await seen(zen, id)).toEqual([['Ana', '2024-03-01', true]]);
  });

  it('tells two departures after two returns apart, and a corrected date from a new departure', async () => {
    const bo = await person('Bo');
    await job(bo, { valid_from: '2018-01-01' });
    const id = await follow(zen, await list(zen, [bo]));
    await pass();
    await job(bo, { valid_from: '2018-01-01', valid_to: '2021-01-01' });
    await job(bo, { value: { episode: 'second' }, valid_from: '2022-01-01', valid_to: '2023-01-01' });
    await pass();
    expect((await seen(zen, id)).map((e: any) => e[1]).sort()).toEqual(['2021-01-01', '2023-01-01']);

    const { events: found } = await events(zen, id);
    await ok(t.post(`/v0/me/monitors/${id}/read`, { events: found.map((e: any) => e.id) }, zen.auth));
    await job(bo, { value: { episode: 'second' }, valid_from: '2022-01-01', valid_to: '2023-01-15' });
    await pass();
    const corrected = (await events(zen, id)).events;
    expect(corrected.map((e: any) => [e.event_at.slice(0, 10), e.read]).sort()).toEqual([['2021-01-01', true], ['2023-01-15', true]]);
    expect(corrected.map((e: any) => e.id).sort()).toEqual(found.map((e: any) => e.id).sort());

    // The end is unknown for a while: they are back. Then they leave again.
    await job(bo, { value: { episode: 'second' }, valid_from: '2022-01-01', valid_to: null });
    await pass();
    expect((await seen(zen, id)).map((e: any) => e[1])).toEqual(['2021-01-01']);
    await job(bo, { value: { episode: 'second' }, valid_from: '2022-01-01', valid_to: '2025-05-05' });
    await pass();
    expect((await seen(zen, id)).map((e: any) => [e[1], e[2]]).sort()).toEqual([['2021-01-01', true], ['2025-05-05', false]]);
  });

  it('knows an event again after its entry was merged into another', async () => {
    const [dup, kept] = [await person('Dup'), await person('Kept')];
    const id = await follow(zen, await list(zen, [dup]));
    await pass();
    await job(dup, { valid_to: '2024-02-02' });
    await pass();
    const [event] = (await events(zen, id)).events;
    await ok(t.post(`/v0/me/monitors/${id}/read`, { events: [event.id] }, zen.auth));
    await ok(t.post('/v0/admin/merge', { from: dup, into: kept }, admin));
    await pass();
    expect((await events(zen, id)).events).toMatchObject([{ id: event.id, read: true, entity: { id: kept } }]);
  });

  it('says nothing of an unknown end, a date outside the window, or what a new member of the list did before', async () => {
    const [cy, di, eve] = [await person('Cy'), await person('Di'), await person('Eve')];
    await job(eve, { valid_to: '2023-03-03' });
    // Recorded long before anyone followed anything.
    await t.owner`update claim set end_recorded_at = now() - interval '3 days' where subject = ${eve} and predicate = 'worked_at'`;
    const l = await list(zen, [cy, di]);
    const id = await follow(zen, l, { during: { from: '2023-01-01', to: '2023-12-31' } });
    await pass();
    await job(cy, { value: { status: 'past' } });
    await job(di, { valid_to: '2020-06-01' });
    await include(zen, l, eve);
    await pass();
    expect(await seen(zen, id)).toEqual([]);
    await job(di, { valid_to: '2023-06-01' });
    await pass();
    expect(await seen(zen, id)).toEqual([['Di', '2023-06-01', false]]);
  });

  it('reports a date that was known ahead when it comes, though nothing changes then', async () => {
    const fay = await person('Fay');
    const id = await follow(zen, await list(zen, [fay]));
    await job(fay, { valid_to: new Date(now().getTime() + 30 * 60_000).toISOString() });
    await pass();
    expect(await seen(zen, id)).toEqual([]);
    await pass(65);
    const [{ n }] = await t.owner<[{ n: number }]>`select count(*)::int as n from monitor_event where monitor_id = ${id} and not silent`;
    expect(n).toBe(1);
  });
});

describe('what goes wrong', () => {
  it('does not count a timeout or a partial answer as having looked, and loses nothing by it', async () => {
    const [gil, hal] = [await person('Gil'), await person('Hal')];
    const l = await list(zen, [gil, hal]);
    const id = await follow(zen, l);
    await pass();
    const cursor = async () => (await t.owner`select completed_at, place, answer, tries from monitor where id = ${id}`)[0]!;
    const whole = await cursor();

    // Two at the same time, while the claims cannot be read.
    for (const p of [gil, hal]) await job(p, { valid_to: '2024-04-04' });
    const slow = createDb(t.deps.config.databaseUrl, { max: 2, statementTimeoutMs: 300 });
    await t.owner.begin(async (tx) => {
      await tx`lock table claim in access exclusive mode`;
      expect(await pass(1.1, server({ db: slow }))).toBe(1);
    });
    await slow.close();
    expect(await cursor()).toMatchObject({ completed_at: whole.completed_at, answer: 'failed', tries: 1, place: null });
    expect(logs.at(-1)).toMatchObject({ msg: 'a monitor failed', monitor: id, error: expect.stringContaining('statement timeout') });
    // Not tried again at once.
    expect(await pass(0.2)).toBe(0);

    // More on the list than one answer covers.
    const many = Array.from({ length: 510 }, () => uid('person', 'many'));
    expect((await t.write('public/mon', many.map((p) => nameClaim(p, 'Many')))).status).toBe(200);
    await ok(t.post('/v0/me/claims', { layer: `user/${zen.id}/lists`, claims: many.map((p) => ({ subject: ref(l), predicate: 'includes', object: ref(p), source_ref: 'many' })) }, zen.auth));
    await pass(1);
    expect(await cursor()).toMatchObject({ completed_at: whole.completed_at, answer: 'partial', tries: 2, place: null });
    expect((await ok(t.get(`/v0/me/monitors/${id}`, zen.auth))).answer).toBe('partial');
    await ok(t.post('/v0/me/forget', { layer: `user/${zen.id}/lists`, claims: [{ subject: l, source_ref: 'many' }] }, zen.auth));

    await pass(5.1);
    expect((await cursor()).completed_at > whole.completed_at).toBe(true);
    expect(await cursor()).toMatchObject({ answer: 'complete', tries: 0 });
    expect((await seen(zen, id)).sort()).toEqual([['Gil', '2024-04-04', false], ['Hal', '2024-04-04', false]]);
  });

  it('is done by one run at a time, and taken over from one that died', async () => {
    const ida = await person('Ida');
    const id = await follow(zen, await list(zen, [ida]));
    await pass();
    await job(ida, { valid_to: '2024-05-05' });
    ahead += 70_000;
    expect((await Promise.all([runDue(server()), runDue(server())])).reduce((a, b) => a + b)).toBe(1);
    expect(await seen(zen, id)).toHaveLength(1);

    ahead += 70_000;
    await t.owner`update monitor set leased_by = 'dead', leased_until = ${new Date(now().getTime() + 5 * 60_000)} where id = ${id}`;
    expect(await runDue(server())).toBe(0);
    expect(await pass(5.1)).toBe(1);
    expect(await seen(zen, id)).toHaveLength(1);
  });

  it('asks the graph again only when something it depends on has changed', async () => {
    const jo = await person('Jo');
    const id = await follow(zen, await list(zen, [jo]));
    await pass();
    const done = async () => (await t.owner`select completed_at::text as whole, checked_at::text as checked from monitor where id = ${id}`)[0]!;
    const first = await done();
    await t.write('public/mon', [{ subject: ref(jo), predicate: 'headline', value: 'Hello', source_ref: 'cv' }]);
    await pass();
    const second = await done();
    expect(second.whole).toBe(first.whole);
    expect(second.checked > first.checked).toBe(true);
    // Something else that has been writing for a long time does not hide what is saved already.
    await t.owner.begin(async (tx) => {
      await tx`select pg_current_xact_id()`;
      await pass();
      const held = await done();
      await job(jo, { valid_to: '2024-06-06' });
      await pass();
      expect((await done()).whole > held.whole).toBe(true);
      expect(await seen(zen, id)).toHaveLength(1);
    });
  });
});

describe('who may see it', () => {
  it('shows nothing of a withdrawn fact, a hidden link, a deleted list or an entry taken down, before the next run too', async () => {
    const [kai, lee, moe] = [await person('Kai'), await person('Lee'), await person('Moe')];
    const sue = await account('sue', 'editor');
    const l = await list(sue, [kai, lee, moe]);
    const id = await follow(sue, l);
    await pass();
    await job(kai, { valid_to: '2024-01-01' });
    // Only the team knows this one.
    await ok(t.post('/v0/me/claims', { layer: 'firm/people', claims: [{ subject: ref(lee), predicate: 'worked_at', object: ref(acme), valid_to: '2024-01-02', source_ref: 'team' }] }, sue.auth));
    await job(moe, { valid_to: '2024-01-03' });
    await pass();
    expect((await seen(sue, id)).map((e: any) => e[0]).sort()).toEqual(['Kai', 'Lee', 'Moe']);

    const unread = async () => (await ok(t.get('/v0/me/monitors', sue.auth))).monitors.find((m: any) => m.id === id);
    await job(kai, { valid_to: '2024-01-01', retract: true });
    expect((await seen(sue, id)).map((e: any) => e[0]).sort()).toEqual(['Lee', 'Moe']);
    await ok(t.patch(`/v0/admin/users/${sue.id}`, { role: 'member' }, admin));
    expect((await seen(sue, id)).map((e: any) => e[0])).toEqual(['Moe']);
    expect((await unread()).unread).toBe(1);
    await ok(t.post(`/v0/entities/${moe}/remove`, { reason: 'asked' }, admin));
    expect(await unread()).toMatchObject({ unread: 0 });
    expect((await t.owner`select 1 from monitor_event where subject = ${moe}`).length).toBe(0);

    await job(kai, { valid_to: '2024-01-01' });
    expect((await unread()).unread).toBe(1);
    await ok(t.post('/v0/me/forget', { layer: `user/${sue.id}/lists`, claims: [{ subject: l }] }, sue.auth));
    expect(await unread()).toMatchObject({ list: null, answer: 'unavailable', unread: null });
    expect(await events(sue, id)).toMatchObject({ events: [], next: null });
    await pass(61);
    expect((await t.owner`select answer from monitor where id = ${id}`)[0]).toEqual({ answer: 'unavailable' });
  });

  it('is the account’s alone, and stops with it', async () => {
    const [ann, bob] = [await account('ann', 'owner'), await account('bob', 'owner')];
    const nan = await person('Nan');
    const id = await follow(ann, await list(ann, [nan]));
    await job(nan, { valid_to: '2024-07-07' });
    await t.owner`update monitor set started_at = started_at - interval '1 minute' where id = ${id}`;
    await pass();
    expect(await seen(ann, id)).toHaveLength(1);

    expect((await ok(t.get('/v0/me/monitors', bob.auth))).monitors).toEqual([]);
    const asTeam = { ...ann.auth, 'x-rebox-see': 'team' };
    for (const [who, status] of [[bob.auth, 404], [admin, 403], [asTeam, 403], [undefined, 401]] as const) {
      for (const call of [t.get(`/v0/me/monitors/${id}`, who), t.get(`/v0/me/monitors/${id}/events`, who), t.patch(`/v0/me/monitors/${id}`, { paused: true }, who), t.post(`/v0/me/monitors/${id}/read`, { events: ['a'.repeat(16)] }, who), t.del(`/v0/me/monitors/${id}`, who)]) {
        expect((await call).status).toBe(status);
      }
    }
    // Nobody can follow a list they cannot see.
    const theirs = (await ok(t.get(`/v0/me/monitors/${id}`, ann.auth))).question;
    expect((await t.post('/v0/me/monitors', { question: theirs }, bob.auth)).status).toBe(404);

    await ok(t.patch(`/v0/admin/users/${ann.id}`, { status: 'revoked' }, admin));
    expect((await t.get(`/v0/me/monitors/${id}/events`, ann.auth)).status).toBe(401);
    const at = async () => (await t.owner`select checked_at::text as at, leased_by from monitor where id = ${id}`)[0]!;
    const stopped = await at();
    await pass(10);
    expect(await at()).toEqual(stopped);
  });
});

describe('the owner’s controls', () => {
  it('pauses, goes on from where it was, and stops', async () => {
    const oz = await person('Oz');
    const id = await follow(zen, await list(zen, [oz]));
    await pass();
    expect(await ok(t.patch(`/v0/me/monitors/${id}`, { paused: true }, zen.auth))).toMatchObject({ state: 'paused' });
    await job(oz, { valid_to: '2024-08-08' });
    const at = async () => (await t.owner`select checked_at::text as at from monitor where id = ${id}`)[0]!.at;
    const stopped = await at();
    await pass();
    expect(await at()).toBe(stopped);
    expect(await seen(zen, id)).toEqual([]);
    expect(await ok(t.patch(`/v0/me/monitors/${id}`, { paused: false }, zen.auth))).toMatchObject({ state: 'active' });
    await pass();
    expect(await seen(zen, id)).toEqual([['Oz', '2024-08-08', false]]);

    await ok(t.del(`/v0/me/monitors/${id}`, zen.auth));
    expect((await t.get(`/v0/me/monitors/${id}`, zen.auth)).status).toBe(404);
    expect((await t.owner`select 1 from monitor_event where monitor_id = ${id}`).length).toBe(0);
  });

  it('does not save the answer of a run that was paused meanwhile', async () => {
    const pam = await person('Pam');
    const id = await follow(zen, await list(zen, [pam]));
    ahead += 70_000;
    let paused = false;
    const vocab = { ...t.deps.vocab, get: async () => {
      if (!paused) await ok(t.patch(`/v0/me/monitors/${id}`, { paused: (paused = true) }, zen.auth));
      return t.deps.vocab.get();
    } };
    await runDue(server({ vocab }));
    expect(paused).toBe(true);
    expect((await t.owner`select answer, completed_at from monitor where id = ${id}`)[0]).toEqual({ answer: 'waiting', completed_at: null });
  });

  it('keeps read and unread apart from how far the server is, event by event and in pages', async () => {
    const people = [await person('Q1'), await person('Q2'), await person('Q3')];
    const id = await follow(zen, await list(zen, people));
    await pass();
    for (const p of people) await job(p, { valid_to: '2024-09-09' });
    await pass();
    const first = await events(zen, id, '?limit=2');
    expect(first.events).toHaveLength(2);
    const second = await events(zen, id, `?limit=2&cursor=${first.next}`);
    expect([second.events.length, second.next]).toEqual([1, null]);
    const ids = [...first.events, ...second.events].map((e: any) => e.id);
    expect(new Set(ids).size).toBe(3);

    expect((await ok(t.post(`/v0/me/monitors/${id}/read`, { events: ids.slice(0, 2) }, zen.auth))).unread).toBe(1);
    await pass();
    expect((await events(zen, id, '?unread=true')).events.map((e: any) => e.id)).toEqual([ids[2]]);
    expect((await ok(t.post(`/v0/me/monitors/${id}/read`, { events: [ids[0]], read: false }, zen.auth))).unread).toBe(2);
    expect((await t.get(`/v0/me/monitors/${id}/events?cursor=x`, zen.auth)).status).toBe(400);
  });

  it('gives the same monitor for the same question, and says what it cannot follow', async () => {
    const l = await list(zen, [await person('Rex')]);
    const id = await follow(zen, l);
    expect(await ok(t.post('/v0/me/monitors', { question: question(l, { during: { to: null, from: '2020-01-01' } }) }, zen.auth))).toMatchObject({ id });
    const refused = async (q: unknown) => {
      const r = await t.post('/v0/me/monitors', { question: q }, zen.auth);
      return [r.status, r.body.details?.[0]?.message ?? r.body.message];
    };
    expect(await refused(question(l, { during: { from: 'today-7d' } }))).toEqual([400, expect.stringContaining('a date that moves')]);
    expect(await refused(question(l, { during: {} }))).toEqual([400, expect.stringContaining('say which dates count')]);
    expect(await refused(question(l, { during: undefined }))).toEqual([400, expect.stringContaining('say which dates count')]);
    expect(await refused(question(l, { event: 'updated' }))).toEqual([400, expect.stringContaining('only started and ended')]);
    expect(await refused(question(l, { since: '2024-01-01' }))).toEqual([400, expect.stringContaining('keeps track')]);
    expect(await refused(question(l, { network: { from: acme, predicates: ['worked_at'] } }))).toEqual([400, expect.stringContaining('only a list')]);
    expect(await refused(question(l, { predicate: 'nonsense' }))).toEqual([400, expect.stringContaining('nonsense')]);
    expect(await refused(question(acme))).toEqual([400, 'Choose a list.']);
    expect(await refused({ op: 'path' })).toEqual([400, expect.stringContaining('only a monitor')]);
    expect((await refused('op=monitor'))[0]).toBe(400);
    expect((await refused(question('local:list:none')))[0]).toBe(404);
  });

  it('runs by itself in the server, and stops when it is told to', async () => {
    const sol = await person('Sol');
    const id = await follow(zen, await list(zen, [sol]));
    const stop = watchMonitors({ db: t.db, vocab: t.deps.vocab }, 50);
    const answer = async () => (await t.owner`select answer from monitor where id = ${id}`)[0]!.answer;
    for (let i = 0; i < 100 && (await answer()) === 'waiting'; i++) await new Promise((r) => setTimeout(r, 50));
    expect(await answer()).toBe('complete');
    await stop();
    await t.owner`update monitor set next_at = now() - interval '1 minute', leased_until = null, answer = 'waiting' where id = ${id}`;
    await new Promise((r) => setTimeout(r, 200));
    expect(await answer()).toBe('waiting');
  });
});
