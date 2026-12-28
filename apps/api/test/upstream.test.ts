/** CONTRACTS §28 with two servers: a public graph, and a firm's that keeps a live copy of it. */
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { upstreamDeps } from '../src/routes/upstreams.js';
import { watchUpstreams } from '../src/upstream/upstreams.js';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, nameClaim, setupApp } from './helpers.js';

const origins: string[] = [];
const pub = setupApp({ urls: createTestDb(`${DB_NAME}_up_public`), env: 'prod', config: { name: 'Open Graph', origins } });
const firm = setupApp({ urls: createTestDb(`${DB_NAME}_up_firm`), env: 'dev', config: { name: 'Firm', access: 'private' } });
const admin = { authorization: `Bearer ${ADMIN}` };
type Head = Record<string, string>;
const at = {} as { owner: Head; editor: Head; member: Head; steward: Head };
const there = {} as { owner: Head; member: Head };
let address = '';
let upstream: any;
let stop: () => Promise<void> = async () => {};
const problems: unknown[] = [];
const start = () => {
  stop = watchUpstreams(upstreamDeps(firm.deps), (l) => problems.push(l), { everyMs: 50 });
};

const server = serve({ fetch: pub.app.fetch, port: 0 });
afterAll(async () => {
  await stop();
  (server as unknown as { closeAllConnections(): void }).closeAllConnections();
  server.close();
});

const c = (n: string) => `rbx:company:${n}`;
const p = (n: string) => `rbx:person:${n}`;
const fact = (subject: string, predicate: string, value: unknown, more: object = {}) => ({ subject: { id: subject }, predicate, value, source_ref: 'test', ...more });
const page = async (id: string, who: Head = at.owner) => (await firm.get(`/v0/entities/${id}`, who)).body;
const said = (view: any, predicate: string) => (view.facts ?? []).filter((f: any) => f.predicate === predicate).map((f: any) => f.object?.id ?? f.value);

