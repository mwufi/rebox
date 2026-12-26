/**
 * Monitors that go on with the browser closed (CONTRACTS §29): someone asks for the departures from a
 * list, closes the app, and finds each of them once when they come back.
 *
 * Every run asks the ordinary monitor question (graph/operations.ts) as its owner is allowed to see the
 * graph at that moment, and compares the answer with the events it knows. Reading them asks it again, so
 * an event is shown only while its owner can still see the link, the date and the list it came from.
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { readView, type GraphRole, type Principal } from './auth.js';
import { idParam, newId, parse } from './crm/util.js';
import { decodeCursor, encodeCursor } from './cursor.js';
import { NO_VIEW, type Db, type Tx, type View } from './db.js';
import { canonicalIds, entityRefs, type EntityRef } from './entities.js';
import { ApiError, badRequest, conflict, notFound } from './errors.js';
import { episode } from './fold.js';
import { graphOperation, type GraphRequest } from './graph/operations.js';
import { concerns, parsePlace, placeText, startAt, type Place } from './live.js';
import { dateRange } from './query.js';
import type { Fact } from './views.js';
import type { VocabCache } from './vocab.js';

export interface MonitorDeps {
  db: Db;
  vocab: VocabCache;
  log?: (line: Record<string, unknown>) => void;
  /** Instead of the database's clock, in tests. */
  now?: () => Date;
}

const MINUTE = 60_000;
/** A monitor is looked at once a minute at most. */
const EVERY_MS = MINUTE;
/** Without a change in the feed it is still asked again after this long: dates come round, and roles change. */
const WHOLE_MS = 60 * MINUTE;
/** After an answer that was not whole: the first, second, … time in a row. */
const RETRY_MS = [1, 5, 15, 60].map((m) => m * MINUTE);
/** Longer than a run takes. Whoever holds a monitor and dies loses it after this. */
const LEASE_MS = 5 * MINUTE;
/** A fact counts from when it was written, but is seen once its transaction is over; none lasts this long. */
const LATE_MS = 60 * MINUTE;
/** How long an event that is no longer true is remembered, so that it is not news again if it comes back. */
const KEEP_GONE_DAYS = 180;
/** As many links as one question reads (graph/links.ts), so that only a read cut short makes an answer partial. */
const ALL = 12_000;
const MAX_PER_ACCOUNT = 20;

const layerOf = (account: string) => `user/${account}/monitors`;
const own = (account: string): View => ({ visible: [layerOf(account)], writable: [layerOf(account)] });

type Question = Extract<GraphRequest, { op: 'monitor' }>;
/** What is kept of a question; the rest is the server's to say. */
interface Kept {
  network: { list: string };
  predicate: string;
  event: 'started' | 'ended';
  during: { from?: string | null; to?: string | null };
}

interface Row {
  id: string;
  account_id: string;
  question: Kept;
  paused: boolean;
  started_at: Date;
  completed_at: Date | null;
  checked_at: Date | null;
  place: string | null;
  answer: 'waiting' | 'complete' | 'partial' | 'failed' | 'unavailable';
  tries: number;
  created_at: Date;
}

interface EventRow {
  id: string;
  subject: string;
  object: string;
  episode: string;
  event_at: Date;
  noticed_at: Date;
  silent: boolean;
  read_at: Date | null;
  gone_at: Date | null;
}

export interface MonitorOut {
  id: string;
  question: { op: 'monitor' } & Kept;
  list: EntityRef | null;
  state: 'active' | 'paused';
  answer: Row['answer'];
  created_at: string;
  checked_at: string | null;
  /** Null when it cannot be told. With `answer: partial` there may be more. */
  unread: number | null;
}

export interface EventOut {
  id: string;
  event_at: string;
  noticed_at: string;
  read: boolean;
  entity: EntityRef;
  facts: Fact[];
}

