/**
 * Plays the scenarios in fixtures/graph-quality against the API and says which expectations held.
 * The format is described in fixtures/graph-quality/README.md. Nothing here knows a right answer:
 * those are in the fixtures, written by hand.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADMIN, type setupApp } from './helpers.js';

export const FOLDER = join(dirname(fileURLToPath(import.meta.url)), '../../../fixtures/graph-quality');
export const load = <T>(file: string): T => JSON.parse(readFileSync(join(FOLDER, file), 'utf8')) as T;

type Json = any;
type Server = ReturnType<typeof setupApp>;
export type Measure = 'false_merge' | 'missed_match' | 'false_departure' | 'evidence_mismatch' | 'leak' | 'wrong_answer';
export type Truth = 'same' | 'different' | 'unknown';

interface Entry { on?: string; kind: string; name: string; home?: string }
interface Said { of: string; what: string; to?: string; is?: unknown; with?: object; from?: string; until?: string; quote?: string; withdrawn?: boolean }
type Check = { measures?: Measure } & ({ at: string; is: unknown } | { at: string; set: unknown[] } | { at: string; count: number } | { hides: string[] } | { shows: string[] } | { earlier: [string, string] });
interface Step {
  on?: string;
  // Facts, from a bot (`by: "press"`) or an account (`by: "@mara"`, with `in`).
  by?: string; in?: string; new?: Record<string, Entry>; say?: Said[];
  // A request.
  as?: string | string[]; get?: string; post?: string; patch?: string; body?: Json; status?: number | number[];
  check?: Check[]; save?: Record<string, string>; unknown?: string; answer?: string;
  // Everything else.
  compare?: [string, string]; truth?: Truth;
  source?: { item: string; version: string; checked: string; seen?: string; backs?: { of: string; what: string; by: string } };
  replay?: true; settle?: true; minute?: true;
}
export interface Scenario {
  id: string; category: string; title: string; why: string;
  accounts?: Record<string, string>; entries?: Record<string, Entry>; setup?: Step[]; inputs?: Step[]; then: Step[];
}

/** One expectation in one play. `held` is null where the graph asked a person instead of deciding. */
export interface Outcome { key: string; measure: Measure | null; held: boolean | null; saw?: unknown }
export interface Unknown { question: string; answer: unknown }
export interface Play { order: string; outcomes: Outcome[]; unknowns: Unknown[] }

const admin = { authorization: `Bearer ${ADMIN}` };
const sorted = (xs: unknown[]) => xs.map((x) => JSON.stringify(x ?? null)).sort();

/** `results.*.entity.id`, `sources.0.verdict`, `offers[predicate=name].key`. With `*` or `[…]` the answer is a list. */
export function pick(value: Json, path: string): Json {
  let at: Json[] = [value];
  let many = false;
  for (const part of path.match(/[^.[\]]+|\[[^\]]+\]/g) ?? []) {
    if (part === '*') {
      many = true;
      at = at.flatMap((v) => (Array.isArray(v) ? v : []));
    } else if (part.startsWith('[')) {
      many = true;
      const [field, wanted] = part.slice(1, -1).split('=') as [string, string];
      at = at.flatMap((v) => (Array.isArray(v) ? v : [])).filter((v) => String(pick(v, field)) === wanted);
    } else at = at.map((v) => v?.[part]);
  }
  return many ? at : at[0];
}

let plays = 0;

export class Player {
  constructor(
    private readonly servers: Record<string, Server>,
    private readonly given: Record<string, string> = {},
    /** Waits until one server has all that another has said. */
    private readonly settle: () => Promise<void> = async () => {},
  ) {}