async function until<T>(what: () => Promise<T>, ok: (v: T) => boolean, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; ; ) {
    const v = await what();
    if (ok(v) || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
}
const live = () => until(async () => (await firm.get('/v0/upstreams', at.owner)).body.upstreams[0], (u) => u?.state === 'live');

beforeAll(async () => {
  address = `http://localhost:${(server.address() as AddressInfo).port}`;
  origins.push(address);
  for (const id of ['owner', 'steward', 'editor', 'member'] as const) at[id] = { authorization: `Bearer ${(await firm.post('/v0/admin/users', { id, name: id, role: id }, admin)).body.token}` };
  for (const id of ['owner', 'member'] as const) there[id] = { authorization: `Bearer ${(await pub.post('/v0/admin/users', { id: `firm_${id}`, name: id, role: id }, admin)).body.token}` };
  await pub.write('public/test', [
    nameClaim(c('acme'), 'Acme'), fact(c('acme'), 'domain', 'acme.com'), fact(c('acme'), 'description', 'Makes anvils', { evidence: [{ url: 'https://news.example/acme', quote: 'anvils' }] }),
    nameClaim(c('beta'), 'Beta'), nameClaim(c('beta-labs'), 'Beta Labs'), nameClaim(p('ana'), 'Ana'), nameClaim(p('bo'), 'Bo'),
    fact(p('ana'), 'worked_at', { title: 'CEO' }, { object: { id: c('acme') }, valid_from: '2020-01-01' }),
    fact(p('bo'), 'worked_at', { title: 'CTO' }, { object: { id: c('beta-labs') } }),
  ]);
  // The firm knew Acme before, from a bot of its own, and privately.
  await firm.write('public/yc', [nameClaim(c('ycacme'), 'Acme Inc'), fact(c('ycacme'), 'domain', 'acme.com'), fact(c('ycacme'), 'yc_batch', 'W20')]);
});

describe('following', () => {
  it('is for owners, and only of a public graph that proves who it is', async () => {
    expect((await firm.post('/v0/upstreams', { address }, at.steward)).status).toBe(403);
    expect((await firm.post('/v0/upstreams', { address: 'http://localhost:1' }, at.owner)).body.details[0].message).toMatch(/Nothing answers/);
    origins.length = 0;
    expect((await firm.post('/v0/upstreams', { address }, at.owner)).body.details[0].message).toMatch(/REBOX_ORIGINS/);
    origins.push(address);
    const r = await firm.post('/v0/upstreams', { address: `${address}/e/whatever` }, at.owner);
    expect(r).toMatchObject({ status: 201, body: { name: 'Open Graph', address, layer: 'public/open-graph', state: 'copying' } });
    upstream = r.body;
    expect((await firm.post('/v0/upstreams', { address }, at.owner)).status).toBe(409);
  });

  it('copies everything, with where it came from', async () => {
    start();
    expect(await live()).toMatchObject({ state: 'live', error: null });
    const ana = await page(p('ana'), at.member);
    expect(ana).toMatchObject({ name: 'Ana' });
    expect(said(ana, 'worked_at')).toEqual([c('acme')]);
    const about = (await page(c('acme'))).facts.find((f: any) => f.predicate === 'description');
    expect(about).toMatchObject({ value: 'Makes anvils', layer: 'public/open-graph' });
    expect(about.evidence.map((e: any) => e.url)).toEqual([`${address}/e/${encodeURIComponent(c('acme'))}`, 'https://news.example/acme']);
  });

  it('joins what was here under the same website', async () => {
    const acme = await page(c('acme'));
    expect(acme.merged_from).toEqual([c('ycacme')]);
    expect(said(acme, 'yc_batch')).toEqual(['W20']);
    expect(said(acme, 'name')).toEqual(['Acme']);
  });

  it('lets the firm say more, on top and in private', async () => {
    await firm.post('/v0/me/claims', { layer: 'firm/crm', claims: [fact(c('acme'), 'description', 'Raising soon')] }, at.editor);
    expect(said(await page(c('acme'), at.editor), 'description')).toEqual(['Raising soon']);
    expect(said(await page(c('acme'), at.member), 'description')).toEqual(['Makes anvils']);
  });

  it('follows a new fact, a correction and a withdrawal', async () => {
    await pub.write('public/test', [fact(c('acme'), 'description', 'Makes rockets'), nameClaim(c('new'), 'Newco'), fact(p('ana'), 'headline', 'CEO of Acme')]);
    expect(said(await until(() => page(c('acme'), at.member), (v) => said(v, 'description')[0] === 'Makes rockets'), 'description')).toEqual(['Makes rockets']);
    expect((await until(() => page(c('new')), (v) => v.name)).name).toBe('Newco');
    await pub.write('public/test', [fact(p('ana'), 'headline', 'CEO of Acme', { retract: true })]);
    expect(said(await until(() => page(p('ana')), (v) => !said(v, 'headline').length), 'headline')).toEqual([]);
    expect(said(await page(c('acme'), at.editor), 'description')).toEqual(['Raising soon']);
  });

  it('lets a bot here take back only its own word, and a person hide what the copy says', async () => {
    const size = (value: number, more = {}) => fact(c('beta'), 'headcount', value, more);
    const here = await firm.worker('public/yc', { name: 'yc' });
    const second = await pub.worker('public/other', { name: 'other' });
    const seen = async (who?: Head) => said(await page(c('beta'), who), 'headcount');
    await pub.write('public/test', [size(10)]);
    await pub.write('public/other', [size(12)], { worker: second });
    await until(() => seen(), (v) => v[0] === 12);
    // A bot of the firm, trusted more than the copy, says otherwise and takes it back.
    await firm.owner`update worker set trust = 0.99 where id = ${here}`;
    await firm.write('public/yc', [size(99)], { worker: here });
    expect(await seen()).toEqual([99]);
    await firm.write('public/yc', [size(99, { retract: true })], { worker: here });
    expect(await seen()).toEqual([12]);
    // One of the two sources there takes its word back, and the copy says what the other says.
    await pub.write('public/other', [size(12, { retract: true })], { worker: second });
    expect(await until(() => seen(), (v) => v[0] === 10)).toEqual([10]);
    // Somebody at the firm says that it is wrong: hidden for those who can see that, and only for them.
    await firm.post('/v0/me/claims', { layer: 'firm/crm', claims: [size(10, { retract: true })] }, at.editor);
    expect([await seen(at.editor), await seen(at.member)]).toEqual([[], [10]]);
    // A person there removes it: gone from the copy too.
    expect((await pub.post('/v0/edits', { changes: [{ op: 'remove', subject: { id: c('beta') }, predicate: 'headcount' }] }, there.owner)).body).toMatchObject({ published: true });
    expect(await until(() => seen(at.member), (v) => !v.length)).toEqual([]);
  });

  it('follows a merge and a split, and leaves the ones made here alone', async () => {
    await pub.post('/v0/admin/merge', { from: c('beta-labs'), into: c('beta') }, admin);
    await until(() => page(c('beta')), (v) => v.merged_from?.length);
    expect(said(await page(p('bo')), 'worked_at')).toEqual([c('beta')]);
    // A bot there goes on writing under the id that was merged away.
    await pub.write('public/test', [fact(c('beta-labs'), 'description', 'Still Labs')]);
    expect(said(await until(() => page(c('beta')), (v) => said(v, 'description').length > 0), 'description')).toEqual(['Still Labs']);
    await pub.write('public/test', [fact(c('beta-labs'), 'description', 'Still Labs', { retract: true })]);
    expect(said(await until(() => page(c('beta')), (v) => !said(v, 'description').length), 'description')).toEqual([]);
    await pub.post('/v0/admin/split', { id: c('beta-labs') }, admin);
    await until(() => page(c('beta')), (v) => !v.merged_from?.length);
    expect(said(await page(p('bo')), 'worked_at')).toEqual([c('beta-labs')]);
    // A steward here merged two that are apart there.
    await firm.post('/v0/admin/merge', { from: c('beta-labs'), into: c('beta') }, at.steward);
    await pub.write('public/test', [fact(c('beta-labs'), 'description', 'Labs')]);
    await until(() => page(c('beta')), (v) => said(v, 'description').length > 0);
    expect((await page(c('beta'))).merged_from).toEqual([c('beta-labs')]);
    // One joined by website and taken apart here is not joined again.
    await firm.post('/v0/admin/split', { id: c('ycacme') }, at.steward);
    await pub.write('public/test', [fact(c('acme'), 'description', 'Makes anvils again')]);
    await until(() => page(c('acme'), at.member), (v) => said(v, 'description')[0] === 'Makes anvils again');
    expect((await page(c('acme'))).merged_from).toEqual([]);
  });

  it('follows a takedown, and keeps what the firm itself has said', async () => {
    await firm.post('/v0/me/claims', { layer: 'firm/crm', claims: [fact(p('bo'), 'headline', 'Met in May')] }, at.editor);
    for (const id of [p('ana'), p('bo')]) expect((await pub.post(`/v0/entities/${id}/remove`, { reason: 'asked' }, there.owner)).status).toBe(200);
    expect((await until(() => firm.get(`/v0/entities/${p('ana')}`, at.owner), (r) => r.status === 404)).status).toBe(404);
    const bo = await until(() => page(p('bo'), at.editor), (v) => v.name === null);
    expect(bo).toMatchObject({ name: null });
    expect(bo.facts.map((f: any) => f.value)).toEqual(['Met in May']);
    expect((await page(p('bo'), at.member)).facts).toEqual([]);
  });

  it('keeps out what was taken down here', async () => {
    await firm.post(`/v0/entities/${c('new')}/remove`, { reason: 'asked' }, at.owner);
    await pub.write('public/test', [fact(c('new'), 'description', 'Back?'), nameClaim(c('later'), 'Later')]);
    await until(() => page(c('later')), (v) => v.name);
    expect((await firm.get(`/v0/entities/${c('new')}`, at.owner)).status).toBe(404);
  });

  it('learns a field that is added there, and leaves out one that has another shape here', async () => {
    const add = (id: string, meta: object) => ({ predicates: [{ id, subject_kinds: ['company'], cardinality: 'one', meta }] });
    await firm.post('/v0/admin/predicates', add('size', { value_type: 'int', label: 'Size' }), admin);
    await pub.post('/v0/admin/predicates', add('size', { value_type: 'text' }), admin);
    await pub.post('/v0/admin/predicates', add('mascot', { label: 'Mascot' }), admin);
    await pub.write('public/test', [fact(c('acme'), 'size', 'big'), fact(c('acme'), 'mascot', 'Coyote')]);
    const acme = await until(() => page(c('acme')), (v) => said(v, 'mascot').length > 0);
    expect((await firm.get('/v0/predicates', at.owner)).body.find((x: any) => x.id === 'milestone').meta.timeline).toBe(true);
    expect([said(acme, 'mascot'), said(acme, 'size')]).toEqual([['Coyote'], []]);
    expect((await live()).skipped).toEqual([{ id: 'size', why: 'is of type int here' }]);
  });

  it('goes on where it was after a stop, whatever happened meanwhile', async () => {
    await stop();
    await pub.write('public/test', [nameClaim(c('while-away'), 'While Away'), fact(c('acme'), 'description', 'Closed')]);
    start();
    expect((await until(() => page(c('while-away')), (v) => v.name)).name).toBe('While Away');
    expect(said(await page(c('acme'), at.member), 'description')).toEqual(['Closed']);
  });

  it('reads everything again when the other history starts anew', async () => {
    await stop();
    await firm.owner`update upstream set cursor = '99999999999.1'`;
    // Something the copy still has, and that went without a word.
    await firm.write('public/open-graph', [nameClaim(c('ghost'), 'Ghost')]);
    start();
    expect((await until(() => firm.get(`/v0/entities/${c('ghost')}`, at.owner), (r) => r.status === 404)).status).toBe(404);
    expect((await live()).state).toBe('live');
    expect((await page(c('while-away'))).name).toBe('While Away');
  });

  it('reads nothing from another graph at the same address', async () => {
    await stop();
    const [was] = await firm.owner`select server_key from upstream`;
    await firm.owner`update upstream set server_key = 'other'`;
    start();
    const u: any = await until(async () => (await firm.get('/v0/upstreams', at.owner)).body.upstreams[0], (v) => v.state === 'stuck');
    expect(u.error).toMatch(/Another graph answers/);
    expect((await firm.get('/v0/upstreams', at.member)).body.upstreams[0]).not.toHaveProperty('error');
    await stop();
    await firm.owner`update upstream set server_key = ${was!.server_key}`;
    start();
    await live();
  });

  it('can be ended: the copy goes, and what the firm said stays', async () => {
    expect((await firm.del(`/v0/upstreams/${upstream.id}`, at.owner)).status).toBe(200);
    await until(async () => (await firm.get('/v0/upstreams', at.owner)).body.upstreams.length, (n) => n === 0);
    expect((await firm.get(`/v0/entities/${c('while-away')}`, at.owner)).status).toBe(404);
    expect(said(await page(c('acme'), at.editor), 'description')).toEqual(['Raising soon']);
    expect(said(await page(c('ycacme')), 'yc_batch')).toEqual(['W20']);
    const [left] = await firm.owner`select count(*)::int as n from claim where layer_id = 'public/open-graph'`;
    expect(left!.n).toBe(0);
    expect((await firm.owner`select action, actor, target from security_log where action like 'upstream%' order by id`).map((r) => ({ ...r }))).toEqual(
      ['upstream.added', 'upstream.removed'].map((action) => ({ action, actor: 'owner', target: upstream.id })),
    );
    expect(problems.filter((x: any) => x.level === 'error')).toEqual([]);
  });
});
