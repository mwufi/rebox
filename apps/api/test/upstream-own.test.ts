/**
 * docs/PROTOCOL.md, "Copy", with graphs that follow each other: each hands out only what it says itself,
 * and an entry it has no name for comes with the one another graph gave it. Alpha and Bravo follow each
 * other; Charlie follows Bravo alone, and Delta follows Charlie.
 */
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { upstreamDeps } from '../src/routes/upstreams.js';
import { watchUpstreams } from '../src/upstream/upstreams.js';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, nameClaim, setupApp } from './helpers.js';

const admin = { authorization: `Bearer ${ADMIN}` };
const problems: any[] = [];

function graph(name: string) {
  const origins: string[] = [];
  const app = setupApp({ urls: createTestDb(`${DB_NAME}_own_${name.toLowerCase()}`), env: 'dev', config: { name, origins } });
  const server = serve({ fetch: app.app.fetch, port: 0 });
  const address = `http://localhost:${(server.address() as AddressInfo).port}`;
  origins.push(address);
  let owner: Record<string, string> = {};
  let stop = async () => {};
  const g = {
    ...app,
    address,
    async begin() {
      owner = { authorization: `Bearer ${(await app.post('/v0/admin/users', { id: 'owner', name: 'owner', role: 'owner' }, admin)).body.token}` };
      g.start();
    },
    start: () => {
      stop = watchUpstreams(upstreamDeps(app.deps), (l) => problems.push(l), { everyMs: 50 });
    },
    stop: () => stop(),
    close: async () => {
      await stop();
      (server as unknown as { closeAllConnections(): void }).closeAllConnections();
      server.close();
    },
    follow: async (other: { address: string }) => {
      expect((await app.post('/v0/upstreams', { address: other.address }, owner)).status).toBe(201);
      await g.live();
    },
    live: () => until(async () => (await app.get('/v0/upstreams', owner)).body.upstreams, (us: any[]) => us.every((u) => u.state === 'live')),
    bot: (claims: unknown[]) => app.write(`public/${name.toLowerCase()}-bot`, claims),
    remove: (id: string) => app.post(`/v0/entities/${id}/remove`, { reason: 'asked' }, owner),
    /** Everything shown about one field, or null when there is no such entry. */
    async says(id: string, predicate: string): Promise<unknown[] | null> {
      const r = await app.get(`/v0/entities/${id}`, owner);
      return r.status === 200 ? (r.body.facts ?? []).filter((f: any) => f.predicate === predicate).map((f: any) => f.object?.id ?? f.value) : null;
    },
    handsOut: async (id: string) => (await app.post('/v0/copy', { ids: [id] })).body,
  };
  return g;
}
const [alpha, bravo, charlie, delta] = [graph('Alpha'), graph('Bravo'), graph('Charlie'), graph('Delta')];
const all = [alpha, bravo, charlie, delta];
afterAll(async () => {
  for (const g of all) await g.close();
});

