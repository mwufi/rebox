/**
 * Fills an empty database with a made-up graph for scripts/scale.ts (docs/SCALE.md):
 *   per 1,000,000 people: 50,000 companies, 10,000,000 links, 100,000 merges, an account with 100,000
 *   followers, one that follows 100,000, and a team of one Editor with 10,000 private contacts and a
 *   pipeline of 500 cards.
 *
 *   OWNER_DATABASE_URL=postgres://postgres@host/db DATABASE_URL=postgres://rebox_app:...@host/db \
 *     pnpm --filter @rebox/api scale:graph [--people 1000000] [--connections 4]
 */
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDb } from '../src/db.js';
import { createVocabCache } from '../src/vocab.js';
import { createWriter } from '../src/writer.js';

type Sql = postgres.Sql;
/** A connection or a transaction. */
type Query = postgres.ISql;

export const LAYER = 'public/scale';
export const EDITOR = 'scale_editor';
export const EDITOR_PIPELINE = 'Scale board';
const WORKER = 'scale-spider-000001';
const CONTACTS = 10_000;
const CARDS = 500;

const FIRST = 'James Mary Robert Patricia John Jennifer Michael Linda David Elizabeth William Barbara Richard Susan Joseph Jessica Thomas Sarah Charles Karen Daniel Lisa Matthew Nancy Anthony Betty Mark Margaret Donald Sandra Steven Ashley Paul Kimberly Andrew Emily Joshua Donna Kenneth Michelle Wei Ana Sofia Mateo Lucas Priya Arjun Yuki Hiro Chen Li Fatima Omar Aisha Ivan Olga Pierre Chloé Hans Greta Marco Giulia Kofi Ama Diego Camila Noah Olivia Liam Emma Zoë Max Ethan Grace Ravi Anika Jin Mina Tariq Leila Sven Astrid'.split(' ');
const COMMON = 'Smith Johnson Williams Brown Jones Garcia Miller Davis Rodriguez Martinez Hernandez Lopez Gonzalez Wilson Anderson Thomas Taylor Moore Jackson Martin Lee Perez Thompson White Harris Sanchez Clark Ramirez Lewis Robinson Walker Young Allen King Wright Scott Torres Nguyen Hill Flores'.split(' ');
const START = 'Al Ber Cor Dan El Fen Gar Hal Is Jor Kal Lin Mor Nor Ol Pet Quin Ros San Tor Ul Van Wes Xan Yar Zel Bran Cres Dor Esk'.split(' ');
const MIDDLE = 'a be co di en fa go hi in ja ko lu mi no or pa ri sa te ur'.split(' ');
const END = 'berg son man ley ton ford ski ova escu idis sen wood field well dale stein mann ez ini ault quist worth by ham more'.split(' ');
const at = <T>(list: readonly T[], n: number) => list[Math.floor(n) % list.length]!;

/** 4 in 10 people share one of 40 common surnames, so "smith" matches 10,000 of a million. */
export function personName(n: number): string {
  const last = n % 10 < 4 ? at(COMMON, n / 10) : at(START, n / 7) + at(MIDDLE, n / 11) + at(END, n / 13);
  return `${at(FIRST, n * 7 + n / 100)} ${last}`;
}
export const companyName = (n: number) => `${at(START, n)}${at(MIDDLE, n / 3)}${at(END, n / 5)} ${at(['Labs', 'Systems', 'Health', 'Capital', 'AI', 'Robotics', 'Foods', 'Energy'], n / 2)} ${n}`;

/** Ids look like the writer's, are the same in every run, and are not in the order they were made. */
const idSql = (sql: Query, kind: string, n: postgres.Fragment) => sql`${`rbx:${kind}:`}::text || substr(md5(${kind}::text || (${n})::text), 1, 20)`;
/** The same number in [0, 1) for the same seed in every run. */
const chance = (sql: Query, seed: postgres.Fragment) => sql`((hashint8extended((${seed})::int8, 7) & 1073741823) / 1073741824.0::float8)`;

export async function personIds(sql: Sql, ns: number[]): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`select ${idSql(sql, 'person', sql`n`)} as id from unnest(${ns}::int[]) with ordinality as t(n, i) order by i`;
  return rows.map((r) => r.id);
}

