#!/usr/bin/env node
// Rehearses the upgrade of a self-hosted server between two revisions, on throwaway servers with
// invented data: a restore checked before the upgrade, the upgrade with every writer paused, the
// migrations a second time, the rollback, an upgrade while people keep writing, and a new version
// that does not start. docs/UPGRADE_REHEARSAL.md says what it proves and has the last results.
//
//   node scripts/rehearse-upgrade.mjs --from d2d7e28 [--to HEAD] [--people 5000] [--port 3950] [--out result.json]
//
// Needs Docker, git and Node 22, and both revisions in this clone. It touches only what it makes:
// containers, volumes and networks of the projects rebox-rehearse-<port>-a and -b, and a temporary folder.
// The images of the two versions stay, so that the next run is quick.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const { values: opt } = parseArgs({
  options: {
    from: { type: 'string', default: 'd2d7e28' },
    to: { type: 'string', default: 'HEAD' },
    people: { type: 'string', default: '5000' },
    port: { type: 'string', default: '3950' },
    out: { type: 'string' },
  },
});
const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(join(tmpdir(), 'rebox-rehearse-'));
const PEOPLE = Number(opt.people);
const API_IMAGE = 'ghcr.io/mwufi/rebox-api';

// ── what was found ──────────────────────────────────────────────────────────────────────────

const result = { checks: [], measured: {} };
const failed = [];
function check(name, ok, detail) {
  result.checks.push({ name, ok: !!ok, ...(ok || detail === undefined ? {} : { detail }) });
  if (!ok) failed.push(name);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === undefined ? '' : `\n     ${JSON.stringify(detail).slice(0, 1500)}`}`);
}
const same = (name, want, got) => check(name, isDeepStrictEqual(want, got), { want, got });
const note = (name, value) => {
  result.measured[name] = value;
  console.log(`     ${name}: ${JSON.stringify(value)}`);
};
const section = (text) => console.log(`── ${text}`);

// ── processes ───────────────────────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args, options = {}) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'pipe'], ...options });
function start(cmd, args, options = {}) {
  const at = Date.now();
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
    let out = '';
    const lines = [];
    const hear = (data) => {
      out += data;
      for (const line of String(data).split('\n')) if (line.trim()) lines.push({ s: (Date.now() - at) / 1000, line: line.trim() });
    };
    child.stdout.on('data', hear);
    child.stderr.on('data', hear);
    child.on('close', (code) => resolve({ code, out, lines, seconds: (Date.now() - at) / 1000 }));
  });
}

const revision = (name) => {
  const sha = run('git', ['-C', repo, 'rev-parse', `${name}^{commit}`]).trim();
  return { sha, version: `main-${sha.slice(0, 12)}` }; // what `./rebox upgrade` calls a build of main
};
const from = revision(opt.from);
const to = revision(opt.to);
// Two that fail: one whose server exits, and one whose last migration does not run.
const broken = { sha: to.sha, version: `${to.version}-broken` };
const halfway = { sha: to.sha, version: `${to.version}-halfway` };
Object.assign(result, { from, to, people: PEOPLE });

/** Lays a revision out in a server's folder the way install.sh does. */
function place(home, { sha, version }) {
  const dir = join(home, 'versions', version);
  mkdirSync(dir, { recursive: true });
  run('tar', ['-x', '-C', dir], { input: execFileSync('git', ['-C', repo, 'archive', sha], { maxBuffer: 1 << 30 }) });
  writeFileSync(join(dir, 'VERSION'), `${version}\n`);
  if (!existsSync(join(home, 'current'))) symlinkSync(`versions/${version}`, join(home, 'current'));
  if (!existsSync(join(home, 'rebox'))) symlinkSync('current/rebox', join(home, 'rebox'));
}
const migrationsOf = ({ sha }) =>
  run('git', ['-C', repo, 'ls-tree', '--name-only', sha, 'db/migrations/']).trim().split('\n').map((f) => f.replace(/^.*\/|\.sql$/g, ''));

class Server {
  constructor(letter, port) {
    this.project = `rebox-rehearse-${opt.port}-${letter}`;
    this.port = port;
    this.url = `http://localhost:${port}`;
    this.home = join(work, letter);
    mkdirSync(this.home, { recursive: true });
  }
  env() {
    const env = { ...process.env, REBOX_PROJECT: this.project };
    for (const key of Object.keys(env)) if (/^(BACKUP_|REBOX_(HOME|BACKUP|COMPOSE|REPO))/.test(key)) delete env[key];
    return env;
  }
  rebox(...args) {
    return start(join(this.home, 'rebox'), args, { env: this.env() });
  }
  async must(...args) {
    const r = await this.rebox(...args);
    if (r.code !== 0) throw new Error(`rebox ${args.join(' ')} failed:\n${r.out}`);
    return r;
  }
  setting(key) {
    return readFileSync(join(this.home, 'rebox.env'), 'utf8').match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1];
  }
  container(service) {
    return run('docker', ['ps', '-aq', '--filter', `label=com.docker.compose.project=${this.project}`, '--filter', `label=com.docker.compose.service=${service}`]).trim().split('\n')[0];
  }
  sql(query) {
    return run('docker', ['exec', '-i', this.container('db'), 'psql', '-U', 'postgres', '-XAtq', '-v', 'ON_ERROR_STOP=1', 'rebox'], { input: query }).trimEnd();
  }
  json(query) {
    return JSON.parse(this.sql(`select coalesce(json_agg(x), '[]') from (${query}) x`));
  }
  backups() {
    return readdirSync(join(this.home, 'backups')).filter((f) => f.endsWith('.tar')).sort();
  }
  async call(method, path, token, body, timeout = 60_000) {
    // A connection for each request: one kept open would be cut whenever the server is replaced.
    const { status, text } = await new Promise((resolve, reject) => {
      const req = request(this.url + path, {
        method,
        agent: false,
        signal: AbortSignal.timeout(timeout),
        headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body && { 'content-type': 'application/json' }) },
      }, (res) => {
        let text = '';
        res.setEncoding('utf8').on('data', (d) => (text += d)).on('end', () => resolve({ status: res.statusCode, text })).on('error', reject);
      });
      req.on('error', reject).end(body && JSON.stringify(body));
    });
    let parsed = text;
    try {
      parsed = JSON.parse(text);
    } catch {}
    return { status, body: parsed, text };
  }
  async ok(...args) {
    const r = await this.call(...args);
    if (r.status >= 300) throw new Error(`${args[0]} ${args[1]}: ${r.status} ${r.text.slice(0, 600)}`);
    return r.body;
  }
}

