/** fixtures/graph-quality: can an answer be trusted? People, dates, sources, and who may see what. */
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { upstreamDeps } from '../src/routes/upstreams.js';
import { settler } from '../src/upstream/send.js';
import { watchUpstreams } from '../src/upstream/upstreams.js';
import { createTestDb, DB_NAME } from './global-setup.js';
import { failedIn, load, Player, save, type Result, type Scenario } from './graph-quality.js';
import { ADMIN, nameClaim, setupApp } from './helpers.js';

const admin = { authorization: `Bearer ${ADMIN}` };
const known = load<Record<string, { fails: string[] }>>('known-failures.json');
const results: Result[] = [];
afterAll(() => save('api', results));

/** A failure that is on record passes only while it fails in exactly that way. */
async function check(player: Player, s: Scenario) {
  const plays = [await player.play(s, 'as written'), await player.play(s, 'reversed')];
  const failed = failedIn(plays);
  results.push({ id: s.id, category: s.category, title: s.title, failed, plays });
  const saw = plays.map((p) => [p.order, p.outcomes.filter((o) => o.held === false)]);
  expect(failed, `${s.why}\n${JSON.stringify(saw, null, 1)}`).toEqual(known[s.id]?.fails ?? []);
}

const one = setupApp({ urls: createTestDb(`${DB_NAME}_quality`), env: 'prod' });
describe('one graph', () => {
  const player = new Player({ graph: one });
  beforeAll(async () => {
    expect((await one.post('/v0/admin/template', { id: 'books' }, admin)).status).toBe(200);
  });
  for (const file of ['identity', 'time', 'evidence', 'freshness', 'access', 'queries']) {
    it.each(load<{ scenarios: Scenario[] }>(`${file}.json`).scenarios)('$id $title', (s) => check(player, s));
  }
});

const origins: string[] = [];
const pub = setupApp({ urls: createTestDb(`${DB_NAME}_quality_public`), env: 'prod', config: { name: 'Open Graph', origins } });
const firm = setupApp({ urls: createTestDb(`${DB_NAME}_quality_firm`), env: 'dev', config: { name: 'Firm', access: 'private' } });
describe('a public graph and the copy a firm keeps', () => {
  const given: Record<string, string> = {};
  let stop: () => Promise<void> = async () => {};
  let marks = 0;
  const server = serve({ fetch: pub.app.fetch, port: 0 });
  let boss: Record<string, string>;
  const until = async (what: string, ok: () => Promise<boolean>) => {
    for (const end = Date.now() + 15_000; !(await ok()); await new Promise((r) => setTimeout(r, 40))) if (Date.now() > end) throw new Error(`waited in vain for ${what}`);
  };
  const player = new Player({ public: pub, firm }, given, async () => {
    const mark = `rbx:company:mark-${++marks}`;
    await pub.write('public/marks', [nameClaim(mark, mark)]);
    await until(mark, async () => (await firm.get(`/v0/entities/${mark}`, boss)).body.name === mark);
  });

  beforeAll(async () => {
    const address = `http://localhost:${(server.address() as AddressInfo).port}`;
    origins.push(address);
    const account = async (on: typeof pub, id: string, role: string) => ({ authorization: `Bearer ${(await on.post('/v0/admin/users', { id, name: id, role }, admin)).body.token}` });
    boss = await account(firm, 'boss', 'owner');
    const key = (await pub.post('/v0/me/apps', { name: 'Partner', edits: 'suggest' }, await account(pub, 'partner', 'member'))).body.key;
    given.upstream = (await firm.post('/v0/upstreams', { address }, boss)).body.id;
    const deps = upstreamDeps(firm.deps);
    const quiet = () => {};
    stop = watchUpstreams(deps, quiet, { everyMs: 50, heard: settler(deps, quiet, { quietMs: 0, busyMs: 0 }) });
    await until('the copy', async () => (await firm.get('/v0/upstreams', boss)).body.upstreams[0]?.state === 'live');
    expect((await firm.put(`/v0/upstreams/${given.upstream}/key`, { key }, boss)).body.sends).toBe('suggest');
  });
  afterAll(async () => {
    await stop();
    (server as unknown as { closeAllConnections(): void }).closeAllConnections();
    server.close();
  });
  it.each(load<{ scenarios: Scenario[] }>('copies.json').scenarios)('$id $title', (s) => check(player, s));
});

it('no failure is on record for a scenario that is gone', () => {
  const here = new Set([...results.map((r) => r.id), ...load<{ scenarios: { id: string }[] }>('identity-records.json').scenarios.map((s) => s.id)]);
  expect(Object.keys(known).filter((id) => !here.has(id))).toEqual([]);
});
