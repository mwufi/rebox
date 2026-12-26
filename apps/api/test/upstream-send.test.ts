/** CONTRACTS §28, sending back: a firm's graph proposes chosen facts to a public one, or publishes them there. */
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { upstreamDeps } from '../src/routes/upstreams.js';
import { settler } from '../src/upstream/send.js';
import { watchUpstreams } from '../src/upstream/upstreams.js';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, nameClaim, setupApp } from './helpers.js';

const origins: string[] = [];
const pub = setupApp({ urls: createTestDb(`${DB_NAME}_send_public`), env: 'prod', config: { name: 'Open Graph', origins } });
const firm = setupApp({ urls: createTestDb(`${DB_NAME}_send_firm`), env: 'dev', config: { name: 'Firm', access: 'private' } });
const admin = { authorization: `Bearer ${ADMIN}` };
type Head = Record<string, string>;
const at = {} as { owner: Head; steward: Head; editor: Head; member: Head };
const there = {} as { owner: Head; member: Head };
const keys = {} as { suggest: string; publish: string; none: string };
let base = '';
const problems: any[] = [];

// Everything that reaches the public graph, to look for what should not have.
const heard: string[] = [];
const server = serve({
  fetch: async (req: Request) => {
    heard.push(`${req.method} ${req.url} ${req.method === 'POST' ? await req.clone().text() : ''}`);
    return pub.app.fetch(req);
  },
  port: 0,
});
let stop: () => Promise<void> = async () => {};
afterAll(async () => {
  await stop();
  (server as unknown as { closeAllConnections(): void }).closeAllConnections();
  server.close();
});

const c = (n: string) => `rbx:company:${n}`;
const p = (n: string) => `rbx:person:${n}`;
const fact = (subject: string, predicate: string, value: unknown, more: object = {}) => ({ subject: { id: subject }, predicate, value, source_ref: `test:${predicate}`, ...more });
const said = async (on: typeof pub, who: Head | undefined, id: string, predicate: string) =>
  ((await on.get(`/v0/entities/${id}`, who)).body.facts ?? []).filter((f: any) => f.predicate === predicate).map((f: any) => f.object?.id ?? f.value);
const team = (claims: object[], who = at.editor, layer = 'firm/notes') => firm.post('/v0/me/claims', { layer, claims }, who);