const projects = ['a', 'b'].map((x) => `rebox-rehearse-${opt.port}-${x}`);
function cleanup() {
  for (const p of projects) {
    for (const [list, remove] of [[['ps', '-aq'], ['rm', '-f', '-v']], [['volume', 'ls', '-q'], ['volume', 'rm']], [['network', 'ls', '-q'], ['network', 'rm']]]) {
      const ids = run('docker', [...list, '--filter', `label=com.docker.compose.project=${p}`]).split('\n').filter(Boolean);
      if (ids.length) run('docker', [...remove, ...ids]);
    }
  }
  for (const { version } of [broken, halfway]) {
    try {
      run('docker', ['image', 'rm', `${API_IMAGE}:${version}`]);
    } catch {}
  }
  rmSync(work, { recursive: true, force: true });
}

// ── the invented graph ──────────────────────────────────────────────────────────────────────

const id = (kind, name) => `rbx:${kind}:rh-${name}`;
const TEAM_SECRET = 'only-the-team-knows-this';
const GRACE_SECRET = 'only-grace-knows-this';
const MEMBER_SECRET = 'only-mel-knows-this';

async function fill(s) {
  const admin = s.setting('ADMIN_TOKEN');
  const ingest = s.setting('INGEST_TOKEN');
  await s.ok('PATCH', '/v0/settings', admin, { access: 'public', writes: 'reviewed' });
  const tokens = { admin };
  for (const [who, role] of [['ada', 'owner'], ['grace', 'editor'], ['mel', 'member']]) {
    tokens[who] = (await s.ok('POST', '/v0/admin/users', admin, { id: who, name: who, role })).token;
  }
  const worker = async (name, kind, source, layers) => (await s.ok('POST', '/internal/workers', ingest, { name, kind, source, layers })).id;
  const manual = await worker('rehearse', 'connector', 'manual', ['public/manual']);
  const wikidata = await worker('wikidata', 'connector', 'wikidata', ['public/wikidata']);
  const parser = await worker('xbio', 'parser', 'x_parse', ['public/x']);
  const write = (layer, who, claims) => s.ok('POST', '/internal/claims', ingest, { layer, worker: who, claims });
  const named = (kind, slug, name) => ({ subject: { mint: { id: id(kind, slug), kind } }, predicate: 'name', value: name, source_ref: `rh:${slug}` });
  const job = (person, company, source_ref, more) => ({ subject: { id: id('person', person) }, predicate: 'worked_at', object: { id: id('company', company) }, source_ref, ...more });
  const cited = (url, observed_at) => [{ url: `https://example.org/${url}`, quote: `about ${url}`, observed_at }];

  await write('public/manual', manual, [
    named('company', 'harbor', 'Harbor Labs'), named('company', 'mill', 'Mill Works'),
    named('person', 'return', 'Rita Returner'), named('person', 'peer', 'Pere Peer'), named('person', 'bio', 'Bea Bioparser'),
    named('person', 'dated', 'Dan Dated'), named('person', 'ceo', 'Cleo Chief'), named('person', 'twin', 'Pere Peer Jr'),
    named('book', 'novel', 'The Rehearsal'), named('author', 'writer', 'Wren Writer'),
    { subject: { id: id('author', 'writer') }, predicate: 'wrote', object: { id: id('book', 'novel') }, source_ref: 'rh:wrote' },
    // Two periods at one company. The old key tells them apart only by their source.
    job('return', 'harbor', 'rh:cv-2012', { value: { title: 'Engineer' }, valid_from: '2010-01-01', valid_to: '2012-12-31', evidence: cited('rita-2012', '2013-01-05') }),
    job('return', 'harbor', 'rh:cv-2020', { value: { title: 'Director' }, valid_from: '2018-03-01', valid_to: '2020-06-30', evidence: cited('rita-2020', '2020-07-01') }),
    job('peer', 'harbor', 'rh:peer', { value: { title: 'Designer' }, valid_from: '2009-01-01', valid_to: '2019-12-31', evidence: cited('pere', '2020-01-01') }),
  ]);
  // What migration 0090 repairs (the day of reading taken for the day of leaving), and a real date it must leave alone.
  await write('public/x', parser, [
    job('bio', 'mill', 'x_parse:1:worked_at:mill', { value: { title: 'Founder' }, valid_to: '2025-05-05', evidence: cited('bea', '2025-05-05') }),
    job('dated', 'mill', 'x_parse:2:worked_at:mill', { value: { title: 'Founder' }, valid_to: '2024-02-02', evidence: cited('dan', '2025-05-05') }),
  ]);
  // Two dated terms, which migration 0095 makes two periods.
  await write('public/wikidata', wikidata, ['1999-01-01', '2008-07-01'].map((day, i) => ({
    subject: { id: id('person', 'ceo') }, predicate: 'ceo_of', object: { id: id('company', 'harbor') }, valid_from: day, valid_to: ['2004-01-01', '2015-01-01'][i],
    source_ref: `wikidata:Q100:P169:Q200:${day}`,
  })));
  await s.ok('POST', '/v0/admin/merge', admin, { from: id('person', 'twin'), into: id('person', 'peer') });

  const you = (await s.ok('GET', '/v0/server', tokens.grace)).you;
  const ids = { list: `local:list:${you.local_ids}shelf`, view: `local:view:${you.local_ids}mine`, teamView: `local:view:${you.team_ids}ours` };
  const mint = (x, kind, fields, ref) => Object.entries(fields).map(([predicate, value]) => ({ subject: { mint: { id: x, kind } }, predicate, value, source_ref: ref ?? x }));
  await s.ok('POST', '/v0/me/claims', tokens.grace, { layer: 'user/grace/lists', claims: [
    ...mint(ids.list, 'list', { name: 'Prospects', description: GRACE_SECRET }),
    ...['return', 'peer'].map((p) => ({ subject: { id: ids.list }, predicate: 'includes', object: { id: id('person', p) }, value: { note: GRACE_SECRET }, source_ref: ids.list })),
  ] });
  const view = (name) => ({ view_name: name, view_kind: 'person', view_params: 's=name~desc&q=re' });
  await s.ok('POST', '/v0/me/claims', tokens.grace, { layer: 'user/grace/views', claims: mint(ids.view, 'view', view('Mine')) });
  await s.ok('POST', '/v0/me/claims', tokens.grace, { layer: 'firm/views', claims: mint(ids.teamView, 'view', view('Ours')) });
  // Private accounts of a public fact.
  const own = (secret, ref) => [{ subject: { id: id('company', 'harbor') }, predicate: 'description', value: secret, source_ref: ref }];
  await s.ok('POST', '/v0/me/claims', tokens.mel, { layer: 'user/mel/notes', claims: own(MEMBER_SECRET, 'mel') });
  await s.ok('POST', '/v0/me/claims', tokens.grace, { layer: 'firm/notes', claims: own(TEAM_SECRET, 'team') });
  await s.ok('POST', '/v0/crm/team/entries', tokens.grace, { entity: id('person', 'peer') });
  await s.ok('POST', '/v0/crm/team/notes', tokens.grace, { type: 'call', body: TEAM_SECRET, happened_at: '2025-03-04', entries: [id('person', 'peer')] });
  await s.ok('POST', '/v0/crm/team/tasks', tokens.grace, { title: TEAM_SECRET, due_on: '2027-01-31', entries: [id('person', 'peer')] });
  await s.ok('POST', '/v0/crm/me/notes', tokens.mel, { body: MEMBER_SECRET, entries: [id('person', 'return')] });
  await s.ok('POST', '/v0/edits', tokens.grace, { changes: [{ op: 'set', subject: { id: id('company', 'mill') }, predicate: 'founded_year', value: 1999 }], source: 'https://example.org/mill' });
  await s.ok('POST', '/v0/edits', tokens.mel, { changes: [{ op: 'set', subject: { id: id('company', 'mill') }, predicate: 'headcount', value: 12 }], note: 'I counted' });

  // Size, so that the times and the disk space mean something: four facts a person.
  const companies = Math.max(1, Math.ceil(PEOPLE / 50));
  const batches = [Array.from({ length: companies }, (_, i) => named('company', `c${i}`, `Company ${i}`))];
  for (let i = 0; i < PEOPLE; i += 250) {
    batches.push(Array.from({ length: Math.min(250, PEOPLE - i) }, (_, k) => i + k).flatMap((n) => [
      named('person', `p${n}`, `Person ${n}`),
      { subject: { id: id('person', `p${n}`) }, predicate: 'headline', value: `Invented person ${createHash('md5').update(`${n}`).digest('hex')}`, source_ref: `rh:p${n}` },
      job(`p${n}`, `c${n % companies}`, `rh:p${n}:1`, { value: { title: 'Engineer' }, valid_from: '2015-01-01', valid_to: '2018-01-01', evidence: cited(`p${n}`, '2020-01-01') }),
      job(`p${n}`, `c${(n * 7 + 1) % companies}`, `rh:p${n}:2`, { value: { title: 'Lead' }, valid_from: '2018-02-01', evidence: cited(`p${n}`, '2020-01-01') }),
    ]));
  }
  await write('public/manual', manual, batches.shift());
  await Promise.all([0, 1, 2, 3].map(async () => {
    for (let next; (next = batches.shift()); ) await write('public/manual', manual, next);
  }));
  return { tokens, ids, manual, wikidata, parser };
}

