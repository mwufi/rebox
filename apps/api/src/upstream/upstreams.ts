/**
 * The public graphs this one keeps a live copy of (CONTRACTS §28): adding and removing them, and the
 * loop that copies each once and then goes on with what changes.
 */
import { randomBytes, randomInt } from 'node:crypto';
import type { Principal } from '../auth.js';
import { newId } from '../crm/util.js';
import { NO_VIEW, type Db, type Tx, type View } from '../db.js';
import { declare, type Clash } from '../declare.js';
import { ApiError, badRequest, conflict, notFound } from '../errors.js';
import type { Identity } from '../identity.js';
import { META, OWN, predicate, type PredicateIn } from '../routes/vocabulary.js';
import type { VocabCache } from '../vocab.js';
import { applyEntries, forget, mergedInto, missingBetween, type Copy } from './apply.js';
import { originOf, remoteAt, UpstreamError, type Card, type Remote } from './client.js';

export interface UpstreamDeps {
  db: Db;
  vocab: VocabCache;
  identity: () => Promise<Identity>;
  /** Development only: addresses may be http and lead to this machine. */
  local: boolean;
}

export interface UpstreamRow {
  id: string;
  address: string;
  server_id: string;
  server_key: string;
  name: string;
  layer_id: string;
  worker_id: string;
  /** Null until it is followed for the first time since names are borrowed (migration 0200). */
  names_worker_id: string | null;
  copy_format: number;
  copy_after: string | null;
  cursor: string | null;
  copied: number;
  heard_at: Date | null;
  error: string | null;
  skipped: Clash[];
  ending: boolean;
  created_at: Date;
  /** An app key there, for sending facts back (send.ts). */
  key: string | null;
  key_name: string | null;
  key_can: 'suggest' | 'publish' | null;
  key_error: string | null;
  kinds: string[];
  fields: string[];
}

/** Above every bot here: it is what a whole graph agreed on. Below people, whose trust is 1. */
const TRUST = 0.9;
/** Entries asked for in one go. */
const BATCH = 200;

const copyOf = (u: UpstreamRow, names: string, self: string): Copy => ({ layer: u.layer_id, worker: u.worker_id, names, self, origin: u.address });
export const pinOf = (u: Pick<UpstreamRow, 'server_id' | 'server_key'>) => ({ id: u.server_id, key: u.server_key });

/** What went wrong over there, as an answer to a request here. */
export const refused = (err: unknown): unknown => (err instanceof UpstreamError ? badRequest(err.message) : err);

export async function loadUpstream(tx: Tx, id: string): Promise<UpstreamRow> {
  const [row] = await tx<UpstreamRow[]>`select * from upstream where id = ${id} and not ending`;
  if (!row) throw notFound('this graph does not follow that one');
  return row;
}

export function present(u: UpstreamRow) {
  return {
    id: u.id,
    name: u.name,
    address: u.address,
    layer: u.layer_id,
    state: u.ending ? 'ending' : u.error ? 'stuck' : u.copy_after !== null ? 'copying' : 'live',
    copied: u.copied,
    heard_at: u.heard_at?.toISOString() ?? null,
  };
}

export async function listUpstreams(db: Db): Promise<UpstreamRow[]> {
  return db.withView(NO_VIEW, (tx) => tx<UpstreamRow[]>`select * from upstream order by created_at, id`);
}

const slugOf = (name: string) => name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-$/, '') || 'graph';