async function until<T>(what: () => Promise<T>, ok: (v: T) => boolean, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; ; ) {
    const v = await what();
    if (ok(v) || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
}
const offers = async (entity: string, who = at.steward) => (await firm.get(`${base}/offers?entity=${entity}`, who)).body;
const pick = (o: any, ...predicates: string[]) => o.offers.filter((x: any) => predicates.includes(x.predicate)).map((x: any) => x.key);
const send = (entity: string, chosen: string[], as: string, more: object = { note: 'We met them' }, who = at.steward) => firm.post(`${base}/send`, { entity, keys: chosen, as, ...more }, who);
const sent = async (entity: string, who = at.editor) => (await firm.get(`${base}/sent?entity=${entity}`, who)).body.sent;
const useKey = (key: string | null) => firm.put(`${base}/key`, { key }, at.owner);

beforeAll(async () => {
  const address = `http://localhost:${(server.address() as AddressInfo).port}`;
  origins.push(address);
  for (const id of ['owner', 'steward', 'editor', 'member'] as const) at[id] = { authorization: `Bearer ${(await firm.post('/v0/admin/users', { id, name: id, role: id }, admin)).body.token}` };
  for (const id of ['owner', 'member'] as const) there[id] = { authorization: `Bearer ${(await pub.post('/v0/admin/users', { id: `firm_${id}`, name: `Firm's ${id}`, role: id }, admin)).body.token}` };
  await pub.patch('/v0/settings', { writes: 'reviewed' }, there.owner);
  const made = async (who: Head, body: object) => (await pub.post('/v0/me/apps', body, who)).body.key;
  keys.suggest = await made(there.member, { name: 'Firm', edits: 'suggest' });
  keys.publish = await made(there.owner, { name: 'Firm', edits: 'publish' });
  keys.none = await made(there.owner, { name: 'Firm', reads: 'me' });
  await pub.write('public/test', [
    nameClaim(c('acme'), 'Acme'), fact(c('acme'), 'domain', 'acme.com'), fact(c('acme'), 'description', 'Makes anvils'),
    nameClaim(c('beta'), 'Beta'), nameClaim(p('ana'), 'Ana'),
    fact(p('ana'), 'worked_at', { title: 'CEO' }, { object: { id: c('acme') } }),
  ]);
  const { id } = (await firm.post('/v0/upstreams', { address }, at.owner)).body;
  base = `/v0/upstreams/${id}`;
  const deps = upstreamDeps(firm.deps);
  const log = (l: object) => problems.push(l);
  stop = watchUpstreams(deps, log, { everyMs: 50, heard: settler(deps, log, { quietMs: 0, busyMs: 0 }) });
  await until(async () => (await firm.get('/v0/upstreams', at.owner)).body.upstreams[0], (u) => u.state === 'live');
  await team([
    fact(c('acme'), 'description', 'Makes rockets now'),
    fact(p('ana'), 'worked_at', null, { object: { id: c('beta') }, valid_from: '2024-03-01' }),
    { subject: { mint: { id: 'local:company:t-stealth', kind: 'company' } }, predicate: 'name', value: 'Stealth Co', source_ref: 's' },
    fact('local:company:t-stealth', 'description', 'A quiet one'),
    fact(p('ana'), 'worked_at', { title: 'Advisor' }, { object: { id: 'local:company:t-stealth' } }),
  ]);
  await firm.post('/v0/me/claims', { layer: 'user/editor/notes', claims: [fact(c('acme'), 'description', 'EDITORSECRET')] }, at.editor);
});

describe('the key', () => {
  it('is set by an owner, checked over there, and never shown again', async () => {
    expect((await firm.put(`${base}/key`, { key: keys.suggest }, at.steward)).status).toBe(403);
    expect((await useKey(`rbxu_firm_owner_${'0'.repeat(32)}`)).body.details[0].message).toMatch(/not an app key/);
    expect((await useKey(`rbxc_${'0'.repeat(12)}_${'0'.repeat(32)}`)).body.details[0].message).toMatch(/does not know this key/);
    expect((await useKey(keys.none)).body.details[0].message).toMatch(/may not propose or publish/);
    expect((await send(c('acme'), ['x'], 'suggest')).status).toBe(409);
    const r = await useKey(keys.suggest);
    expect(r).toMatchObject({ status: 200, body: { sends: 'suggest', key: { name: "Firm's member", can: 'suggest', error: null } } });
    expect(JSON.stringify([r.body, (await firm.get('/v0/upstreams', at.owner)).body])).not.toContain('rbxc_');
    expect((await firm.get('/v0/upstreams', at.editor)).body.upstreams[0]).toMatchObject({ sends: 'suggest' });
    expect((await firm.get('/v0/upstreams', at.editor)).body.upstreams[0].key).toBeUndefined();
    expect((await firm.get('/v0/upstreams', at.member)).body.upstreams[0].sends).toBeUndefined();
  });
});

describe('what can be sent', () => {
  it('is what the caller sees here and the public graph does not say', async () => {
    const o = await offers(c('acme'));
    expect(o).toMatchObject({ entity: { id: c('acme') }, as: 'suggest', why: null });
    expect(o.offers).toEqual([expect.objectContaining({ op: 'set', predicate: 'description', value: 'Makes rockets now', layer: 'firm/notes', now: expect.objectContaining({ value: 'Makes anvils' }), why: null, waiting: false })]);
    expect((await firm.get(`${base}/offers?entity=${c('acme')}`, at.editor)).status).toBe(403);
    expect((await offers(c('beta'))).offers).toEqual([]);
  });

  it('says why a fact cannot go: the entry it links to is not there', async () => {
    const o = await offers(p('ana'));
    expect(o.offers.map((x: any) => [x.object.name, x.why]).sort()).toEqual([['Beta', null], ['Stealth Co', 'no_object']]);
    expect(await send(p('ana'), pick(o, 'worked_at'), 'suggest')).toMatchObject({ status: 409, body: { error: 'changed' } });
  });

  it('is for a person to decide, not an app or assistant', async () => {
    const app = (await firm.post('/v0/me/apps', { name: 'x', reads: 'me', edits: 'publish' }, at.owner)).body.key;
    expect((await firm.get(`${base}/offers?entity=${c('acme')}`, { authorization: `Bearer ${app}` })).status).toBe(403);
  });
});

describe('as an ordinary account there', () => {
  it('proposes only what was chosen, and hears what became of it', async () => {
    const o = await offers(c('acme'));
    expect((await send(c('acme'), pick(o, 'description'), 'suggest', {})).body.details[0].message).toMatch(/where this comes from/);
    expect((await send(c('acme'), pick(o, 'description'), 'publish')).body.error).toBe('other_role');
    const r = await send(c('acme'), pick(o, 'description'), 'suggest');
    expect(r).toMatchObject({ status: 201, body: { status: 'waiting', by: { id: 'steward' }, note: 'We met them', facts: [{ predicate: 'description', value: 'Makes rockets now' }] } });
    expect(await said(pub, undefined, c('acme'), 'description')).toEqual(['Makes anvils']);
    expect((await offers(c('acme'))).offers[0].waiting).toBe(true);
    expect((await send(c('acme'), pick(o, 'description'), 'suggest')).status).toBe(409);

    const [s] = (await pub.get('/v0/suggestions', there.owner)).body.suggestions;
    expect(s).toMatchObject({ author: { id: 'firm_member' }, note: 'We met them', changes: [{ predicate: 'description', value: 'Makes rockets now' }] });
    expect(s.changes).toHaveLength(1);
    await pub.post(`/v0/suggestions/${s.id}/accept`, {}, there.owner);
    expect((await until(() => sent(c('acme')), ([x]) => x.status !== 'waiting'))[0].status).toBe('accepted');
    await until(() => said(firm, at.member, c('acme'), 'description'), (d) => d[0] === 'Makes rockets now');
    expect((await offers(c('acme'))).offers).toEqual([]);
  });

  it('hears a no with its reason, and can take a suggestion back', async () => {
    await team([fact(c('beta'), 'description', 'Wrong idea')]);
    await send(c('beta'), pick(await offers(c('beta')), 'description'), 'suggest', { source: 'https://news.example/beta' });
    const [s] = (await pub.get('/v0/suggestions', there.owner)).body.suggestions;
    await pub.post(`/v0/suggestions/${s.id}/decline`, { reason: 'Not so' }, there.owner);
    // A no changes nothing there, so it is heard at the next sign of life.
    await pub.write('public/test', [nameClaim(c('tick'), 'Tick')]);
    expect((await until(() => sent(c('beta')), ([x]) => x.status !== 'waiting'))[0]).toMatchObject({ status: 'declined', reason: 'Not so' });
    const o = await offers(c('beta'));
    expect(o.offers[0].waiting).toBe(false);
    const { id } = (await send(c('beta'), pick(o, 'description'), 'suggest')).body;
    expect((await firm.post(`${base}/sent/${id}/withdraw`, {}, at.steward)).body.status).toBe('withdrawn');
    expect((await pub.get('/v0/suggestions', there.owner)).body.suggestions).toEqual([]);
    expect((await firm.post(`${base}/sent/${id}/withdraw`, {}, at.steward)).status).toBe(409);
  });

  it('proposes a new entry, which is the same one here once it is there', async () => {
    const id = 'local:company:t-stealth';
    const o = await offers(id);
    expect(o).toMatchObject({ page: null, why: null });
    expect((await send(id, pick(o, 'description'), 'suggest')).body.details[0].message).toMatch(/needs its name/);
    expect((await send(id, pick(o, 'name'), 'suggest')).status).toBe(201);
    const [s] = (await pub.get('/v0/suggestions', there.owner)).body.suggestions;
    const made = (await pub.post(`/v0/suggestions/${s.id}/accept`, {}, there.owner)).body.entities.e;
    await until(async () => (await firm.get(`/v0/entities/${id}`, at.editor)).body.redirect, (x) => x === made);
    expect(await said(firm, at.editor, made, 'description')).toEqual(['A quiet one']);
    expect(await said(firm, at.member, made, 'description')).toEqual([]);
    expect(await said(pub, undefined, made, 'description')).toEqual([]);
    // What was not chosen can still be, and the link to it now too.
    expect((await offers(made)).offers.map((x: any) => x.predicate)).toEqual(['description']);
    expect((await offers(p('ana'))).offers.map((x: any) => x.why)).toEqual([null, null]);
    expect((await sent(made))[0]).toMatchObject({ status: 'accepted', page: expect.stringContaining(encodeURIComponent(made)) });
  });
});

describe('as an admin there', () => {
  it('publishes at once: new facts, links, and what is wrong', async () => {
    expect((await useKey(keys.publish)).body).toMatchObject({ sends: 'publish', key: { name: "Firm's owner" } });
    const ana = await offers(p('ana'));
    expect(ana.as).toBe('publish');
    const beta = ana.offers.find((x: any) => x.object.name === 'Beta');
    expect((await send(p('ana'), [beta.key], 'publish', {})).body).toMatchObject({ status: 'published' });
    expect((await said(pub, undefined, p('ana'), 'worked_at')).sort()).toEqual([c('acme'), c('beta')]);

    await team([fact(p('ana'), 'worked_at', { title: 'CEO' }, { object: { id: c('acme') }, retract: true })]);
    const wrong = (await offers(p('ana'))).offers.filter((x: any) => x.op === 'remove');
    expect(wrong).toEqual([expect.objectContaining({ predicate: 'worked_at', object: expect.objectContaining({ name: 'Acme' }) })]);
    expect((await send(p('ana'), [wrong[0].key], 'publish', {})).status).toBe(201);
    expect(await said(pub, undefined, p('ana'), 'worked_at')).toEqual([c('beta')]);
    await until(async () => (await offers(p('ana'))).offers.filter((x: any) => x.op === 'remove').length, (n) => n === 0);
    expect((await offers(p('ana'))).offers.filter((x: any) => x.op === 'remove')).toEqual([]);
  });

  it('joins an entry the public graph has already, instead of adding it twice', async () => {
    const id = 'local:company:t-acme';
    await team([{ subject: { mint: { id, kind: 'company' } }, predicate: 'name', value: 'Acme (ours)', source_ref: 'a' }, fact(id, 'domain', 'acme.com')]);
    const o = await offers(id);
    const r = await send(id, pick(o, 'name', 'domain'), 'publish', {});
    expect(r).toMatchObject({ status: 409, body: { error: 'exists', message: expect.stringContaining('one entry here now') } });
    expect((await firm.get(`/v0/entities/${id}`, at.editor)).body.redirect).toBe(c('acme'));
    expect((await sent(c('acme'))).filter((x: any) => x.status === 'sending')).toEqual([]);
  });

  it('says so when the key has ended', async () => {
    const [app] = (await pub.get('/v0/me/apps', there.owner)).body.filter((a: any) => a.edits === 'publish');
    await pub.del(`/v0/me/apps/${app.id}`, there.owner);
    const o = await offers(c('beta'));
    expect((await send(c('beta'), pick(o, 'description'), 'publish')).status).toBe(400);
    expect((await firm.get('/v0/upstreams', at.owner)).body.upstreams[0]).toMatchObject({ sends: null, key: { error: expect.any(String) } });
    expect((await useKey(null)).body.key).toBeNull();
  });
});

it('nothing else ever left', async () => {
  const all = heard.join('\n');
  for (const word of ['EDITORSECRET', 'A quiet one', 'steward', 'editor', 'Firm"', 't-stealth']) expect(all).not.toContain(word);
  expect(problems.filter((x) => x.level === 'error')).toEqual([]);
  expect((await firm.owner`select action, detail from security_log where action = 'upstream.sent' order by id`).map((r) => r.detail.as)).toEqual(['suggest', 'suggest', 'suggest', 'suggest', 'publish', 'publish']);
  // An entry that is taken down here takes what was sent about it along.
  expect((await firm.post(`/v0/entities/${c('beta')}/remove`, { reason: 'asked' }, at.owner)).status).toBe(200);
  const [left] = await firm.owner`select count(*)::int as n from upstream_sent where ${c('beta')} = any(entities)`;
  expect(left!.n).toBe(0);
});