const LOGS = ['security_log', 'backup_run'];

// ── what a server says, for everybody who may ask ───────────────────────────────────────────

const columns = (...list) => list.map((predicate) => ({ predicate }));
async function answers(s, g) {
  const out = {};
  await Promise.all([null, 'mel', 'grace', 'ada', 'admin'].map(async (who) => {
    const ask = async (name, method, path, body) => {
      const r = await s.call(method, path, who && g.tokens[who], body);
      out[`${who ?? 'visitor'}: ${name}`] = { status: r.status, body: r.body };
    };
    for (const e of ['company:harbor', 'company:mill', 'person:return', 'person:peer', 'person:bio', 'person:dated', 'person:ceo', 'person:twin', 'book:novel', 'author:writer', 'person:p7']) {
      const [kind, name] = e.split(':');
      await ask(e, 'GET', `/v0/entities/${id(kind, name)}`);
    }
    for (const [name, x] of Object.entries(g.ids)) await ask(name, 'GET', `/v0/entities/${x}`);
    await ask('history', 'GET', `/v0/entities/${id('company', 'mill')}/history`);
    await ask('people at Harbor', 'POST', '/v0/query', { find: 'person', where: [{ edge: { predicate: 'worked_at', dir: 'out', to: id('company', 'harbor') } }], columns: columns('name', 'worked_at'), count: true });
    await ask('saved views', 'POST', '/v0/query', { find: 'view', where: [], columns: columns('view_name', 'view_kind', 'view_params') });
    await ask('what the saved view shows', 'POST', '/v0/query', { find: 'person', where: [{ name: 're' }], sort: { predicate: 'name', order: 'desc' }, limit: 20 });
    await ask('lists', 'POST', '/v0/query', { find: 'list', where: [], columns: columns('name', 'description', 'includes') });
    await ask('search', 'GET', '/v0/search?q=harbor');
    await ask('suggestions', 'GET', '/v0/suggestions');
    if (who && who !== 'admin') {
      await ask('team notes', 'GET', '/v0/crm/team/notes');
      await ask('team tasks', 'GET', '/v0/crm/team/tasks');
      await ask('own notes', 'GET', '/v0/crm/me/notes');
    }
  }));
  return out;
}

