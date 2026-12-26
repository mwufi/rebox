/**
 * Sending facts back to a public graph this one follows (CONTRACTS §28). Nothing leaves by itself: a
 * person is shown what this graph knows better about one entry, picks from it, and only that is sent,
 * with the words they add. What the other graph does with it depends on the key it gave this one.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Principal } from '../auth.js';
import { readView } from '../auth.js';
import { noteText } from '../changes.js';
import { NO_VIEW, type Tx } from '../db.js';
import { canonicalIds, entityRefs, type EntityRef } from '../entities.js';
import { ApiError, badRequest, conflict, notFound } from '../errors.js';
import { episode, foldFacts } from '../fold.js';
import { mergeInto } from '../merge.js';
import { isEdge, type Predicate, type Vocab } from '../vocab.js';
import { pageOf, seeAll } from './apply.js';
import { remoteAt, UpstreamError } from './client.js';
import { loadUpstream, pinOf, refused, type UpstreamDeps, type UpstreamRow } from './upstreams.js';

export type How = 'suggest' | 'publish';
const KEY = /^rbxc_[0-9a-f]{12}_[0-9a-f]{32}$/;
/** Facts shown for one entry, and how many go in one request (CONTRACTS §19). */
const MAX_OFFERS = 500;
const MAX_FACTS = 200;

interface Fact {
  /** Changes with everything about the fact, so what is sent is what was shown. */
  key: string;
  op: 'set' | 'remove';
  predicate: string;
  value: unknown;
  /** The entry a link points at, by its id here. */
  object: string | null;
  valid_from: string | null;
  valid_to: string | null;
}
interface Offer extends Fact {
  /** Where it is kept here, and so who sees it now; null for one that is wrong according to this graph. */
  layer: string | null;
  /** What the public graph says instead. */
  now: Pick<Fact, 'value' | 'valid_from' | 'valid_to'> | null;
  /** Why it cannot be sent. */
  why: string | null;
  /** It was sent and nobody has decided yet. */
  waiting: boolean;
}
interface Offers {
  entity: string;
  /** The entry's id there; null when it would be a new one. */
  there: string | null;
  why: string | null;
  offers: Offer[];
  /** Ids there of the entries that links point at. */
  objects: Map<string, string>;
}

const iso = (d: Date | null) => d?.toISOString() ?? null;
const keyOf = (entity: string, f: Omit<Fact, 'key'>) =>
  createHash('sha256').update(JSON.stringify([entity, f.op, f.predicate, f.value, f.object, f.valid_from, f.valid_to])).digest('hex').slice(0, 24);
/** What two graphs can disagree on: a single value, one of many, or a link (as in the fold). */
const slotOf = (p: Predicate, value: unknown, other: string | null) => JSON.stringify([p.id, isEdge(p) ? [other, episode(value)] : p.cardinality === 'one' ? null : value]);

/** The ids these entries have in the copy, for those that are in it. */
async function idsThere(tx: Tx, layer: string, ids: readonly string[]): Promise<Map<string, string>> {
  const rows = await tx<{ root: string; id: string }[]>`
    select distinct on (g.root) g.root, g.id
    from (select x.id as root, x.id from unnest(${[...ids]}::text[]) x(id) union all select m.root, m.member from entity_merge m where m.root = any(${[...ids]}::text[])) g
    where exists (select 1 from claim c where c.subject = g.id and c.layer_id = ${layer} offset 0)
    order by g.root, g.id <> g.root, g.id`;
  return new Map(rows.map((r) => [r.root, r.id]));
}