const clock = async (deps: MonitorDeps, tx: Tx): Promise<Date> => deps.now?.() ?? (await tx<[{ at: Date }]>`select now() as at`)[0].at;
const later = (at: Date, ms: number) => new Date(at.getTime() + ms);

// ---------------------------------------------------------------- what can be asked

const RELATIVE = /^(now|today|week|month|year)\b/;
const body = z.object({
  question: z.object({
    op: z.literal('monitor'),
    network: z.object({ list: z.string().min(1).max(240) }).strict(),
    predicate: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
    event: z.enum(['started', 'ended']),
    during: dateRange,
  }).strict(),
}).strict();

/** What the graph can answer once but the server does not follow, said in words. */
function requireSupported(input: unknown): void {
  const q = (input as { question?: Record<string, unknown> } | null)?.question;
  if (!q || typeof q !== 'object') return;
  const network = q.network as Record<string, unknown> | undefined;
  if (q.op !== 'monitor') throw badRequest('question.op: only a monitor can be followed');
  if (network && typeof network === 'object' && !('list' in network)) throw badRequest('question.network: only a list can be followed; save the entries to a list first');
  if (q.event === 'updated') throw badRequest('question.event: only started and ended can be followed');
  if ('since' in q) throw badRequest('question.since: leave it out; the server keeps track of what is new');
  const during = q.during as { from?: unknown; to?: unknown } | null | undefined;
  const dates = during && typeof during === 'object' ? [during.from, during.to].filter((d) => d != null) : [];
  if (dates.some((d) => typeof d === 'string' && RELATIVE.test(d))) throw badRequest('question.during: a date that moves, such as today-7d, cannot be followed; give a fixed date');
  if (!dates.length) throw badRequest('question.during: say which dates count, with a fixed from, to or both');
}

const questionOf = (k: Kept): Question => ({ op: 'monitor', network: k.network, predicate: k.predicate, event: k.event, during: k.during, limit: ALL });

// ---------------------------------------------------------------- the answer against what is known

type Answer = Awaited<ReturnType<typeof graphOperation>>;
interface Match {
  entity: EntityRef;
  subject: string;
  object: string;
  episode: string;
  event_at: Date;
  noticed_at: Date;
  facts: Fact[];
}

const matchesOf = (answer: Answer): Match[] =>
  (answer.results as { entity: EntityRef; event_at: string; noticed_at: string; facts: Fact[] }[]).map((r) => ({
    entity: r.entity, subject: r.facts[0]!.subject.id, object: r.facts[0]!.object!.id, episode: episode(r.facts[0]!.value),
    event_at: new Date(r.event_at), noticed_at: new Date(r.noticed_at), facts: r.facts,
  }));

/**
 * Which known event each match is. One period of a link ends once: another date for an end that never went
 * away is a correction of it. After a whole answer without that end (the person was there after all, or came
 * back), another date is another event.
 */
async function reconcile(tx: Tx, rows: readonly EventRow[], matches: readonly Match[]): Promise<{ pairs: { match: Match; row: EventRow | null }[]; missing: EventRow[] }> {
  // An entry may have been merged into another since.
  const now = await canonicalIds(tx, [...new Set(rows.flatMap((r) => [r.subject, r.object]))]);
  const key = (r: { subject: string; object: string; episode: string }) => JSON.stringify([now.get(r.subject) ?? r.subject, now.get(r.object) ?? r.object, r.episode]);
  const known = new Map<string, EventRow[]>();
  // Where a merge made two into one, having read either is having read it.
  for (const r of [...rows].sort((a, b) => Number(b.read_at !== null) - Number(a.read_at !== null))) known.set(key(r), [...(known.get(key(r)) ?? []), r]);
  const used = new Set<EventRow>();
  const pairs = matches.map((match) => {
    const same = known.get(key(match)) ?? [];
    const row = same.find((r) => r.event_at.getTime() === match.event_at.getTime()) ?? same.find((r) => !r.gone_at) ?? null;
    if (row) used.add(row);
    return { match, row };
  });
  return { pairs, missing: rows.filter((r) => !r.gone_at && !used.has(r)) };
}