/** Who may read a secret, and where it turned up all the same. */
function leaks(got) {
  const may = { [TEAM_SECRET]: ['grace', 'ada'], [GRACE_SECRET]: ['grace'], [MEMBER_SECRET]: ['mel'] };
  const found = [];
  const seen = new Set();
  for (const [name, a] of Object.entries(got)) {
    const who = name.split(':')[0];
    for (const [secret, readers] of Object.entries(may)) {
      if (!JSON.stringify(a.body).includes(secret)) continue;
      seen.add(`${who} ${secret}`);
      if (!readers.includes(who)) found.push(name);
    }
  }
  return { found, seen: seen.size };
}

/** Where `now` no longer says what `was` said. A new version may add fields, so those are not differences. */
function differences(was, now, path = '') {
  if (was && now && typeof was === 'object' && typeof now === 'object' && Array.isArray(was) === Array.isArray(now)) {
    if (Array.isArray(was) && was.length !== now.length) return [{ path: `${path}.length`, was: was.length, now: now.length }];
    return Object.keys(was).flatMap((k) => differences(was[k], now[k], `${path}/${k}`));
  }
  return Object.is(was, now) ? [] : [{ path, was, now }];
}
const changed = (was, now) => Object.keys(was).flatMap((name) => differences(was[name], now[name]).map((d) => ({ name, ...d })));

/** A fingerprint of every row of every table, over the columns the old version has. */
function rows(s, tables) {
  tables ??= s.json(`select c.table_name as t, string_agg(quote_ident(c.column_name), ',' order by c.ordinal_position) as cols
    from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
    where c.table_schema = 'public' and t.table_type = 'BASE TABLE' and c.column_name not in ('last_seen_at', 'token_used_at') group by 1 order by 1`);
  const out = {};
  for (const { t, cols } of tables) {
    // Claims row by row, to name the ones that changed, and logs too, because they only grow. The others as one number.
    out[t] = t === 'claim' || LOGS.includes(t)
      ? Object.fromEntries(s.sql(`select id || ' ' || md5(row(${cols})::text) from ${t} order by id`).split('\n').filter(Boolean).map((l) => l.split(' ')))
      : s.sql(`select count(*) || ' ' || coalesce(md5(string_agg(h, '' order by h)), '') from (select md5(row(${cols})::text) h from ${t}) x`);
  }
  return { tables, out };
}
/** The tables that no longer say what they said. A log may have more lines, but none may be gone or different. */
const tablesChanged = (was, now) => Object.keys(was).filter((t) => t !== 'claim' &&
  (LOGS.includes(t) ? Object.keys(was[t]).some((k) => was[t][k] !== now[t][k]) : !isDeepStrictEqual(was[t], now[t])));
const claimsChanged = (was, now) => Object.keys({ ...was, ...now }).filter((k) => was[k] !== now[k]).map(Number).sort((a, b) => a - b);

async function picture(s, g, tables) {
  const db = rows(s, tables);
  return { ...db, answers: await answers(s, g) };
}

// ── watching a server while it is changed ───────────────────────────────────────────────────

/** Asks for one entry ten times a second. → the longest time without an answer, in seconds */
function watchReads(s) {
  let on = true;
  let last = Date.now();
  let gap = 0;
  const done = (async () => {
    while (on) {
      const r = await s.call('GET', `/v0/entities/${id('company', 'harbor')}`, null, null, 1000).catch(() => null);
      if (r?.status === 200) {
        gap = Math.max(gap, Date.now() - last);
        last = Date.now();
      }
      await sleep(100);
    }
  })();
  return async () => {
    on = false;
    await done;
    return Math.max(gap, Date.now() - last) / 1000;
  };
}