/** What the caller sees about an entry that the public graph does not say, or says differently. In the caller's view. */
async function findOffers(tx: Tx, u: UpstreamRow, vocab: Vocab, id: string): Promise<Offers> {
  const entity = (await canonicalIds(tx, [id])).get(id);
  if (!entity) throw notFound('no such entry');
  const there = (await idsThere(tx, u.layer_id, [entity])).get(entity) ?? null;
  const [here, theirs, open] = await Promise.all([
    foldFacts(tx, { roots: [entity], dir: 'out' }),
    tx<{ predicate: string; other: string | null; value: unknown; valid_from: Date | null; valid_to: Date | null }[]>`
      select c.predicate, coalesce(m.root, c.object_id) as other, c.value, c.valid_from, c.valid_to
      from claim c left join entity_merge m on m.member = c.object_id
      where c.subject = ${there} and c.layer_id = ${u.layer_id} order by c.predicate, c.id`,
    tx<{ key: string }[]>`
      select f ->> 'key' as key from upstream_sent s cross join jsonb_array_elements(s.facts) f
      where s.upstream_id = ${u.id} and ${entity} = any(s.entities) and (s.status = 'waiting' or (s.status = 'sending' and s.sent_at > now() - interval '2 minutes'))`,
  ]);
  const said = new Map(theirs.map((t) => [slotOf(vocab.predicates.get(t.predicate)!, t.value, t.other), t]));
  const known = new Set(here.map((h) => slotOf(vocab.predicates.get(h.predicate)!, h.value, h.other)));
  const objects = await idsThere(tx, u.layer_id, [...new Set(here.flatMap((h) => (h.other && h.layer_id !== u.layer_id ? [h.other] : [])))]);
  const waiting = new Set(open.map((o) => o.key));
  const offer = (f: Omit<Fact, 'key'>, more: Pick<Offer, 'layer' | 'now' | 'why'>): Offer => {
    const key = keyOf(entity, f);
    return { key, ...f, ...more, waiting: waiting.has(key) };
  };

  const better = here.flatMap((h) => {
    if (h.layer_id === u.layer_id) return [];
    const p = vocab.predicates.get(h.predicate)!;
    const now = said.get(slotOf(p, h.value, h.other)) ?? null;
    const [from, to] = [iso(h.valid_from), iso(h.valid_to)];
    if (now && JSON.stringify(now.value) === JSON.stringify(h.value) && iso(now.valid_from) === from && iso(now.valid_to) === to) return [];
    const why = !u.fields.includes(p.id) || p.meta.private ? 'no_field' : h.other && !objects.has(h.other) ? 'no_object' : null;
    return [offer({ op: 'set', predicate: p.id, value: h.value, object: h.other, valid_from: from, valid_to: to }, { layer: h.layer_id, now: now && { value: now.value, valid_from: iso(now.valid_from), valid_to: iso(now.valid_to) }, why })];
  });
  // What somebody here has said is wrong.
  const wrong = theirs.flatMap((t) =>
    known.has(slotOf(vocab.predicates.get(t.predicate)!, t.value, t.other)) ? [] : [offer({ op: 'remove', predicate: t.predicate, value: t.value, object: t.other, valid_from: null, valid_to: null }, { layer: null, now: null, why: null })],
  );
  if (wrong.some((w) => w.object)) for (const [root, x] of await idsThere(tx, u.layer_id, wrong.flatMap((w) => w.object ?? []))) objects.set(root, x);
  const offers = [...better, ...wrong].sort((a, b) => Number(b.predicate === 'name') - Number(a.predicate === 'name')).slice(0, MAX_OFFERS);
  return { entity, there, why: there || u.kinds.includes(entity.split(':')[1]!) ? null : 'no_kind', offers, objects };
}

export async function showOffers(deps: UpstreamDeps, p: Principal, id: string, entity: string) {
  const vocab = await deps.vocab.get();
  return deps.db.withView(await readView(deps.db, p), async (tx) => {
    const u = await loadUpstream(tx, id);
    const found = await findOffers(tx, u, vocab, entity);
    const refs = await entityRefs(tx, [found.entity, ...found.offers.flatMap((o) => o.object ?? [])]);
    return {
      entity: refs.get(found.entity)!,
      page: found.there && pageOf(u.address, found.there),
      why: found.why,
      as: u.key_error ? null : u.key_can,
      offers: found.offers.map((o) => ({ ...o, object: o.object && refs.get(o.object)! })),
    };
  });
}