async function until<T>(what: () => Promise<T>, ok: (v: T) => boolean, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; ; ) {
    const v = await what();
    if (ok(v) || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
}
/** Waits until it is so, and says what it was otherwise. */
const soon = async (what: () => Promise<unknown>, value: unknown) => expect(await until(what, (v) => JSON.stringify(v) === JSON.stringify(value))).toEqual(value);
const c = (n: string) => `rbx:company:${n}`;
const p = (n: string) => `rbx:person:${n}`;
const fact = (subject: string, predicate: string, value: unknown, more: object = {}) => ({ subject: { id: subject }, predicate, value, source_ref: 'test', ...more });
const worked = (who: string, where: string, more: object = {}) => fact(who, 'worked_at', { title: 'CEO' }, { object: { id: where }, ...more });

beforeAll(async () => {
  for (const g of all) await g.begin();
  await alpha.bot([nameClaim(c('acme'), 'Acme'), fact(c('acme'), 'domain', 'acme.com'), fact(c('acme'), 'description', 'Makes anvils'), fact(c('acme'), 'headcount', 5)]);
  await alpha.bot([nameClaim(c('beta'), 'Beta'), nameClaim(c('beta-labs'), 'Beta Labs')]);
  await alpha.post('/v0/admin/merge', { from: c('beta-labs'), into: c('beta') }, admin);
  await bravo.follow(alpha);
  await alpha.follow(bravo);
  await bravo.bot([nameClaim(p('ana'), 'Ana'), worked(p('ana'), c('acme'))]);
  // Its own bot knows the company under another id.
  await charlie.bot([nameClaim(c('their-acme'), 'Acme Inc'), fact(c('their-acme'), 'domain', 'acme.com'), fact(c('their-acme'), 'yc_batch', 'W20')]);
  await charlie.follow(bravo);
  await delta.follow(charlie);
}, 60_000);

describe('two graphs that follow each other', () => {
  it('both show a correction and a withdrawal by a bot of one of them', async () => {
    await soon(() => bravo.says(c('acme'), 'headcount'), [5]);
    await alpha.bot([fact(c('acme'), 'headcount', 6), fact(c('acme'), 'description', 'Makes anvils', { retract: true })]);
    for (const g of [bravo, alpha]) {
      await soon(() => g.says(c('acme'), 'headcount'), [6]);
      await soon(() => g.says(c('acme'), 'description'), []);
    }
  });

  it('hand out what they say themselves, also about an entry that came from the other', async () => {
    const said = async () => (await bravo.handsOut(c('acme'))).entries.map((e: any) => e.facts.map((f: any) => f.predicate));
    expect(await said()).toEqual([[]]);
    await bravo.bot([fact(c('acme'), 'description', 'Now in Ohio')]);
    expect(await said()).toEqual([['description']]);
    await soon(() => alpha.says(c('acme'), 'description'), ['Now in Ohio']);
    await bravo.bot([fact(c('acme'), 'description', 'Now in Ohio', { retract: true })]);
    await soon(() => alpha.says(c('acme'), 'description'), []);
    // Nothing here but what is Alpha's: that is for Alpha to hand out, the merge included.
    for (const id of [c('beta'), c('beta-labs')]) expect(await bravo.handsOut(id)).toMatchObject({ entries: [], gone: [id] });
  });

  it('do not take back from the other what it has from them', async () => {
    const [n] = await alpha.owner`select count(*)::int as n from claim where layer_id = 'public/bravo' and subject = ${c('acme')}`;
    expect(n!.n).toBe(0);
  });
});

describe('a link to an entry of a graph that is not followed', () => {
  it('comes with its name and website, so it is joined to what is known here', async () => {
    const [mention] = (await bravo.handsOut(c('acme'))).entries;
    expect(mention.known_as.map((k: any) => [k.predicate, k.value])).toEqual([['domain', 'acme.com'], ['name', 'Acme']]);
    await soon(() => charlie.says(p('ana'), 'worked_at'), [c('acme')]);
    await soon(() => charlie.says(c('acme'), 'yc_batch'), ['W20']);
    // Somebody here has a name for it, and that is the one shown.
    expect(await charlie.says(c('acme'), 'name')).toEqual(['Acme Inc']);
    expect(await charlie.says(c('acme'), 'headcount')).toEqual([]);
  });

  it('also when the link is made later, and follows a new name there', async () => {
    await alpha.bot([nameClaim(c('late'), 'Late')]);
    await soon(() => bravo.says(c('late'), 'name'), ['Late']);
    await bravo.bot([worked(p('ana'), c('late'))]);
    await soon(() => charlie.says(c('late'), 'name'), ['Late']);
    await alpha.bot([nameClaim(c('late'), 'Later')]);
    await soon(() => charlie.says(c('late'), 'name'), ['Later']);
  });

  it('has a name that is not lent on, so that no two graphs can keep it alive', async () => {
    await charlie.bot([nameClaim(p('cy'), 'Cy'), worked(p('cy'), c('late'))]);
    expect((await charlie.handsOut(c('late'))).entries).toEqual([{ id: c('late'), facts: [] }]);
    await soon(() => delta.says(p('cy'), 'worked_at'), [c('late')]);
    expect(await delta.says(c('late'), 'name')).toEqual([]);
    await charlie.bot([worked(p('cy'), c('late'), { retract: true })]);
    await soon(() => delta.says(c('late'), 'name'), null);
  });

  it('goes with the last link', async () => {
    await bravo.bot([worked(p('ana'), c('late'), { retract: true })]);
    // Charlie's own bot once linked to it, so the entry is still there, but no longer has the name.
    await soon(() => charlie.says(c('late'), 'name'), []);
    await soon(() => charlie.says(p('ana'), 'worked_at'), [c('acme')]);
  });
});

it('takes out an entry that is gone together with what was merged into it there', async () => {
  await bravo.bot([fact(c('beta-labs'), 'headcount', 7)]);
  await soon(() => charlie.says(c('beta'), 'name'), ['Beta']);
  await soon(() => charlie.says(c('beta'), 'headcount'), [7]);
  expect((await charlie.get(`/v0/entities/${c('beta-labs')}`)).status).toBe(200);
  await bravo.bot([fact(c('beta-labs'), 'headcount', 7, { retract: true })]);
  for (const id of [c('beta'), c('beta-labs')]) await soon(() => charlie.says(id, 'name'), null);
});

it('a takedown reaches the graphs that only link to the entry', async () => {
  expect((await alpha.remove(c('acme'))).status).toBe(200);
  await soon(() => bravo.says(c('acme'), 'name'), []);
  await soon(async () => (await charlie.owner`select count(*)::int as n from claim where layer_id = 'public/bravo' and subject = ${c('acme')}`)[0]!.n, 0);
});

it('a copy from before this is read again, and what was passed on goes', async () => {
  await alpha.bot([nameClaim(c('old'), 'Old')]);
  await soon(() => bravo.says(c('old'), 'name'), ['Old']);
  await charlie.stop();
  await charlie.write('public/bravo', [nameClaim(c('old'), 'Old'), fact(p('ana'), 'headline', 'Passed on')]);
  await charlie.owner`update upstream set copy_format = 1`;
  charlie.start();
  await soon(() => charlie.says(c('old'), 'name'), null);
  await soon(() => charlie.says(p('ana'), 'headline'), []);
  expect(await charlie.says(p('ana'), 'name')).toEqual(['Ana']);
  await charlie.live();
  expect((await charlie.owner`select copy_format from upstream`)[0]!.copy_format).toBe(2);
  expect(problems.filter((x) => x.level === 'error')).toEqual([]);
});