const eventsOf = (tx: Tx, monitor: string) =>
  tx<EventRow[]>`select id, subject, object, episode, event_at, noticed_at, silent, read_at, gone_at from monitor_event where monitor_id = ${monitor} order by id`;

/** A list that cannot be read, or a relationship this graph no longer has. */
const isUnavailable = (err: unknown) => err instanceof ApiError && (err.status === 400 || err.status === 404);

function logFailure(deps: MonitorDeps, monitor: string, err: unknown) {
  deps.log?.({ at: new Date().toISOString(), level: 'error', msg: 'a monitor failed', monitor, error: err instanceof Error ? err.message : String(err) });
}

// ---------------------------------------------------------------- the owner's side

async function load(tx: Tx, account: string, id: string): Promise<Row> {
  const [row] = await tx<Row[]>`select * from monitor where layer_id = ${layerOf(account)} and id = ${parse(idParam, id)}`;
  if (!row) throw notFound('no such monitor');
  return row;
}

/** A monitor and its events as its owner may see them now. */
async function inspect(deps: MonitorDeps, p: Principal, m: Row): Promise<{ monitor: MonitorOut; events: EventOut[] }> {
  const out: MonitorOut = {
    id: m.id,
    question: { op: 'monitor', ...m.question },
    list: null,
    state: m.paused ? 'paused' : 'active',
    answer: m.answer,
    created_at: m.created_at.toISOString(),
    checked_at: m.checked_at?.toISOString() ?? null,
    unread: null,
  };
  try {
    const vocab = await deps.vocab.get();
    return await deps.db.withView(await readView(deps.db, p), async (tx) => {
      const id = (await canonicalIds(tx, [m.question.network.list])).get(m.question.network.list);
      const list = id && (await entityRefs(tx, [id])).get(id);
      if (!list || list.kind !== 'list') return { monitor: { ...out, answer: 'unavailable' as const }, events: [] };
      out.list = list;
      // It could not be read when the server last looked, and can be now.
      if (out.answer === 'unavailable') out.answer = 'waiting';
      const rows = await eventsOf(tx, m.id);
      if (!rows.some((r) => !r.silent && !r.gone_at)) return { monitor: { ...out, unread: 0 }, events: [] };
      const answer = await graphOperation(tx, vocab, questionOf(m.question), deps.now?.());
      const { pairs } = await reconcile(tx, rows, matchesOf(answer));
      const events = pairs
        .flatMap(({ match, row }): EventOut[] => row && !row.silent && !row.gone_at
          ? [{ id: row.id, event_at: match.event_at.toISOString(), noticed_at: row.noticed_at.toISOString(), read: row.read_at !== null, entity: match.entity, facts: match.facts }]
          : [])
        .sort((a, b) => b.noticed_at.localeCompare(a.noticed_at) || (a.id < b.id ? -1 : 1));
      if (answer.truncated) out.answer = 'partial';
      return { monitor: { ...out, unread: events.filter((e) => !e.read).length }, events };
    });
  } catch (err) {
    if (isUnavailable(err)) return { monitor: { ...out, list: null, answer: 'unavailable' }, events: [] };
    logFailure(deps, m.id, err);
    return { monitor: { ...out, list: null, answer: 'failed' }, events: [] };
  }
}

export async function listMonitors(deps: MonitorDeps, p: Principal): Promise<MonitorOut[]> {
  const rows = await deps.db.withView(own(p.viewer!), (tx) => tx<Row[]>`select * from monitor where layer_id = ${layerOf(p.viewer!)} order by created_at, id`);
  const out: MonitorOut[] = [];
  for (const m of rows) out.push((await inspect(deps, p, m)).monitor);
  return out;
}

export async function readMonitor(deps: MonitorDeps, p: Principal, id: string): Promise<MonitorOut> {
  return (await inspect(deps, p, await deps.db.withView(own(p.viewer!), (tx) => load(tx, p.viewer!, id)))).monitor;
}