async function inChunks(sql: Sql, label: string, size: number, chunk: number, connections: number, fn: (tx: postgres.TransactionSql, lo: number, hi: number) => Promise<unknown>) {
  const t = performance.now();
  let next = 1;
  const work = async () => {
    for (let lo = next; lo <= size; lo = next) {
      next = lo + chunk;
      await sql.begin(async (tx) => {
        await tx`set local synchronous_commit = off`;
        await tx`set local jit = off`;
        await tx`select rebox_set_view(${[LAYER]}::text[], ${[LAYER]}::text[])`;
        await fn(tx, lo, Math.min(size, lo + chunk - 1));
      });
    }
  };
  await Promise.all(Array.from({ length: connections }, work));
  console.log(`${label}: ${size.toLocaleString('en')} in ${((performance.now() - t) / 1000).toFixed(0)} s`);
}

/** The public graph. The database must be migrated, seeded and hold nothing yet. */
export async function makeGraph(ownerUrl: string, people: number, connections = 4): Promise<void> {
  const sql = postgres(ownerUrl, { max: connections, onnotice: () => {}, connection: { TimeZone: 'UTC' } });
  try {
    const [used] = await sql`select 1 from entity_count limit 1`;
    if (used) throw new Error('this database already holds entries; use an empty one');
    const companies = Math.max(20, Math.round(people / 20));
    await sql`insert into layer (id, scope, source, status) values (${LAYER}, 'public', 'scale', 'ready')`;
    await sql`insert into worker (id, kind, source, trust, layers) values (${WORKER}, 'spider', 'scale', 0.75, ${[LAYER]})`;
    const [run] = await sql<{ id: string }[]>`insert into run (worker_id, source, kind) values (${WORKER}, 'scale', 'sync') returning id`;
    const by = sql`${WORKER}::text, ${run!.id}::bigint`;
    const entities = (tx: postgres.TransactionSql, kind: string, lo: number, hi: number) => tx`
      insert into entity (id, kind, home_layer)
      select ${idSql(tx, kind, tx`n`)}, ${kind}, ${LAYER} from generate_series(${lo}::int, ${hi}::int) n`;
    const attributes = (tx: postgres.TransactionSql, kind: string, rows: { n: number; p: string; v: unknown }[]) => tx`
      insert into claim (layer_id, subject, predicate, value, source_ref, worker_id, run_id)
      select ${LAYER}, ${idSql(tx, kind, tx`n`)}, p, v, 'scale:' || ${kind}::text || ':' || n || ':' || p, ${by}
      from jsonb_to_recordset(${tx.json(rows as never)}) as r(n int, p text, v jsonb)`;

    await inChunks(sql, 'companies', companies, 5_000, connections, async (tx, lo, hi) => {
      await entities(tx, 'company', lo, hi);
      const rows = [];
      for (let n = lo; n <= hi; n++) {
        rows.push({ n, p: 'name', v: companyName(n) }, { n, p: 'domain', v: `company${n}.example` }, { n, p: 'headcount', v: 1 + ((n * 7919) % 5000) });
      }
      await attributes(tx, 'company', rows);
    });
    await inChunks(sql, 'people', people, 5_000, connections, async (tx, lo, hi) => {
      await entities(tx, 'person', lo, hi);
      const rows = [];
      for (let n = lo; n <= hi; n++) rows.push({ n, p: 'name', v: personName(n) }, { n, p: 'x_id', v: String(1_000_000_000 + n) }, { n, p: 'x_handle', v: `handle_${n}` });
      await attributes(tx, 'person', rows);
    });
    await sql`analyze entity`;
    await sql`analyze claim`;

    // One job each and a second for one in five; a few employers have very many people.
    await inChunks(sql, 'people with jobs', people, 10_000, connections, (tx, lo, hi) => tx`
      insert into claim (layer_id, subject, predicate, object_id, value, valid_from, source_ref, worker_id, run_id)
      select ${LAYER}, ${idSql(tx, 'person', tx`n`)}, 'worked_at',
             ${idSql(tx, 'company', tx`1 + floor(${companies}::int * power(${chance(tx, tx`n::int8 * 4 + k`)}, 2))::int`)},
             '{"title": "Engineer"}', make_date(2000 + (n * k) % 25, 1, 1), 'scale:job:' || n || ':' || k, ${by}
      from generate_series(${lo}::int, ${hi}::int) n, generate_series(1, 2) k
      where k = 1 or n % 5 = 0`);
    // About nine follows each, most of them of a few well-known accounts: person 1 ends up with a tenth of everyone.
    await inChunks(sql, 'people following others', people, 10_000, connections, (tx, lo, hi) => tx`
      insert into claim (layer_id, subject, predicate, object_id, source_ref, worker_id, run_id)
      select ${LAYER}, ${idSql(tx, 'person', tx`a`)}, 'follows', ${idSql(tx, 'person', tx`b`)}, 'scale:follows:' || a || ':' || b, ${by}
      from (
        select distinct n as a, 1 + floor(${people}::int * power(${chance(tx, tx`n::int8 * 16 + k`)}, 3))::int as b
        from generate_series(${lo}::int, ${hi}::int) n, generate_series(1, 9) k where n <> 3
        union
        select 3, n * 10 from generate_series(${lo}::int, ${hi}::int) n where n <= ${Math.floor(people / 10)}
      ) f where a <> b`);
    // The last tenth turn out to be people the graph already had.
    const half = Math.floor(people / 2);
    await inChunks(sql, 'merges', Math.floor(people / 10), 5_000, 1, async (tx, lo, hi) => {
      await tx`
        update entity set merged_into = m.into_id
        from (select ${idSql(tx, 'person', tx`${people}::int - n + 1`)} as id, ${idSql(tx, 'person', tx`${half}::int - n + 1`)} as into_id from generate_series(${lo}::int, ${hi}::int) n) m
        where entity.id = m.id`;
      // The trigger that keeps the merge map planned its lookups for an empty table.
      await tx`analyze entity_merge`;
    });
    await sql`vacuum analyze`;
  } finally {
    await sql.end();
  }
}