/** Starts following the graph at an address. `record` runs in the same transaction. */
export async function addUpstream(deps: UpstreamDeps, p: Principal, address: string, record: (tx: Tx, u: UpstreamRow) => Promise<void>): Promise<UpstreamRow> {
  let card: Card;
  let origin: string;
  try {
    origin = originOf(address, deps.local);
    card = await remoteAt(origin, deps.local).card();
  } catch (err) {
    throw refused(err);
  }
  if (card.id === (await deps.identity()).id) throw badRequest('this is the address of this graph itself');
  if (!(await deps.vocab.get()).predicates.has('name')) throw new ApiError(409, 'needs_template', 'the owner has to pick a template first');
  const made = await deps.db.withView(NO_VIEW, async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended('rebox.upstream', 0))`;
    const [known] = await tx<{ ending: boolean }[]>`select ending from upstream where server_id = ${card.id}`;
    if (known) throw conflict(known.ending ? `the last copy of ${card.name} is still being taken out; try again in a minute` : `this graph already follows ${card.name}`);
    const taken = new Set((await tx<{ source: string }[]>`select source from layer union select source from worker`).map((r) => r.source));
    let source = slugOf(card.name);
    for (let n = 2; taken.has(source); n++) source = `${slugOf(card.name)}-${n}`;
    const layer = `public/${source}`;
    const worker = `${source}-connector-${String(randomInt(0, 1_000_000)).padStart(6, '0')}`;
    await tx`insert into layer (id, scope, source, status) values (${layer}, 'public', ${source}, 'syncing')`;
    await tx`
      insert into worker (id, kind, source, trust, layers, description)
      values (${worker}, 'connector', ${source}, ${TRUST}, ${[layer]}, ${`Keeps a copy of ${card.name}, ${origin}`})`;
    const [row] = await tx<UpstreamRow[]>`
      insert into upstream (id, address, server_id, server_key, name, layer_id, worker_id, created_by)
      values (${newId()}, ${origin}, ${card.id}, ${card.key}, ${card.name}, ${layer}, ${worker}, ${p.viewer ?? p.role}) returning *`;
    await record(tx, row!);
    return row!;
  });
  deps.db.invalidatePublicLayers();
  return made;
}

/** Whoever follows it stops and takes the copy out; until then it is shown as ending. */
export async function endUpstream(db: Db, id: string, record: (tx: Tx, u: UpstreamRow) => Promise<void>): Promise<void> {
  await db.withView(NO_VIEW, async (tx) => {
    const u = await loadUpstream(tx, id);
    await tx`update upstream set ending = true, error = null where id = ${id}`;
    await record(tx, u);
  });
}

/** Their words, as far as they fit here: a field that has another shape here is left out and named. */
async function learnWords(deps: UpstreamDeps, u: UpstreamRow, remote: Remote, card: Card): Promise<Clash[]> {
  const kinds = card.kinds.filter((k) => !OWN.includes(k));
  const odd: Clash[] = [];
  const wanted: PredicateIn[] = [];
  for (const raw of await remote.predicates()) {
    const p = raw as { id?: unknown; subject_kinds?: unknown; object_kind?: unknown; meta?: Record<string, unknown> };
    if (p.meta?.private) continue;
    const subjects = Array.isArray(p.subject_kinds) ? (p.subject_kinds.includes('*') ? kinds : p.subject_kinds.filter((k) => kinds.includes(k as string))) : [];
    if (!subjects.length || (typeof p.object_kind === 'string' && OWN.includes(p.object_kind))) continue;
    const r = predicate.safeParse({ ...p, subject_kinds: subjects.slice(0, 30), meta: Object.fromEntries(Object.entries(p.meta ?? {}).filter(([k]) => META.includes(k))) });
    if (r.success) wanted.push(r.data);
    else odd.push({ id: String(p.id).slice(0, 100), why: 'is of a sort this version does not know' });
  }
  const names = kinds.map((id) => ({ id, one: card.kind_names[id]?.one ?? id[0]!.toUpperCase() + id.slice(1), many: card.kind_names[id]?.many ?? id[0]!.toUpperCase() + id.slice(1) }));
  const { added, clashes } = await deps.db.withView(NO_VIEW, (tx) => declare(tx, names, wanted));
  if (added.kinds.length || added.predicates.length) deps.vocab.invalidate();
  const skipped = [...clashes, ...odd];
  const apart = new Set(skipped.map((s) => s.id));
  const fields = wanted.map((p) => p.id).filter((id) => !apart.has(id));
  await deps.db.withView(NO_VIEW, (tx) => tx`update upstream set skipped = ${tx.json(skipped as never)}, name = ${card.name}, kinds = ${kinds}, fields = ${fields} where id = ${u.id}`);
  return skipped;
}

/** The bot that writes the names this graph has from others, made when it is first needed. */
async function namesWorker(db: Db, u: UpstreamRow): Promise<string> {
  if (u.names_worker_id) return u.names_worker_id;
  const source = u.layer_id.slice('public/'.length);
  const id = `${source}-names-${String(randomInt(0, 1_000_000)).padStart(6, '0')}`;
  await db.withView(NO_VIEW, async (tx) => {
    await tx`
      insert into worker (id, kind, source, trust, layers, description)
      values (${id}, 'connector', ${source}, 0, ${[u.layer_id]}, ${`Names of entries that ${u.name} knows from other graphs`})`;
    await tx`update upstream set names_worker_id = ${id} where id = ${u.id}`;
  });
  u.names_worker_id = id;
  return id;
}

/** Follows one graph until `signal` aborts or something goes wrong, which it throws. */
export async function follow(deps: UpstreamDeps, u: UpstreamRow, signal: AbortSignal, heard: (changed: boolean) => Promise<void> = async () => {}): Promise<void> {
  const remote = remoteAt(u.address, deps.local);
  const card = await remote.card(pinOf(u));
  const c = copyOf(u, await namesWorker(deps.db, u), (await deps.identity()).id);
  let skipped = new Set((await learnWords(deps, u, remote, card)).map((s) => s.id));
  const save = (tx: Tx, set: Partial<Pick<UpstreamRow, 'copy_after' | 'cursor' | 'copied' | 'copy_format'>>) => tx`update upstream set ${tx({ ...set, heard_at: new Date(), error: null })} where id = ${u.id}`;
  const apply: View = NO_VIEW;

  /** Learns words that came up since; what stays unknown is left out. */
  const vocabFor = async (entries: { facts: { predicate: string }[] }[]) => {
    const known = (await deps.vocab.get()).predicates;
    if (entries.some((e) => e.facts.some((f) => !known.has(f.predicate) && !skipped.has(f.predicate)))) {
      skipped = new Set((await learnWords(deps, u, remote, await remote.card(pinOf(u)))).map((s) => s.id));
      const now = (await deps.vocab.get()).predicates;
      for (const e of entries) for (const f of e.facts) if (!now.has(f.predicate)) skipped.add(f.predicate);
    }
    return deps.vocab.get();
  };

  /** Everything, from where the last attempt got to. What changes meanwhile comes after, from the stream. */
  const copyAll = async () => {
    while (u.copy_after !== null && !signal.aborted) {
      const after = u.copy_after;
      const page = await patiently(signal, () => remote.page(after));
      const vocab = await vocabFor(page.entries);
      if (page.next !== null && page.next <= after) throw new UpstreamError(`${u.name} does not get to the end of its entries.`);
      const next = { copy_after: page.next, copied: u.copied + page.entries.length };
      await deps.db.withView(apply, async (tx) => {
        const gone = await missingBetween(tx, c, after, page.next, page.entries.map((e) => e.id));
        await applyEntries(tx, c, vocab, page.entries, gone);
        await save(tx, next);
      });
      Object.assign(u, next);
    }
  };
  const readAgain = async (ids: string[]) => {
    const seen = new Set(ids);
    for (let left = ids; left.length && !signal.aborted; ) {
      const asked = left.slice(0, BATCH);
      const { entries, gone, rest } = await patiently(signal, () => remote.entries(asked));
      if (rest.length >= asked.length) throw new UpstreamError(`${u.name} does not answer what it is asked.`);
      const vocab = await vocabFor(entries);
      const wanted = new Set(asked);
      // What is said about an entry that was merged is with the one it became, also when both are gone.
      const became = await deps.db.withView(apply, async (tx) => {
        const roots = await mergedInto(tx, gone);
        await applyEntries(tx, c, vocab, entries.filter((e) => wanted.has(e.id)), gone.filter((id) => wanted.has(id)));
        return roots;
      });
      const into = [...became, ...entries.flatMap((e) => e.merged_into ?? [])].filter((id) => !seen.has(id));
      for (const id of into) seen.add(id);
      left = [...rest.filter((id) => wanted.has(id)), ...left.slice(BATCH), ...new Set(into)];
    }
  };

  if (u.cursor === null) {
    const first = new AbortController();
    for await (const e of remote.live(null, AbortSignal.any([signal, first.signal]))) {
      if (e.event !== 'ready') continue;
      const start = { cursor: e.cursor, copy_after: '', copied: 0, copy_format: card.copy };
      Object.assign(u, start);
      await deps.db.withView(NO_VIEW, (tx) => save(tx, start));
      break;
    }
    first.abort();
    if (signal.aborted) return;
    if (u.cursor === null) throw new UpstreamError(`${u.name} does not say what changes, so it cannot be followed.`);
  }
  if (u.copy_format !== card.copy) {
    const again = { copy_after: '', copied: 0, copy_format: card.copy };
    Object.assign(u, again);
    await deps.db.withView(NO_VIEW, (tx) => save(tx, again));
  }
  await copyAll();
  if (signal.aborted) return;
  for await (const e of remote.live(u.cursor, signal)) {
    if (e.event === 'bye') return;
    if (e.event === 'reset') {
      // Its history starts anew, so everything is read again; what is not there any more goes on the way.
      Object.assign(u, { cursor: e.cursor, copy_after: '', copied: 0 });
      await deps.db.withView(NO_VIEW, (tx) => save(tx, { cursor: e.cursor, copy_after: '', copied: 0 }));
      return;
    }
    if (e.event === 'changes') {
      // The entry at the other end of a link too: it may be there only because of the link.
      const about = e.changes.flatMap((ch) => [ch.subject, ch.object_id]);
      await readAgain([...new Set(about)].filter((id): id is string => id !== null && /^rbx:[a-z]+:[a-z0-9-]+$/.test(id)));
      if (signal.aborted) return;
      u.cursor = e.cursor;
    }
    await deps.db.withView(NO_VIEW, (tx) => save(tx, { cursor: u.cursor }));
    await heard(e.event === 'changes');
  }
}

/** Waits as long as it is told to when it has asked too often. */
async function patiently<T>(signal: AbortSignal, ask: () => Promise<T>): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      return await ask();
    } catch (err) {
      if (!(err instanceof UpstreamError) || err.status !== 429 || tries >= 10 || signal.aborted) throw err;
      await pause(Math.max(1, err.wait) * 1000, signal);
    }
  }
}
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
    if (signal.aborted) done();
  });

/** Takes the copy out in steps, and then the last trace of having followed. */
export async function takeOut(deps: UpstreamDeps, u: UpstreamRow, signal: AbortSignal): Promise<void> {
  const c = copyOf(u, u.names_worker_id ?? u.worker_id, '');
  for (let after = ''; !signal.aborted; ) {
    const ids = await deps.db.withView(NO_VIEW, async (tx) => (await missingBetween(tx, c, after, null, [])).sort());
    if (ids.length === 0) break;
    for (let i = 0; i < ids.length && !signal.aborted; i += BATCH) await deps.db.withView(NO_VIEW, (tx) => forget(tx, c, ids.slice(i, i + BATCH)));
    after = ids.at(-1)!;
  }
  if (signal.aborted) return;
  await deps.db.withView(NO_VIEW, async (tx) => {
    await tx`delete from upstream where id = ${u.id}`;
    await tx`update worker set status = 'revoked' where id = any(${[u.worker_id, ...(u.names_worker_id ? [u.names_worker_id] : [])]}::text[])`;
  });
}

const LEASE_S = 30;
const RETRY_MS = [5_000, 15_000, 60_000, 300_000];

/** Follows every graph in the list, each from one process at a time. */
export function watchUpstreams(deps: UpstreamDeps, log: (line: Record<string, unknown>) => void, { everyMs = 5_000, heard = async (_u: UpstreamRow, _changed: boolean) => {} } = {}): () => Promise<void> {
  const me = randomBytes(8).toString('hex');
  const running = new Map<string, { stop: AbortController; ending: boolean; done: Promise<void> }>();
  const waiting = new Map<string, { until: number; tries: number }>();
  let over = false;

  async function run(u: UpstreamRow, signal: AbortSignal) {
    const started = Date.now();
    try {
      await (u.ending ? takeOut(deps, u, signal) : follow(deps, u, signal, (changed) => heard(u, changed)));
      waiting.delete(u.id);
    } catch (err) {
      if (signal.aborted) return;
      const known = err instanceof UpstreamError;
      const message = known ? err.message : 'Something went wrong here while reading it. It is tried again.';
      // A connection that lasted was a good one: a break in it is not yet worth telling.
      const tries = Date.now() - started > 60_000 ? 0 : (waiting.get(u.id)?.tries ?? 0) + 1;
      waiting.set(u.id, { until: Date.now() + RETRY_MS[Math.min(tries, RETRY_MS.length - 1)]!, tries });
      log({ at: new Date().toISOString(), level: known ? 'warn' : 'error', msg: 'following a graph failed', upstream: u.id, error: err instanceof Error ? err.message : String(err), ...(known ? {} : { stack: (err as Error).stack }) });
      if (tries > 0) await deps.db.withView(NO_VIEW, (tx) => tx`update upstream set error = ${message} where id = ${u.id}`).catch(() => {});
    }
  }

  async function tick() {
    // Holding on to what runs here, and taking what nobody holds.
    const held = await deps.db.withView(NO_VIEW, (tx) => tx<UpstreamRow[]>`
      update upstream set leased_by = ${me}, leased_until = now() + make_interval(secs => ${LEASE_S})
      where leased_by = ${me} or leased_until is null or leased_until < now() returning *`);
    for (const [id, r] of running) {
      const now = held.find((u) => u.id === id);
      if (!now || now.ending !== r.ending) r.stop.abort();
    }
    for (const u of held) {
      if (over || running.has(u.id) || (!u.ending && (waiting.get(u.id)?.until ?? 0) > Date.now())) continue;
      const stop = new AbortController();
      const done = run(u, stop.signal).finally(() => running.delete(u.id));
      running.set(u.id, { stop, ending: u.ending, done });
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ticking: Promise<void> = Promise.resolve();
  const plan = (ms: number) => {
    if (over) return;
    timer = setTimeout(() => {
      ticking = tick()
        .catch((err: unknown) => log({ at: new Date().toISOString(), level: 'error', msg: 'looking after followed graphs failed', error: String(err) }))
        .then(() => plan(everyMs));
    }, ms);
    timer.unref();
  };
  plan(0);
  return async () => {
    over = true;
    clearTimeout(timer);
    await ticking;
    const left = [...running.values()];
    for (const r of left) r.stop.abort();
    await Promise.all(left.map((r) => r.done));
    await deps.db.withView(NO_VIEW, (tx) => tx`update upstream set leased_until = null where leased_by = ${me}`).catch(() => {});
  };
}