export async function addMonitor(deps: MonitorDeps, p: Principal, input: unknown): Promise<{ monitor: MonitorOut; made: boolean }> {
  requireSupported(input);
  const { op: _, ...given } = parse(body, input).question;
  const account = p.viewer!;
  const vocab = await deps.vocab.get();
  const question: Kept = await deps.db.withView(await readView(deps.db, p), async (tx) => {
    // Refused here if it cannot be answered: no such list for this caller, or no such relationship.
    await graphOperation(tx, vocab, { ...questionOf(given), limit: 1 }, deps.now?.());
    const { from, to } = given.during;
    return { ...given, during: { ...(from ? { from } : {}), ...(to ? { to } : {}) }, network: { list: (await canonicalIds(tx, [given.network.list])).get(given.network.list)! } };
  });
  const layer = layerOf(account);
  const { id, made } = await deps.db.withView(own(account), async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended(${layer}, 0))`;
    const [same] = await tx<{ id: string }[]>`select id from monitor where layer_id = ${layer} and question = ${tx.json(question as never)}::jsonb`;
    if (same) return { id: same.id, made: false };
    const [count] = await tx<{ n: number }[]>`select count(*)::int as n from monitor where layer_id = ${layer}`;
    if (count!.n >= MAX_PER_ACCOUNT) throw conflict(`at most ${MAX_PER_ACCOUNT} monitors; stop one you no longer need`);
    await tx`insert into layer (id, scope, owner, source, status) values (${layer}, 'user', ${account}, 'monitors', 'ready') on conflict (id) do nothing`;
    const at = await clock(deps, tx);
    const fresh = newId();
    await tx`
      insert into monitor (id, layer_id, account_id, question, started_at, next_at)
      values (${fresh}, ${layer}, ${account}, ${tx.json(question as never)}, ${at}, ${at})`;
    return { id: fresh, made: true };
  });
  return { monitor: await readMonitor(deps, p, id), made };
}

const patch = z.object({ paused: z.boolean() }).strict();

/** Pausing also turns away the answer of a run that is under way. After a pause it goes on from where it was. */
export async function setPaused(deps: MonitorDeps, p: Principal, id: string, input: unknown): Promise<MonitorOut> {
  const { paused } = parse(patch, input);
  await deps.db.withView(own(p.viewer!), async (tx) => {
    const m = await load(tx, p.viewer!, id);
    if (m.paused === paused) return;
    await tx`update monitor set paused = ${paused}, next_at = ${await clock(deps, tx)}, tries = 0, leased_by = null, leased_until = null where id = ${m.id}`;
  });
  return readMonitor(deps, p, id);
}

export async function removeMonitor(deps: MonitorDeps, p: Principal, id: string): Promise<void> {
  await deps.db.withView(own(p.viewer!), async (tx) => tx`delete from monitor where id = ${(await load(tx, p.viewer!, id)).id}`);
}

const page = z.object({
  unread: z.enum(['true', 'false']).optional(),
  limit: z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.number().min(1).max(100)).default(50),
  cursor: z.string().max(300).optional(),
});
type After = [noticed_at: string, id: string];
const isAfter = (v: unknown): v is After => Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'string');

export async function monitorEvents(deps: MonitorDeps, p: Principal, id: string, query: Record<string, string | undefined>): Promise<{ monitor: MonitorOut; events: EventOut[]; next: string | null }> {
  const q = parse(page, query);
  const after = decodeCursor(q.cursor, isAfter);
  const { monitor, events } = await inspect(deps, p, await deps.db.withView(own(p.viewer!), (tx) => load(tx, p.viewer!, id)));
  const left = events.filter((e) => (q.unread !== 'true' || !e.read) && (!after || e.noticed_at < after[0] || (e.noticed_at === after[0] && e.id > after[1])));
  const shown = left.slice(0, q.limit);
  const last = shown.at(-1);
  return { monitor, events: shown, next: left.length > shown.length && last ? encodeCursor([last.noticed_at, last.id] satisfies After) : null };
}

const read = z.object({ events: z.array(idParam).min(1).max(100), read: z.boolean().default(true) }).strict();

/** Only the events that are named: what the reader was not shown stays unread. */
export async function markRead(deps: MonitorDeps, p: Principal, id: string, input: unknown): Promise<MonitorOut> {
  const { events, read: on } = parse(read, input);
  await deps.db.withView(own(p.viewer!), async (tx) => {
    const m = await load(tx, p.viewer!, id);
    await tx`
      update monitor_event set read_at = ${on ? await clock(deps, tx) : null}
      where monitor_id = ${m.id} and id = any(${events}::text[]) and (read_at is null) = ${on}`;
  });
  return readMonitor(deps, p, id);
}

// ---------------------------------------------------------------- the server's side

interface Due extends Row {
  role: GraphRole;
  lease: string;
}

/** The next monitor to look at, now held by this run. Only those of accounts that are still let in. */
async function nextDue(deps: MonitorDeps): Promise<Due | undefined> {
  const accounts = await deps.db.withView(NO_VIEW, (tx) => tx<{ id: string; role: GraphRole }[]>`select id, role from account where status = 'active'`);
  const layers = accounts.map((a) => layerOf(a.id));
  const lease = randomBytes(8).toString('hex');
  const [due] = await deps.db.withView({ visible: layers, writable: layers }, async (tx) => {
    const at = await clock(deps, tx);
    return tx<Row[]>`
      update monitor set leased_by = ${lease}, leased_until = ${later(at, LEASE_MS)}
      where id = (
        select id from monitor
        where not paused and next_at <= ${at} and (leased_until is null or leased_until <= ${at})
        order by next_at, id limit 1 for update skip locked)
      returning *`;
  });
  return due && { ...due, role: accounts.find((a) => a.id === due.account_id)!.role, lease };
}

/** Lets go of a monitor, saving how it went, if this run still holds it. */
const release = (tx: Tx, m: Due, set: Partial<Pick<Row, 'completed_at' | 'checked_at' | 'place' | 'answer' | 'tries'>> & { next_at: Date }) =>
  tx`update monitor set ${tx({ ...set, leased_by: null, leased_until: null })} where id = ${m.id} and leased_by = ${m.lease} and not paused`;

const again = (m: Due, at: Date) => ({ tries: m.tries + 1, next_at: later(at, RETRY_MS[Math.min(m.tries, RETRY_MS.length - 1)]!) });

/** The answer as its owner may see it now, or null when nothing has happened that could have changed the last one. */
async function ask(deps: MonitorDeps, m: Due): Promise<{ at: Date; place: Place; answer: Answer | null }> {
  const vocab = await deps.vocab.get();
  const view = await readView(deps.db, { role: 'user', viewer: m.account_id, graphRole: m.role });
  // Read only, and saved in a transaction of its own: one that writes holds back the live stream (§26).
  return deps.db.withView(view, async (tx) => {
    const at = await clock(deps, tx);
    const from = m.place ? parsePlace(m.place) : null;
    const { reset } = await startAt(tx, from);
    const { place } = await startAt(tx, null);
    const { network, predicate } = m.question;
    if (from && !reset && m.answer === 'complete' && m.completed_at!.getTime() > at.getTime() - WHOLE_MS && !(await concerns(tx, from, network.list, predicate))) return { at, place, answer: null };
    const answer = await graphOperation(tx, vocab, questionOf(m.question), at);
    return { at, place, answer };
  });
}

async function save(deps: MonitorDeps, m: Due, at: Date, place: Place, answer: Answer): Promise<void> {
  const view = await readView(deps.db, { role: 'user', viewer: m.account_id, graphRole: m.role });
  const layer = layerOf(m.account_id);
  await deps.db.withView({ visible: view.visible, writable: [layer] }, async (tx) => {
    const [held] = await tx`select 1 from monitor where id = ${m.id} and leased_by = ${m.lease} and not paused for update`;
    if (!held) return;
    const { pairs, missing } = await reconcile(tx, await eventsOf(tx, m.id), matchesOf(answer));
    // What was known when it was asked for, or by the last whole answer, is not news: someone was added to
    // the list, or a second source now says the same.
    const old = Math.max(m.started_at.getTime(), (m.completed_at?.getTime() ?? 0) - LATE_MS);
    const fresh = pairs.filter((x) => !x.row).map(({ match: e }) => ({
      id: newId(), subject: e.subject, object: e.object, episode: e.episode, event_at: e.event_at, noticed_at: e.noticed_at, silent: e.noticed_at.getTime() <= old,
    }));
    await tx`
      insert into monitor_event (id, monitor_id, layer_id, subject, object, episode, event_at, noticed_at, silent)
      select x.id, ${m.id}, ${layer}, x.subject, x.object, x.episode, x.event_at, x.noticed_at, x.silent
      from jsonb_to_recordset(${tx.json(fresh as never)}::jsonb) as x(id text, subject text, object text, episode text, event_at timestamptz, noticed_at timestamptz, silent boolean)`;
    for (const { match, row } of pairs) {
      if (row && (row.gone_at || row.event_at.getTime() !== match.event_at.getTime())) await tx`update monitor_event set event_at = ${match.event_at}, gone_at = null where id = ${row.id}`;
    }
    // A partial answer says nothing about what is not in it, and does not count as having got this far.
    if (answer.truncated) return void (await release(tx, m, { answer: 'partial', place: null, ...again(m, at) }));
    await tx`update monitor_event set gone_at = ${at} where id = any(${missing.map((r) => r.id)}::text[])`;
    await tx`delete from monitor_event where monitor_id = ${m.id} and gone_at < ${later(at, -KEEP_GONE_DAYS * 24 * 60 * MINUTE)}`;
    await release(tx, m, { answer: 'complete', completed_at: at, checked_at: at, place: placeText(place), tries: 0, next_at: later(at, EVERY_MS) });
  });
}

async function run(deps: MonitorDeps, m: Due): Promise<void> {
  try {
    const { at, place, answer } = await ask(deps, m);
    if (answer) await save(deps, m, at, place, answer);
    else await deps.db.withView(own(m.account_id), (tx) => release(tx, m, { checked_at: at, place: placeText(place), next_at: later(at, EVERY_MS) }));
  } catch (err) {
    if (!isUnavailable(err)) logFailure(deps, m.id, err);
    await deps.db.withView(own(m.account_id), async (tx) =>
      release(tx, m, { answer: isUnavailable(err) ? 'unavailable' : 'failed', place: null, ...again(m, await clock(deps, tx)) }));
  }
}

/** Looks at every monitor that is due, one after another. Any number of processes may do so at once. */
export async function runDue(deps: MonitorDeps, signal?: AbortSignal): Promise<number> {
  let n = 0;
  while (!signal?.aborted) {
    const due = await nextDue(deps);
    if (!due) break;
    await run(deps, due);
    n++;
  }
  return n;
}

export function watchMonitors(deps: MonitorDeps, everyMs = 15_000): () => Promise<void> {
  const over = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> = Promise.resolve();
  const plan = (ms: number) => {
    if (over.signal.aborted) return;
    timer = setTimeout(() => {
      running = runDue(deps, over.signal)
        .catch((err: unknown) => deps.log?.({ at: new Date().toISOString(), level: 'error', msg: 'looking after monitors failed', error: err instanceof Error ? err.message : String(err) }))
        .then(() => plan(everyMs));
    }, ms);
    timer.unref();
  };
  plan(0);
  return async () => {
    over.abort();
    clearTimeout(timer);
    await running;
  };
}