export const sendBody = z
  .object({
    entity: z.string().min(1).max(200),
    keys: z.array(z.string().max(100)).min(1).max(MAX_FACTS),
    /** What the person was told would happen; if that has changed, they are asked again. */
    as: z.enum(['suggest', 'publish']),
    note: noteText.nullish(),
    source: z.string().trim().max(2000).nullish(),
  })
  .strict();

const answerShape = z.union([
  z.object({ published: z.literal(true), entities: z.record(z.string(), z.string()) }),
  z.object({ published: z.literal(false), suggestion: z.object({ id: z.number().int() }) }),
]);

/** Their refusal, with what they said about each fact. */
function saidWhy(u: UpstreamRow, err: UpstreamError): string {
  const details = Array.isArray(err.body.details) ? err.body.details.flatMap((d) => (typeof d?.message === 'string' ? [d.message.slice(0, 300)] : [])) : [];
  return details.length ? `${u.name} says: ${[...new Set(details)].join('; ')}` : err.message;
}
const keyRefused = (err: unknown) => err instanceof UpstreamError && (err.status === 401 || err.status === 403);

async function keyFails(deps: UpstreamDeps, u: UpstreamRow, why: string) {
  await deps.db.withView(NO_VIEW, (tx) => tx`update upstream set key_error = ${why} where id = ${u.id} and key = ${u.key}`);
}

/** What the key may do there, now. It is only shown to the graph it was made at. */
async function askWhat(deps: UpstreamDeps, u: UpstreamRow, key: string): Promise<{ can: How; name: string | null }> {
  const { you } = await remoteAt(u.address, deps.local).card(pinOf(u), key);
  const can = you.can.publish ? 'publish' : you.can.suggest ? 'suggest' : null;
  if (!can) throw new UpstreamError(`This key may not propose or publish anything on ${u.name}.`, 403);
  return { can, name: you.name ?? you.id ?? null };
}

/** Keeps a key for the other graph, or lets go of it. `record` runs in the same transaction. */
export async function setKey(deps: UpstreamDeps, id: string, key: string | null, record: (tx: Tx, u: UpstreamRow) => Promise<void>): Promise<UpstreamRow> {
  const u = await deps.db.withView(NO_VIEW, (tx) => loadUpstream(tx, id));
  if (key !== null && !KEY.test(key)) throw badRequest(`this is not an app key. On ${u.name}, open Settings, Apps, and make one that suggests or publishes changes`);
  let what: { can: How; name: string | null } | null = null;
  try {
    if (key !== null) what = await askWhat(deps, u, key);
  } catch (err) {
    throw err instanceof UpstreamError && err.status === 401 ? badRequest(`${u.name} does not know this key`) : refused(err);
  }
  return deps.db.withView(NO_VIEW, async (tx) => {
    const [row] = await tx<UpstreamRow[]>`
      update upstream set key = ${key}, key_name = ${what?.name ?? null}, key_can = ${what?.can ?? null}, key_error = null where id = ${id} returning *`;
    if (!row) throw notFound('this graph does not follow that one');
    await record(tx, row);
    return row;
  });
}