/** The most the database's files and the backups folder took meanwhile, in MB, against the start. */
function watchDisk(s) {
  const size = (service, path) => {
    try {
      return Number(run('docker', ['exec', s.container(service), 'du', '-sk', path]).split('\t')[0]) / 1024;
    } catch (e) {
      // du fails when a file goes away while it counts, but still prints what it saw.
      return Number(String(e.stdout ?? '').trim().split('\n').at(-1)?.split('\t')[0]) / 1024 || 0;
    }
  };
  const folder = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((n, f) => {
    try {
      return n + (f.isDirectory() ? folder(join(dir, f.name)) : statSync(join(dir, f.name)).size / 2 ** 20);
    } catch {
      return n;
    }
  }, 0);
  const files = () => size('db', '/var/lib/postgresql/data');
  const backups = () => folder(join(s.home, 'backups'));
  const at = { database: files(), backups: backups() };
  const peak = { ...at };
  // In a process of its own inside the container, so that it goes on while this one is busy.
  const container = s.container('db');
  const probe = spawn('docker', ['exec', container, 'sh', '-c', 'while :; do du -sk /var/lib/postgresql/data 2>/dev/null | cut -f1; sleep 0.1; done'], { stdio: ['ignore', 'pipe', 'ignore'] });
  probe.stdout.on('data', (d) => String(d).split('\n').filter(Boolean).forEach((n) => (peak.database = Math.max(peak.database, Number(n) / 1024))));
  const timer = setInterval(() => (peak.backups = Math.max(peak.backups, backups())), 50);
  return () => {
    clearInterval(timer);
    probe.kill();
    const mb = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v)]));
    return { before: mb(at), peak: mb(peak), after: mb({ database: files(), backups: backups() }) };
  };
}

/** One new person after another, as a client that nobody told about the upgrade. */
function keepWriting(s, g) {
  let on = true;
  const sent = [];
  const done = (async () => {
    for (let n = 0; on; n++) {
      const slug = `live${n}`;
      const at = Date.now();
      const r = await s.call('POST', '/internal/claims', s.setting('INGEST_TOKEN'), { layer: 'public/manual', worker: g.manual, claims: [
        { subject: { mint: { id: id('person', slug), kind: 'person' } }, predicate: 'name', value: `Live ${n}`, source_ref: `rh:${slug}` },
      ] }, 30_000).catch((e) => ({ status: e.name === 'TimeoutError' ? 'timed out' : 'no connection' }));
      sent.push({ slug, at, status: r.status });
      await sleep(50);
    }
  })();
  return async () => {
    on = false;
    await done;
    return sent;
  };
}

