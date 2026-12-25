/**
 * Checks read times on the graph scripts/scale-graph.ts makes against the targets in docs/SCALE.md,
 * through the API's own code as rebox_app. Exits 1 when a page is over its target.
 *
 *   DATABASE_URL=postgres://rebox_app:...@host/db SCALE_EDITOR_TOKEN=... \
 *     pnpm --filter @rebox/api scale [--n 40] [--only text]
 */
import postgres from 'postgres';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDb } from '../src/db.js';
import { createVocabCache } from '../src/vocab.js';
import { createWriter } from '../src/writer.js';
import { companyName, EDITOR_PIPELINE, personIds, personName } from './scale-graph.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const token = process.env.SCALE_EDITOR_TOKEN;
const option = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const RUNS = Number(option('--n') ?? 40);
const only = option('--only');
/** Time to spend on one page, so a slow one does not hold up the rest. */
const BUDGET_MS = 3_000;
/** p95 in milliseconds. */
const TARGET = { entity: 100, search: 150, table: 200, board: 200 } as const;

const db = createDb(url, { max: 4 });
const vocab = createVocabCache(db);
const app = createApp({ config: loadConfig({ DATABASE_URL: url, REBOX_ENV: 'dev' }), db, vocab, writer: createWriter(db, vocab), log: () => {} });

interface Page {
  type: keyof typeof TARGET;
  name: string;
  path: string | ((run: number) => string);
  body?: unknown;
  /** Left out: read by a visitor and by the Editor. */
  as?: 'visitor' | 'editor';
}

async function request(page: Page, run: number, editor: boolean) {
  const start = performance.now();
  const res = await app.request(typeof page.path === 'function' ? page.path(run) : page.path, {
    method: page.body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(editor ? { authorization: `Bearer ${token}` } : {}) },
    ...(page.body ? { body: JSON.stringify(page.body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${page.name}: ${res.status} ${text.slice(0, 300)}`);
  return { ms: performance.now() - start, text };
}

const enc = encodeURIComponent;

async function pages(): Promise<Page[]> {
  const sql = postgres(url!, { max: 1 });
  const [size] = await sql<{ n: number }[]>`
    select sum(entities)::int as n from (select set_config('app.visible_layers', '{public/scale}', false)) v, entity_count where kind = 'person'`;
  // Merged people are no longer counted.
  const people = Math.round(size!.n / 0.9 / 1000) * 1000;
  const typical = Array.from({ length: RUNS + 8 }, (_, i) => 1000 + ((i * 7919) % Math.floor(people / 3)));
  const merged = typical.map((_, i) => people - i * 13);
  const ids = await personIds(sql, [1, 2, 3, Math.floor(people * 0.4), ...typical, ...merged]);
  await sql.end();
  const [star, second, follower, small] = ids as [string, string, string, string];
  const one = (from: number) => (run: number) => `/v0/entities/${enc(ids[4 + from + run]!)}`;
  const search = (q: string): Page => ({ type: 'search', name: `"${q}"`, path: `/v0/search?q=${enc(q)}&limit=10` });
  const columns = [{ predicate: 'x_handle' }, { predicate: 'worked_at' }, { predicate: 'follows', dir: 'in' }];
  const table = (name: string, more: object, as?: Page['as']): Page => ({ type: 'table', name, path: '/v0/query', body: { find: 'person', where: [], limit: 50, columns, count: true, ...more }, as });
  const byName = { sort: { predicate: 'name', order: 'asc' } };
  const list: Page[] = [
    { type: 'entity', name: 'a person', path: one(0) },
    { type: 'entity', name: 'a person who was merged', path: one(typical.length) },
    { type: 'entity', name: `${(people / 10).toLocaleString('en')} followers`, path: `/v0/entities/${enc(star)}` },
    { type: 'entity', name: `follows ${(people / 10).toLocaleString('en')}`, path: `/v0/entities/${enc(follower)}` },
    { type: 'entity', name: 'one page of followers', path: `/v0/entities/${enc(star)}/edges?dir=in&predicate=follows&limit=50` },
    { type: 'entity', name: 'a timeline', path: (run) => `${one(0)(run)}/timeline` },
    search(personName(4321)),
    search('john smith'),
    search('smith'),
    search('dan'),
    search('jonh smiht'),
    search('zzyzx nobody'),
    search(companyName(77)),
    table('everyone, by name', byName),
    table('everyone, by name, Z first', { sort: { predicate: 'name', order: 'desc' } }),
    table('everyone, by id', {}),
    table('name contains smith', { ...byName, where: [{ name: 'smith' }] }),
    table('follows a small account', { ...byName, where: [{ edge: { predicate: 'follows', to: small } }] }),
    table(`follows an account with ${(people / 10).toLocaleString('en')} followers`, { ...byName, where: [{ edge: { predicate: 'follows', to: star } }] }),
    table('follows two such accounts', { ...byName, where: [{ edge: { predicate: 'follows', to: star } }, { edge: { predicate: 'follows', to: second } }] }),
    { type: 'table', name: 'every company, biggest first', path: '/v0/query', body: { find: 'company', where: [], limit: 50, columns: [{ predicate: 'domain' }, { predicate: 'headcount' }, { predicate: 'worked_at', dir: 'in' }], count: true, sort: { predicate: 'headcount', order: 'desc' } } },
  ];
  if (token) {
    const space = (await (await app.request('/v0/crm/team', { headers: { authorization: `Bearer ${token}` } })).json()) as { pipelines: { id: string; name: string }[] };
    const board = space.pipelines.find((p) => p.name === EDITOR_PIPELINE)!;
    list.push(
      table('the Team\'s contacts, by name', { ...byName, where: [{ crm: { space: 'team', tracked: true } }] }, 'editor'),
      { type: 'board', name: 'pipeline of 500 cards', path: `/v0/crm/team/pipelines/${board.id}/cards`, as: 'editor' },
    );
  }
  return list;
}

const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]!;

console.log('| Page | Case | Read by | p50 ms | p95 ms | Target | |\n| --- | --- | --- | ---: | ---: | ---: | --- |');
let over = 0;
for (const page of await pages()) {
  if (only && !`${page.type} ${page.name}`.includes(only)) continue;
  for (const reader of ['visitor', 'editor'] as const) {
    if ((page.as && page.as !== reader) || (reader === 'editor' && !token)) continue;
    const editor = reader === 'editor';
    let first = 0;
    for (let i = 0; i < 8 && first < 500; i++) first = (await request(page, i, editor)).ms;
    const runs = Math.max(3, Math.min(RUNS, Math.ceil(BUDGET_MS / first)));
    const times: number[] = [];
    for (let i = 0; i < runs; i++) times.push((await request(page, 8 + (i % RUNS), editor)).ms);
    times.sort((a, b) => a - b);
    const p95 = quantile(times, 0.95);
    if (p95 > TARGET[page.type]) over += 1;
    console.log(`| ${page.type} | ${page.name} | ${reader} | ${quantile(times, 0.5).toFixed(1)} | ${p95.toFixed(1)} | ${TARGET[page.type]} | ${p95 > TARGET[page.type] ? 'over' : 'ok'} |`);
  }
}
await db.close();
if (over) {
  console.log(`\n${over} over target`);
  process.exitCode = 1;
}