export async function send(deps: UpstreamDeps, p: Principal, id: string, body: z.infer<typeof sendBody>, record: (tx: Tx, u: UpstreamRow, facts: number) => Promise<void>) {
  const { db } = deps;
  const u = await db.withView(NO_VIEW, (tx) => loadUpstream(tx, id));
  if (!u.key) throw conflict(`an owner has to add a key for ${u.name} first`);
  const { key } = u;
  let how: How;
  try {
    how = (await askWhat(deps, u, key)).can;
  } catch (err) {
    if (keyRefused(err)) await keyFails(deps, u, (err as Error).message);
    throw refused(err);
  }
  if (how !== u.key_can) await db.withView(NO_VIEW, (tx) => tx`update upstream set key_can = ${how}, key_error = null where id = ${id} and key = ${key}`);
  if (how !== body.as) throw new ApiError(409, 'other_role', how === 'publish' ? `${u.name} would now publish this at once, without a review. Look at it again` : `${u.name} would now review this first. Look at it again`);
  const source = body.source || null;
  if (how === 'suggest' && !body.note && !source) throw badRequest('say where this comes from: a source address or a note');

  const vocab = await deps.vocab.get();
  const { sent, change, entity } = await db.withView(await readView(db, p), async (tx) => {
    const found = await findOffers(tx, u, vocab, body.entity);
    const byKey = new Map(found.offers.map((o) => [o.key, o]));
    const chosen = [...new Set(body.keys)].map((k) => byKey.get(k));
    if (chosen.some((o) => !o || o.why || o.waiting) || found.why) throw new ApiError(409, 'changed', 'something here has changed since you looked. Look at it again');
    const facts = chosen as Offer[];
    if (!found.there && !facts.some((f) => f.predicate === 'name')) throw badRequest('a new entry needs its name');
    const subject = found.there ? { id: found.there } : { new: 'e' };
    const change = {
      new: found.there ? {} : { e: { kind: found.entity.split(':')[1]! } },
      changes: facts.map((f) => ({
        op: f.op, subject, predicate: f.predicate, value: f.value,
        ...(f.object ? { object: { id: found.objects.get(f.object)! } } : {}),
        ...(f.op === 'set' ? { valid_from: f.valid_from, valid_to: f.valid_to } : {}),
      })),
      note: body.note ?? null,
      source,
    };
    const kept: Fact[] = facts.map(({ key, op, predicate, value, object, valid_from, valid_to }) => ({ key, op, predicate, value, object, valid_from, valid_to }));
    const [row] = await tx<{ id: string }[]>`
      insert into upstream_sent (upstream_id, entity, entities, facts, note, source, sent_by)
      values (${id}, ${found.entity}, ${[...new Set([found.entity, ...facts.flatMap((f) => f.object ?? [])])]}, ${tx.json(kept as never)}, ${body.note ?? null}, ${source}, ${p.viewer}) returning id::text as id`;
    return { sent: row!.id, change, entity: found.entity };
  });

  try {
    const r = answerShape.safeParse(await remoteAt(u.address, deps.local).ask('POST', '/v0/edits', change, key));
    if (!r.success) throw new UpstreamError(`${u.name} gave an answer that makes no sense.`);
    await db.withView(NO_VIEW, async (tx) => {
      const done = r.data.published ? { status: 'published', remote_entity: r.data.entities.e ?? null } : { status: 'waiting', suggestion: r.data.suggestion.id };
      await tx`update upstream_sent set ${tx(done)}, checked_at = now() where id = ${sent}`;
      await record(tx, u, change.changes.length);
    });
  } catch (err) {
    if (!(err instanceof UpstreamError)) throw err;
    if (err.status < 400 || err.status >= 500) {
      await db.withView(NO_VIEW, (tx) => record(tx, u, change.changes.length));
      throw new ApiError(503, 'no_answer', `${u.name} did not say whether it arrived. Look there before you send it again`);
    }
    await db.withView(NO_VIEW, (tx) => tx`delete from upstream_sent where id = ${sent}`);
    if (keyRefused(err)) await keyFails(deps, u, saidWhy(u, err));
    const same = z.object({ e: z.object({ id: z.string(), name: z.string().nullish() }) }).safeParse(err.body.entities);
    if (err.status === 409 && err.body.error === 'exists' && same.success) {
      const joined = await db.withView(NO_VIEW, (tx) => join(tx, u, entity, same.data.e.id));
      throw new ApiError(409, 'exists', `${u.name} has this already, as ${same.data.e.name ?? same.data.e.id}. ${joined ? 'The two are one entry here now, so look again at what is left to send' : 'Try again in a minute, when it has been copied here'}`);
    }
    throw badRequest(saidWhy(u, err));
  }
  return (await listSent(deps, p, id, { sent }))[0]!;
}