/** The Editor's private side, through the API itself. Returns the token to sign in with. */
export async function makeTeam(appUrl: string, contacts = CONTACTS): Promise<string> {
  const db = createDb(appUrl, { max: 4 });
  const vocab = createVocabCache(db);
  const app = createApp({ config: loadConfig({ DATABASE_URL: appUrl, REBOX_ENV: 'dev', ADMIN_TOKEN: 'scale' }), db, vocab, writer: createWriter(db, vocab), log: () => {} });
  const post = async (path: string, token: string, body: unknown) => {
    const res = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
    return (await res.json()) as any;
  };
  const load = async (token: string, spec: object, rows: string[][]) => {
    const { id } = await post('/v0/crm/team/imports', token, spec);
    for (let offset = 0; offset < rows.length; offset += 500) await post(`/v0/crm/team/imports/${id}/rows`, token, { offset, rows: rows.slice(offset, offset + 500) });
    await post(`/v0/crm/team/imports/${id}/finish`, token, {});
  };
  try {
    const t = performance.now();
    const { token } = await post('/v0/admin/users', 'scale', { id: EDITOR, name: 'Scale Editor', role: 'steward' });
    const pipe = await post('/v0/crm/team/pipelines', token, { name: EDITOR_PIPELINE, kind: 'company' });
    await load(token, { kind: 'person', mapping: [{ to: 'name' }, { to: 'fact', predicate: 'email' }, { to: 'link', predicate: 'worked_at', by: 'name' }] },
      Array.from({ length: contacts }, (_, i) => [personName(i * 31 + 5), `contact${i}@people.example`, `Private Holdings ${i % 400}`]));
    await load(token, { kind: 'company', pipeline_id: pipe.id, mapping: [{ to: 'name' }, { to: 'fact', predicate: 'domain' }, { to: 'stage' }, { to: 'value' }] },
      Array.from({ length: CARDS }, (_, i) => [companyName(i + 1), `company${i + 1}.example`, pipe.stages[i % pipe.stages.length].name, String(100_000 * (1 + (i % 40)))]));
    const res = await app.request(`/v0/admin/users/${EDITOR}`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer scale' }, body: '{"role":"editor"}' });
    if (!res.ok) throw new Error(`could not make ${EDITOR} an editor: ${res.status}`);
    console.log(`team: ${contacts.toLocaleString('en')} contacts and ${CARDS} cards in ${((performance.now() - t) / 1000).toFixed(0)} s`);
    return token;
  } finally {
    await db.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const arg = (name: string, fallback: number) => {
    const i = process.argv.indexOf(name);
    const n = i > 0 ? Number(process.argv[i + 1]) : fallback;
    if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a whole number`);
    return n;
  };
  const { OWNER_DATABASE_URL: owner, DATABASE_URL: url } = process.env;
  if (!owner || !url) throw new Error('OWNER_DATABASE_URL and DATABASE_URL are required');
  await makeGraph(owner, arg('--people', 1_000_000), arg('--connections', 4));
  const token = await makeTeam(url);
  console.log(`SCALE_EDITOR_TOKEN=${token}`);
}