  /** One scenario from nothing, with ids of its own: its inputs in this order, and then twice more. */
  async play(s: Scenario, order: 'as written' | 'reversed'): Promise<Play> {
    const run = `q${process.pid.toString(36)}n${++plays}`;
    const vars = new Map<string, unknown>(Object.entries(this.given));
    const accounts = new Map<string, { id: string; on: string; auth: Record<string, string>; own: string }>();
    const outcomes: Outcome[] = [];
    const unknowns: Unknown[] = [];
    const first = Object.keys(this.servers)[0]!;
    const server = (on?: string) => this.servers[on ?? first]!;

    const fill = (v: Json): Json => {
      if (Array.isArray(v)) return v.map(fill);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]));
      if (typeof v !== 'string') return v;
      const whole = /^\$([a-z]+)$/.exec(v);
      if (whole) {
        if (!vars.has(whole[1]!)) throw new Error(`${s.id}: ${v} is not known`);
        return vars.get(whole[1]!);
      }
      return v.replace(/\$([a-z]+)/g, (_, name: string) => String(fill(`$${name}`))).replace(/\{([a-z]+)\}/g, (_, name: string) => (name === 'run' ? run : accounts.get(name)!.id));
    };
    const layerOf = (who: string, where = 'me') => {
      const [space, source = 'notes'] = where.split('/');
      return space === 'team' ? `firm/${source}` : `user/${accounts.get(who)!.id}/${source}`;
    };
    const fine = (r: { status: number; body: Json }, what: string) => {
      if (r.status >= 300) throw new Error(`${s.id}: ${what}: ${r.status} ${JSON.stringify(r.body)}`);
    };

    const add = async (entries: Record<string, Entry>, by = 'register', on?: string) => {
      for (const [name, e] of Object.entries(entries)) {
        const [who, where] = e.home?.split(' ') ?? [];
        const account = who ? accounts.get(who.slice(1))! : null;
        const id = account ? `local:${e.kind}:${where!.startsWith('team') ? 't-' : account.own}${run}-${name}` : `rbx:${e.kind}:${run}-${name}`;
        vars.set(name, id);
        const claims = [{ subject: { mint: { id, kind: e.kind } }, predicate: 'name', value: fill(e.name), source_ref: 'register' }];
        const to = server(e.on ?? on);
        fine(account ? await to.post('/v0/me/claims', { layer: layerOf(who!.slice(1), where), claims }, account.auth) : await to.write(`public/${by}`, claims), name);
      }
    };

    const say = async (step: Step) => {
      const by = step.by!;
      const claims = (step.say ?? []).map((f) => ({
        subject: { id: fill(f.of) },
        predicate: f.what,
        ...(f.to ? { object: { id: fill(f.to) }, value: fill(f.with ?? null) } : { value: fill(f.is) }),
        valid_from: f.from,
        valid_to: f.until,
        source_ref: by.replace('@', ''),
        ...(f.quote ? { evidence: [{ url: `https://${by}.example/article`, quote: f.quote }] } : {}),
        ...(f.withdrawn ? { retract: true } : {}),
      }));
      const to = server(step.on);
      const who = by.startsWith('@') ? by.slice(1) : null;
      fine(who ? await to.post('/v0/me/claims', { layer: layerOf(who, step.in), claims }, accounts.get(who)!.auth) : await to.write(`public/${by}`, claims), 'facts');
    };

    /** What the worker keeps about a page it read (claim_origin, raw_record), as in periods.test.ts. */
    const source = async (step: Step) => {
      const { item, version, checked, seen, backs } = step.source!;
      const { owner } = server(step.on);
      const key = `${run}-${item}`;
      await owner`insert into raw_record (layer_id, source, external_id, content_hash, store_key, fetched_at, checked_at)
        values ('public', 'quality', ${key}, ${version}, 'nowhere', ${seen ?? checked}, ${checked})
        on conflict (layer_id, source, external_id) do update set content_hash = excluded.content_hash, checked_at = excluded.checked_at`;
      if (!backs) return;
      const rows = await owner`insert into claim_origin (claim_id, layer_id, version_at, source, external_id, content_hash, observed_at)
        select id, layer_id, updated_at, 'quality', ${key}, ${version}, ${seen ?? checked} from claim
        where layer_id = ${`public/${backs.by}`} and subject = ${fill(backs.of)} and predicate = ${backs.what} returning 1`;
      if (rows.length !== 1) throw new Error(`${s.id}: the source backs ${rows.length} facts`);
    };

    const look = (check: Check, body: Json): { held: boolean; saw: unknown } => {
      if ('hides' in check || 'shows' in check) {
        const text = JSON.stringify(body);
        const words = fill('hides' in check ? check.hides : check.shows) as string[];
        const found = words.filter((w) => text.includes(w));
        return 'hides' in check ? { held: !found.length, saw: found } : { held: found.length === words.length, saw: found };
      }
      if ('earlier' in check) {
        const [a, b] = check.earlier.map((p) => pick(body, p)) as [string, string];
        return { held: !!a && !!b && Date.parse(a) < Date.parse(b), saw: [a, b] };
      }
      const saw = pick(body, check.at);
      if ('count' in check) return { held: Array.isArray(saw) && saw.length === check.count, saw: Array.isArray(saw) ? saw.length : saw };
      if ('set' in check) return { held: Array.isArray(saw) && JSON.stringify(sorted(saw)) === JSON.stringify(sorted(fill(check.set))), saw };
      return { held: saw !== undefined && JSON.stringify(saw) === JSON.stringify(fill(check.is)), saw };
    };

    const ask = async (step: Step, key: string) => {
      const method = step.get ? 'GET' : step.post ? 'POST' : 'PATCH';
      const path = fill((step.get ?? step.post ?? step.patch)!) as string;
      const wanted = [step.status ?? 200].flat();
      for (const who of [step.as ?? ''].flat()) {
        const auth = who.startsWith('@') ? accounts.get(who.slice(1))!.auth : who.startsWith('key:') ? { authorization: `Bearer ${fill(who.slice(4))}` } : undefined;
        const to = server(step.on);
        const r = method === 'GET' ? await to.get(path, auth) : method === 'POST' ? await to.post(path, fill(step.body ?? {}), auth) : await to.patch(path, fill(step.body ?? {}), auth);
        const mark = `${key}${who ? ` ${who.replace(/^key:.*/, 'app key')}` : ''}`;
        if (!wanted.includes(r.status)) outcomes.push({ key: `${mark} status`, measure: null, held: false, saw: [r.status, r.body] });
        for (const [i, check] of (step.check ?? []).entries()) outcomes.push({ key: `${mark} check ${i + 1}`, measure: check.measures ?? null, ...look(check, r.body) });
        if (step.unknown) unknowns.push({ question: step.unknown, answer: step.answer ? pick(r.body, step.answer) : r.body });
        for (const [name, at] of Object.entries(step.save ?? {})) vars.set(name, pick(r.body, at) ?? null);
      }
    };

    const compare = (step: Step, key: string) => {
      const [a, b] = step.compare!.map((x) => fill(x));
      const joined = a === null || b === null ? null : a === b;
      if (step.truth === 'unknown') unknowns.push({ question: `Is ${step.compare!.join(' ')} one?`, answer: joined });
      else outcomes.push({ key, measure: step.truth === 'same' ? 'missed_match' : 'false_merge', held: joined === null ? null : joined === (step.truth === 'same'), saw: joined === null ? 'asked' : joined ? 'joined' : 'apart' });
    };

    const inputs = order === 'reversed' ? [...(s.inputs ?? [])].reverse() : (s.inputs ?? []);
    const go = async (step: Step, key: string): Promise<void> => {
      if (step.new) await add(step.new, step.by, step.on);
      if (step.say) await say(step);
      else if (step.source) await source(step);
      else if (step.compare) compare(step, key);
      else if (step.settle) await this.settle();
      // Private contacts are joined with public entries at most once a minute (CONTRACTS §21).
      else if (step.minute) for (const t of Object.values(this.servers)) await t.owner`update crm_space set reconciled_at = now() - interval '61 seconds'`;
      else if (step.replay) for (const x of inputs) await go(x, key);
      else if (step.get ?? step.post ?? step.patch) await ask(step, key);
      else throw new Error(`${s.id}: what is ${JSON.stringify(step)}?`);
    };

    for (const [name, role] of Object.entries(s.accounts ?? {})) {
      const [on, as] = role.includes(':') ? (role.split(':') as [string, string]) : [first, role];
      const made = await server(on).post('/v0/admin/users', { id: `${name}_${run}`, name, role: as }, admin);
      fine(made, name);
      const auth = { authorization: `Bearer ${made.body.token}` };
      accounts.set(name, { id: made.body.id, on, auth, own: (await server(on).get('/v0/server', auth)).body.you.local_ids });
    }
    // A vocabulary comes before the entries that need it.
    const [words, rest] = [(s.setup ?? []).filter((x) => x.post === '/v0/vocabulary'), (s.setup ?? []).filter((x) => x.post !== '/v0/vocabulary')];
    for (const step of words) await go(step, 'setup');
    await add(s.entries ?? {});
    for (const [i, step] of rest.entries()) await go(step, `setup ${i + 1}`);
    for (let n = 0; n < 3; n++) for (const step of inputs) await go(step, `input ${s.inputs!.indexOf(step) + 1}`);
    for (const [i, step] of s.then.entries()) await go(step, `step ${i + 1}`);
    return { order, outcomes, unknowns };
  }
}

export interface Result { id: string; category: string; title: string; failed: string[]; plays: Play[] }

export const failedIn = (plays: Play[]) => [...new Set(plays.flatMap((p) => p.outcomes.filter((o) => o.held === false).map((o) => o.key)))].sort();

/** For fixtures/graph-quality/report.mjs. */
export function save(name: string, results: Result[]) {
  const folder = process.env.GRAPH_QUALITY_OUT;
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${name}.json`), `${JSON.stringify({ results }, null, 1)}\n`);
}