/** The entry here is the one that has this id there. False while that one has not been copied. */
async function join(tx: Tx, u: UpstreamRow, entity: string, remote: string): Promise<boolean> {
  await seeAll(tx);
  const into = (await canonicalIds(tx, [remote])).get(remote);
  if (!into || !(await idsThere(tx, u.layer_id, [into])).size) return false;
  const [row] = await tx<{ id: string; home_layer: string; scope: string; merged_into: string | null }[]>`
    select e.id, e.home_layer, l.scope, e.merged_into from entity e join layer l on l.id = e.home_layer where e.id = ${entity} for update of e`;
  if (row && !row.merged_into && row.id !== into) await mergeInto(tx, row.id, into, u.worker_id, row.scope === 'public' ? null : row.home_layer);
  return true;
}

interface SentRow {
  id: string;
  entity: string;
  facts: Fact[];
  note: string | null;
  source: string | null;
  status: string;
  reason: string | null;
  suggestion: string | null;
  remote_entity: string | null;
  sent_by: string;
  sent_at: Date;
}
export const SENT_PAGE = 50;

/** What was sent, newest first, as far as the caller sees the entries it was about. */
export async function listSent(deps: UpstreamDeps, p: Principal, id: string, at: { entity?: string | null; before?: string | null; sent?: string }) {
  return deps.db.withView(await readView(deps.db, p), async (tx) => {
    const u = await loadUpstream(tx, id);
    const about = at.entity ? (await canonicalIds(tx, [at.entity])).get(at.entity) : null;
    if (at.entity && !about) throw notFound('no such entry');
    const rows = await tx<SentRow[]>`
      select s.*, s.id::text as id from upstream_sent s
      where s.upstream_id = ${id} and exists (select 1 from entity e where e.id = s.entity)
        ${about ? tx`and (s.entity = ${about} or s.entity in (select member from entity_merge where root = ${about}))` : tx``}
        ${at.sent ? tx`and s.id = ${at.sent}` : tx``} ${at.before ? tx`and s.id < ${at.before}::bigint` : tx``}
      order by s.id desc limit ${SENT_PAGE}`;
    const named = [...new Set(rows.flatMap((r) => [r.entity, ...r.facts.flatMap((f) => f.object ?? [])]))];
    const canon = await canonicalIds(tx, named);
    const refs = await entityRefs(tx, [...canon.values()]);
    const ref = (x: string): EntityRef | null => refs.get(canon.get(x) ?? x) ?? null;
    const people = await tx<{ id: string; name: string | null; avatar: string | null }[]>`select id, name, avatar from account where id = any(${rows.map((r) => r.sent_by)}::text[])`;
    return rows.map((r) => ({
      id: Number(r.id),
      entity: ref(r.entity)!,
      facts: r.facts.map(({ key: _, object, ...f }) => ({ ...f, object: object && ref(object) })),
      note: r.note,
      source: r.source,
      status: r.status,
      reason: r.reason,
      page: r.remote_entity && pageOf(u.address, r.remote_entity),
      by: people.find((x) => x.id === r.sent_by) ?? { id: r.sent_by, name: null, avatar: null },
      at: r.sent_at.toISOString(),
    }));
  });
}

/** Takes back a suggestion that nobody there has decided on. */
export async function withdraw(deps: UpstreamDeps, p: Principal, id: string, sent: string) {
  if (!(await listSent(deps, p, id, { sent })).length) throw notFound('nothing like that was sent');
  const { u, row } = await deps.db.withView(NO_VIEW, async (tx) => ({
    u: await loadUpstream(tx, id),
    row: (await tx<SentRow[]>`select * from upstream_sent where id = ${sent}`)[0]!,
  }));
  if (row.status !== 'waiting') throw conflict('this has already been decided');
  if (!u.key) throw conflict(`an owner has to add a key for ${u.name} first`);
  try {
    await remoteAt(u.address, deps.local).card(pinOf(u));
    await remoteAt(u.address, deps.local).ask('POST', `/v0/suggestions/${row.suggestion}/withdraw`, {}, u.key);
  } catch (err) {
    if (!(err instanceof UpstreamError) || err.status !== 409) throw refused(err);
    await settle(deps, u);
    throw conflict('this has already been decided');
  }
  await deps.db.withView(NO_VIEW, (tx) => tx`update upstream_sent set status = 'withdrawn', checked_at = now() where id = ${sent} and status = 'waiting'`);
  return (await listSent(deps, p, id, { sent }))[0]!;
}