const manifest = (file) => Object.fromEntries(run('tar', ['-xOf', file, 'manifest']).trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const phase = (r, text) => r.lines.find((l) => l.line.startsWith(text))?.s;

// ── the rehearsal ───────────────────────────────────────────────────────────────────────────

const port = Number(opt.port);
const a = new Server('a', port);
const b = new Server('b', port + 1);

// Tables that an upgrade is there to change, or that count changes.
const MOVING = {
  schema_migrations: 'the migrations', predicate: 'new fields of the installed templates', change: 'one row for each fact a migration corrected',
  activity_hour: 'counts changes', claim_count: 'counts changes', entity_count: 'counts changes',
};
const wanted = migrationsOf(to).filter((m) => !migrationsOf(from).includes(m));
// The version that is left runs the upgrade. An older one keeps the server open during the backup,
// and forgets the last version that worked when a second upgrade follows a failed one.
const careful = run('git', ['-C', repo, 'show', `${from.sha}:rebox`]).includes('unfinished=yes');
const corrects = (n) => wanted.some((m) => m.startsWith(n));

function checkUpgraded(s, g, before, after, when) {
  const claims = claimsChanged(before.out.claim, after.out.claim);
  const expected = s.json(`select id from claim where (${corrects('0090')} and source_ref = 'x_parse:1:worked_at:mill')
    or (${corrects('0095')} and source_ref like 'wikidata:Q100:%') order by id`).map((r) => r.id);
  same(`${when}: only the ${expected.length} facts that 0090 and 0095 correct have changed, of ${Object.keys(before.out.claim).length}`, expected, claims);
  const tables = tablesChanged(before.out, after.out);
  check(`${when}: every other table is as it was, in ${before.tables.length} tables`, tables.every((t) => MOVING[t]), tables.filter((t) => !MOVING[t]).map((t) => [t, before.out[t], after.out[t]]));
  const diffs = changed(before.answers, after.answers);
  // The two people, and the companies that show their links from the other side.
  const allowed = (d) => (corrects('0090') && /: (person:bio|company:mill)$/.test(d.name)) || (corrects('0095') && /: (person:ceo|company:harbor)$/.test(d.name));
  check(`${when}: ${Object.keys(before.answers).length} answers to five kinds of reader say the same, apart from the corrected people`, diffs.every(allowed), diffs.filter((d) => !allowed(d)).slice(0, 12));
  const { found, seen } = leaks(after.answers);
  same(`${when}: nothing private reached somebody else`, [], found);
  same(`${when}: and its readers still see it`, leaks(before.answers).seen, seen);
  same(`${when}: no sample entries`, '0', s.sql(`select count(*) from entity where id like '%:sample-%'`));
  return { tables, diffs: diffs.filter(allowed) };
}

async function main() {
  run('docker', ['info']);
  cleanup();
  mkdirSync(work, { recursive: true });
  for (const s of [a, b]) mkdirSync(s.home, { recursive: true });
  console.log(`From ${from.version} to ${to.version}, ${PEOPLE} people\n`);

  section('the old version, with a graph in it');
  place(a.home, from);
  await a.must('up', '--name', 'Rehearsal', '--port', String(a.port), '--template', 'people');
  await a.must('template', 'books');
  const g = await fill(a);
  const before = await picture(a, g);
  const failedReads = Object.entries(before.answers).filter(([, r]) => r.status >= 500);
  same('every question got an answer', [], failedReads);
  same('nothing private reached somebody else to begin with', [], leaks(before.answers).found);
  same('each secret is seen by those who may', 4, leaks(before.answers).seen);
  note('facts', Object.keys(before.out.claim).length);
  note('database', a.sql(`select pg_size_pretty(pg_database_size('rebox'))`));
  note('claim table and its indexes', a.sql(`select pg_size_pretty(pg_table_size('claim')) || ' + ' || pg_size_pretty(pg_indexes_size('claim'))`));

  section('a backup, restored on an empty machine with the old version');
  const made = await a.must('backup');
  const first = made.out.trim().split('\n').at(-1);
  note('backup', { seconds: made.seconds, MB: +(statSync(first).size / 2 ** 20).toFixed(1), ...manifest(first), migrations: manifest(first).migrations.split(' ').at(-1) });
  place(b.home, from);
  // Its settings come from the backup, port included; give the copy its own.
  writeFileSync(join(b.home, 'rebox.env'), run('tar', ['-xOf', first, 'rebox.env']).replace(/^REBOX_(PORT|URL|PROJECT)=.*\n/gm, '') + `REBOX_PROJECT=${b.project}\nREBOX_PORT=${b.port}\nREBOX_URL=${b.url}\n`, { mode: 0o600 });
  const restored = await b.must('restore', first, '--yes');
  note('restore on an empty machine, seconds', restored.seconds);
  const copy = await picture(b, g, before.tables);
  checkSame('the restored copy', before, copy);

  section('the upgrade, with every writer paused');
  place(a.home, to);
  await ensureImage(a, to);
  // The API is the only way in for people, apps and bots, so stopping it pauses them all.
  const reads = watchReads(a);
  const disk = watchDisk(a);
  run('docker', ['stop', a.container('api')]);
  const upgrade = await a.rebox('upgrade', to.version);
  const down = await reads();
  same('the upgrade succeeds', 0, upgrade.code);
  if (upgrade.code !== 0) throw new Error(upgrade.out);
  note('upgrade, seconds', { all: upgrade.seconds, 'backup took': phase(upgrade, 'Starting'), 'nobody could read for': down });
  note('disk, MB', disk());
  const applied = a.json(`select version, applied_at from schema_migrations order by applied_at, version`);
  same('exactly the new migrations ran', [...migrationsOf(to)].sort(), applied.map((m) => m.version).sort());
  const times = applied.filter((m) => wanted.includes(m.version)).map((m) => Date.parse(m.applied_at));
  note('new migrations', { count: wanted.length, first: wanted[0], last: wanted.at(-1), 'seconds from the first to the last': (Math.max(...times) - Math.min(...times)) / 1000 });
  same('the card names the new version', to.version, (await a.ok('GET', '/v0/server')).version);
  // The timed upgrade is over, so the other server may be busy from here on.
  const other = brokenVersion(g, before);
  other.catch(() => {}); // it is awaited below
  try {
    await afterUpgrade(g, before, applied);
  } finally {
    await other;
  }
}

async function afterUpgrade(g, before, applied) {
  const status = await a.rebox('status');
  check('status finds no problems', status.code === 0 && status.out.includes('no problems found'), status.out);
  const after = await picture(a, g, before.tables);
  const { tables, diffs } = checkUpgraded(a, g, before, after, 'after the upgrade');
  note('tables that changed', Object.fromEntries(tables.map((t) => [t, MOVING[t]])));
  result.corrected = diffs;

  section('the migrations a second time');
  const everything = rows(a);
  run('docker', ['start', '-a', a.container('migrate')]);
  same('nothing is applied twice', applied, a.json(`select version, applied_at from schema_migrations order by applied_at, version`));
  same('and not one row changes', everything.out, rows(a).out);

  section('what the new version makes of old and new periods');
  await periods(a, g);

  await rollbackAndAgain(g, before);
}

function checkSame(what, before, now) {
  const tables = tablesChanged(before.out, now.out);
  check(`${what}: every row of ${before.tables.length} tables is as it was`, tables.length === 0 && claimsChanged(before.out.claim, now.out.claim).length === 0, tables);
  const diffs = changed(before.answers, now.answers);
  check(`${what}: ${Object.keys(before.answers).length} answers are as they were`, diffs.length === 0, diffs.slice(0, 12));
}

/** Builds the image before the clock starts: a release is downloaded, and a build says nothing about an upgrade. */
async function ensureImage(s, { version }) {
  try {
    run('docker', ['image', 'inspect', `${API_IMAGE}:${version}`]);
    return;
  } catch {}
  const built = await start('docker', ['build', '--build-arg', `REBOX_VERSION=${version}`, '-f', 'infra/docker/api.Dockerfile', '-t', `${API_IMAGE}:${version}`, '.'], { cwd: join(s.home, 'versions', version) });
  if (built.code !== 0) throw new Error(built.out.slice(-3000));
}

async function periods(s, g) {
  const [rita, harbor] = [id('person', 'return'), id('company', 'harbor')];
  const jobs = async () => (await s.ok('GET', `/v0/entities/${rita}/edges?predicate=worked_at`)).edges.map((e) => [e.value?.title, e.valid_from?.slice(0, 10), e.valid_to?.slice(0, 10)]);
  const old = await jobs();
  same('an old return still shows as one job, because the old key folded both periods', 1, old.length);
  const kept = s.json(`select source_ref, value->>'title' as title, to_char(valid_from, 'YYYY-MM-DD') as f, to_char(valid_to, 'YYYY-MM-DD') as t, evidence#>>'{0,quote}' as q from claim where subject = '${rita}' and predicate = 'worked_at' order by 1`);
  same('both of its accounts are stored, with their dates and sources', [
    { source_ref: 'rh:cv-2012', title: 'Engineer', f: '2010-01-01', t: '2012-12-31', q: 'about rita-2012' },
    { source_ref: 'rh:cv-2020', title: 'Director', f: '2018-03-01', t: '2020-06-30', q: 'about rita-2020' },
  ], kept);
  if (!existsSync(join(s.home, 'current/apps/api/src/graph'))) return;
  const shown = (await s.ok('GET', `/v0/entities/${rita}/edges?predicate=worked_at`)).edges[0];
  const evidence = await s.ok('POST', '/v0/evidence', null, { subject: rita, predicate: 'worked_at', object: harbor, value: shown.value });
  same('View sources names both', ['differs', 'selected'], evidence.sources.map((x) => x.verdict).sort());
  if (corrects('0095')) {
    const terms = (await s.ok('GET', `/v0/entities/${id('person', 'ceo')}/edges?predicate=ceo_of`)).edges.map((e) => e.valid_from.slice(0, 10)).sort();
    same('two dated terms from Wikidata are two periods now', ['1999-01-01', '2008-07-01'], terms);
  }

  await s.ok('POST', '/internal/claims', s.setting('INGEST_TOKEN'), { layer: 'public/manual', worker: g.manual, claims: [
    { subject: { id: rita }, predicate: 'worked_at', object: { id: harbor }, value: { title: 'Advisor', episode: 'third-stay' }, valid_from: '2022-01-01', valid_to: '2023-01-01', source_ref: 'rh:cv-2020', evidence: [{ url: 'https://example.org/rita-2023' }] },
  ] });
  same('a return recorded after the upgrade is a period of its own', [old[0], ['Advisor', '2022-01-01', '2023-01-01']].sort(), (await jobs()).sort());
  const met = await s.ok('POST', '/v0/graph', null, { op: 'overlap', predicate: 'worked_at', via: harbor, from: id('person', 'peer') });
  check('the new graph questions work on old facts', met.results?.length > 0, met);
  const copied = await s.call('GET', '/v0/copy?limit=200');
  if (copied.status === 200) {
    let text = '';
    let next = '';
    do {
      const page = await s.ok('GET', `/v0/copy?limit=200${next && `&after=${encodeURIComponent(next)}`}`, g.tokens.admin);
      text += JSON.stringify(page.entries);
      next = page.next;
    } while (next);
    same('the whole-graph copy for other servers holds nothing private', [], [TEAM_SECRET, GRACE_SECRET, MEMBER_SECRET, 'local:'].filter((x) => text.includes(x)));
  }
}

async function rollbackAndAgain(g, before) {
  const say = `server A`;
  await a.ok('POST', '/v0/edits', g.tokens.grace, { changes: [{ op: 'set', subject: { id: id('company', 'mill') }, predicate: 'description', value: 'Written after the upgrade' }], source: 'https://example.org/late' });
  section(`${say}: rollback`);
  const reads = watchReads(a);
  const back = await a.rebox('rollback', '--yes');
  note('rollback, seconds', { all: back.seconds, 'nobody could read for': await reads() });
  same('rollback succeeds', 0, back.code);
  same('the old version is back', from.version, (await a.ok('GET', '/v0/server')).version);
  checkSame('after the rollback', before, await picture(a, g, before.tables));
  const late = a.backups().filter((f) => f.includes('before-restore')).at(-1);
  const about = manifest(join(a.home, 'backups', late));
  check('what was written after the upgrade is in a backup of its own', about.migrations.split(' ').length === migrationsOf(to).length, about);
  if (wanted.length) {
    const refused = await a.rebox('restore', join(a.home, 'backups', late), '--yes');
    check('which the old version refuses to load', refused.code !== 0 && refused.out.includes('from a newer Rebox'), refused.out);
    note('in the words', refused.out.trim());
  }

  section(`${say}: the upgrade again, while a client keeps writing`);
  const watch = watchReads(a);
  const stop = keepWriting(a, g);
  await sleep(1500);
  const again = await a.rebox('upgrade', to.version);
  await sleep(1000);
  const sent = await stop();
  note('upgrade without a pause, seconds', { all: again.seconds, 'nobody could read for': await watch() });
  same('the second upgrade succeeds', 0, again.code);
  const undo = readFileSync(join(a.home, '.rollback'), 'utf8').match(/^backup=(.*)$/m)[1];
  const switched = sent.findLastIndex((x) => x.status !== 200); // from here on the new version answers
  const accepted = sent.filter((x) => x.status === 200);
  const there = new Set(a.json(`select id from entity where id like 'rbx:person:rh-live%'`).map((r) => r.id));
  same('every write that was accepted is there', [], accepted.filter((x) => !there.has(id('person', x.slug))));
  const dump = run('docker', ['run', '--rm', '-i', '--network', 'none', '--entrypoint', 'bash', a.sql(`select 1`) && run('docker', ['inspect', '-f', '{{.Config.Image}}', a.container('db')]).trim(), '-c', 'cat >/tmp/d && pg_restore -a -t entity -f - /tmp/d'], { input: execFileSync('tar', ['-xOf', undo, 'db.dump'], { maxBuffer: 1 << 30 }) });
  const backedUp = new Set(dump.match(/rbx:person:rh-live\d+/g) ?? []);
  const statuses = {};
  for (const x of sent) statuses[x.status] = (statuses[x.status] ?? 0) + 1;
  const lost = accepted.filter((x) => !backedUp.has(id('person', x.slug)));
  note('writes during that upgrade', { sent: sent.length, 'by answer': statuses, 'accepted by the old version after the backup': lost.filter((x) => sent.indexOf(x) < switched).length, 'accepted by the new version': lost.filter((x) => sent.indexOf(x) > switched).length });
  if (careful) same('no change is accepted between the backup and the switch', [], lost.filter((x) => sent.indexOf(x) < switched));
  const live = `like 'rbx:person:rh-live%'`;
  a.sql(`delete from entity where id ${live}`);
  checkUpgraded(a, g, before, await picture(a, g, before.tables), 'after the second upgrade');

  section(`${say}: getting back what was written after the first upgrade`);
  const recovered = await a.rebox('restore', join(a.home, 'backups', late), '--yes');
  same('the new version loads it', 0, recovered.code);
  const mill = await a.ok('GET', `/v0/entities/${id('company', 'mill')}`);
  check('and the late change is there', JSON.stringify(mill).includes('Written after the upgrade'), mill);
}

async function brokenVersion(g, before) {
  // The database moves to the new schema, and then the server itself does not start.
  place(b.home, broken);
  run('docker', ['build', '-q', '-t', `${API_IMAGE}:${broken.version}`, '-'], { input: `FROM ${API_IMAGE}:${to.version}\nCMD ["node", "-e", "console.error('rehearsal: this version cannot start'); process.exit(1)"]\n` });
  const reads = watchReads(b);
  const at = Date.now();
  const bad = await b.rebox('upgrade', broken.version);
  section('server B: a new version that does not start');
  check('the upgrade fails, and says how to go back', bad.code !== 0 && bad.out.includes('./rebox rollback'), bad.out);
  check('its own message is shown', bad.out.includes('this version cannot start'), bad.out);
  same('the database is on the new schema already', migrationsOf(to).length, Number(b.sql('select count(*) from schema_migrations')));
  const retry = await b.rebox('upgrade', broken.version);
  if (careful) check('the same upgrade can be tried again', retry.code !== 0 && retry.out.includes('Trying again'), retry.out);
  note('trying the same upgrade again', { code: retry.code, says: retry.out.trim() });
  const back = await b.rebox('rollback', '--yes');
  same('rollback after a failed start succeeds', 0, back.code);
  note('a failed start, seconds', { 'until the upgrade gave up': bad.seconds, 'the rollback': back.seconds, 'nobody could read for': await reads(), all: (Date.now() - at) / 1000 });
  same('the old version is back on server B', from.version, (await b.ok('GET', '/v0/server')).version);
  checkSame('after the failed start and the rollback', before, await picture(b, g, before.tables));

  // Going forward from a failure instead: the undo now belongs to the failed version, and the way
  // back is the backup from before the first attempt.
  section('server B: a migration that fails, and a fixed version on top');
  place(b.home, halfway);
  writeFileSync(join(b.home, 'versions', halfway.version, 'db/migrations/9999_rehearsal.sql'), 'select rehearsal_no_such_function();\n');
  run('docker', ['build', '-q', '-t', `${API_IMAGE}:${halfway.version}`, '-f', '-', join(b.home, 'versions', halfway.version, 'db')], { input: `FROM ${API_IMAGE}:${to.version}\nCOPY migrations/9999_rehearsal.sql /app/db/migrations/\n` });
  const half = await b.rebox('upgrade', halfway.version);
  check('a failed migration stops the upgrade', half.code !== 0 && half.out.includes('rehearsal_no_such_function'), half.out);
  const original = readFileSync(join(b.home, '.rollback'), 'utf8').match(/^backup=(.*)$/m)[1];
  place(b.home, to);
  const forward = await b.rebox('upgrade', to.version);
  same('a fixed version starts on what the failed one left', 0, forward.code);
  note('where rollback leads after that', readFileSync(join(b.home, '.rollback'), 'utf8').match(/^version=(.*)$/m)[1]);
  if (careful) same('rollback still leads to the last version that worked', `version=${from.version}\nbackup=${original}\n`, readFileSync(join(b.home, '.rollback'), 'utf8'));
  run('ln', ['-sfn', `versions/${from.version}`, join(b.home, 'current')]);
  const byHand = await b.rebox('restore', original, '--yes');
  same('pointing current at the old version and restoring the first backup goes all the way back', 0, byHand.code);
  checkSame('after going back by hand', before, await picture(b, g, before.tables));
}

const began = Date.now();
let crashed;
try {
  await main();
} catch (e) {
  crashed = e;
  console.error(e);
} finally {
  cleanup();
}
result.seconds = (Date.now() - began) / 1000;
result.passed = !crashed && failed.length === 0;
if (opt.out) writeFileSync(opt.out, `${JSON.stringify(result, null, 2)}\n`);
console.log(`── ${result.checks.length - failed.length} of ${result.checks.length} checks passed in ${Math.round(result.seconds)} seconds${failed.length ? `; failed:\n   ${failed.join('\n   ')}` : ''}`);
process.exit(result.passed ? 0 : 1);