const decidedShape = z.object({
  status: z.enum(['open', 'accepted', 'declined', 'withdrawn']),
  reason: z.string().max(1000).nullish(),
  entities: z.record(z.string(), z.string().max(300)).nullish(),
});
/** Suggestions asked about in one go. */
const ASK = 20;

/** What became of the suggestions, and the entries here that they have made into entries there. */
async function settle(deps: UpstreamDeps, u: UpstreamRow, ask = true): Promise<void> {
  const { db } = deps;
  const { waiting, apart } = await db.withView(NO_VIEW, async (tx) => ({
    waiting: ask && u.key && !u.key_error ? await tx<SentRow[]>`select * from upstream_sent where upstream_id = ${u.id} and status = 'waiting' order by checked_at nulls first, id limit ${ASK}` : [],
    apart: await tx<{ id: string; entity: string; remote_entity: string }[]>`
      select id, entity, remote_entity from upstream_sent where upstream_id = ${u.id} and remote_entity is not null and not joined order by id limit 200`,
  }));
  const remote = remoteAt(u.address, deps.local);
  for (const s of waiting) {
    let is: z.infer<typeof decidedShape> | null = null;
    try {
      const r = decidedShape.safeParse(await remote.ask('GET', `/v0/suggestions/${s.suggestion}`, undefined, u.key!));
      if (!r.success) throw new UpstreamError(`${u.name} gave an answer that makes no sense.`);
      is = r.data;
    } catch (err) {
      if (keyRefused(err)) await keyFails(deps, u, (err as Error).message);
      if (!(err instanceof UpstreamError) || err.status !== 404) throw err;
    }
    const status = !is ? 'lost' : is.status === 'open' ? 'waiting' : is.status;
    const made = is?.entities?.e ?? null;
    await db.withView(NO_VIEW, (tx) => tx`
      update upstream_sent set status = ${status}, reason = ${is?.reason ?? null}, remote_entity = ${made}, checked_at = now() where id = ${s.id} and status = 'waiting'`);
    if (made) apart.push({ id: s.id, entity: s.entity, remote_entity: made });
  }
  for (const a of apart) {
    await db.withView(NO_VIEW, async (tx) => {
      if (await join(tx, u, a.entity, a.remote_entity)) await tx`update upstream_sent set joined = true where id = ${a.id}`;
    });
  }
}

/** For the loop that follows a graph: runs whenever it is heard from, and asks no more often than it should. */
export function settler(deps: UpstreamDeps, log: (line: Record<string, unknown>) => void, { quietMs = 30_000, busyMs = 5_000 } = {}) {
  const asked = new Map<string, number>();
  return async ({ id }: UpstreamRow, changed: boolean): Promise<void> => {
    try {
      const u = await deps.db.withView(NO_VIEW, (tx) => loadUpstream(tx, id));
      const due = Date.now() - (asked.get(id) ?? 0) >= (changed ? busyMs : quietMs);
      if (due) asked.set(id, Date.now());
      await settle(deps, u, due);
    } catch (err) {
      // Following goes on: it does not depend on this, and this is tried again.
      log({ at: new Date().toISOString(), level: err instanceof UpstreamError || err instanceof ApiError ? 'warn' : 'error', msg: 'asking about what was sent failed', upstream: id, error: err instanceof Error ? err.message : String(err) });
    }
  };
}
