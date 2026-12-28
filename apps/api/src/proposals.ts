/**
 * Changes an assistant proposes to the person it works for (CONTRACTS §30).
 *
 * A proposal is a set of changes for one audience. Nobody but that person can read it, and none of it is a
 * fact. They approve all of it or some of it, and what they approve is then written as their own change,
 * by the same code and with the same checks as if they had typed it in.
 */
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { RouteDeps } from './app.js';
import { can, forbidden, requireRole, type Principal } from './auth.js';
import { changesBody, findExisting, prepare, privateChangesBody, rehearse, showChanges, type Change, type Changes, type ShownChange, type Target } from './changes.js';
import { openSpace, type Space, type SpaceId } from './crm/access.js';
import { editFacts } from './crm/facts.js';
import { parse } from './crm/util.js';
import { isoToMs } from './dates.js';
import { NO_VIEW, type Tx, type View } from './db.js';
import type { EntityRef } from './entities.js';
import { ApiError, badRequest, conflict, notFound, validation, type ErrorDetail } from './errors.js';
import { episode } from './fold.js';
import type { Identity } from './identity.js';
import { matchEntries } from './match.js';
import { changeGraph, type Changed } from './routes/edits.js';
import type { Vocab } from './vocab.js';

export interface ProposalDeps extends RouteDeps {
  identity: () => Promise<Identity>;
}

/** Enough to talk through in one go; a file of them is an import (§22). */
const MAX_CHANGES = 50;
/** An assistant that goes wrong cannot bury the person. */
const MAX_OPEN = 100;
const PUBLIC: View = { visible: [], writable: [], allPublic: true };
/** Longer than an approval takes. */
const BUSY = '1 minute';

const layerOf = (account: string) => `user/${account}/proposals`;
const own = (account: string): View => ({ visible: [layerOf(account)], writable: [layerOf(account)] });

const spaceSchema = z.enum(['everyone', 'team', 'me']);
type Audience = z.infer<typeof spaceSchema>;
type Decision = 'open' | 'approved' | 'declined';

interface Row {
  id: string;
  account_id: string;
  assistant_id: string | null;
  via: string;
  space: Audience;
  changes: Changes;
  decisions: Decision[];
  made: Record<string, string>;
  sent: Record<string, string>;
  status: 'open' | 'decided' | 'withdrawn';
  created_at: Date;
  decided_at: Date | null;
}

export interface ProposedChange extends ShownChange {
  status: Decision;
  /** The changes that have to be approved with it: the ones that name what it is about. */
  needs: number[];
}
export interface ProposalOut {
  id: number;
  created_at: string;
  via: string;
  who: Audience;
  status: Row['status'];
  note: string | null;
  source: string | null;
  changes: ProposedChange[];
  /** Entries that already have the name of a new thing, which may be the same. */
  same_name: Record<string, EntityRef[]>;
}

// ---------------------------------------------------------------- new things and what they became

const keysOf = (c: Change): string[] => [c.subject, c.object].flatMap((t) => (t && 'new' in t ? [t.new] : []));
const names = (c: Change, key: string) => c.op === 'set' && c.predicate === 'name' && 'new' in c.subject && c.subject.new === key;
const nameLine = (changes: readonly Change[], key: string) => changes.findIndex((c) => names(c, key));

/** Puts the ids of things that exist in place of their keys. */
function bind(body: Changes, made: Readonly<Record<string, string>>): Changes {
  const at = <T extends Target | null | undefined>(t: T): T | { id: string } => (t && 'new' in t && Object.hasOwn(made, t.new) ? { id: made[t.new]! } : t);
  return {
    ...body,
    new: Object.fromEntries(Object.entries(body.new).filter(([key]) => !Object.hasOwn(made, key))),
    changes: body.changes.map((c) => ({ ...c, subject: at(c.subject) as Target, ...(c.object ? { object: at(c.object) } : {}) })),
  };
}

/** Something new that turns out to be here already is that entry, which keeps its name. */
function bindFound(body: Changes, found: Readonly<Record<string, string>>): Changes {
  return bind({ ...body, changes: body.changes.filter((c) => !Object.keys(found).some((key) => names(c, key))) }, found);
}

const needsOf = (r: Pick<Row, 'changes' | 'made'>, i: number): number[] => {
  const { changes } = r.changes;
  return [...new Set(keysOf(changes[i]!).filter((key) => !Object.hasOwn(r.made, key)).map((key) => nameLine(changes, key)))].filter((n) => n !== i);
};

// ---------------------------------------------------------------- reading

/** The view in which changes for an audience are looked at and checked, or null when the person is no longer in it. */
async function audience(deps: ProposalDeps, p: Principal, who: Audience): Promise<{ view: View; space: Space | null }> {
  if (who === 'everyone') return { view: PUBLIC, space: null };
  const space = await openSpace(deps.db, deps.identity, p, who satisfies SpaceId);
  return { view: space.view, space };
}

async function present(deps: ProposalDeps, p: Principal, rows: readonly Row[]): Promise<ProposalOut[]> {
  const v = await deps.vocab.get();
  const out = new Map<string, ProposalOut>();
  for (const who of spaceSchema.options) {
    const mine = rows.filter((r) => r.space === who);
    if (!mine.length) continue;
    // Someone who has left the team no longer sees what an assistant wrote for it.
    if (who === 'team' && !can(p, 'closed').team) continue;
    const { view } = await audience(deps, p, who);
    await deps.db.withView({ ...view, writable: [] }, async (tx) => {
      const shown = await showChanges(tx, mine.map((r) => bind(r.changes, r.made)), v);
      const fresh = mine.flatMap((r) =>
        Object.entries(r.changes.new).flatMap(([key, { kind }]) => {
          const at = nameLine(r.changes.changes, key);
          return r.decisions[at] === 'open' ? [{ id: r.id, key, kind, name: String(r.changes.changes[at]!.value).slice(0, 300) }] : [];
        }),
      );
      const same: Record<string, Record<string, EntityRef[]>> = {};
      for (let i = 0; i < fresh.length; i += 200) {
        const page = fresh.slice(i, i + 200);
        const { entries } = await matchEntries(tx, v, { entries: page.map(({ kind, name }) => ({ kind, name })) });
        entries.forEach(({ named }, n) => named.length && ((same[page[n]!.id] ??= {})[page[n]!.key] = named));
      }
      mine.forEach((r, i) =>
        out.set(r.id, {
          id: Number(r.id),
          created_at: r.created_at.toISOString(),
          via: r.via,
          who,
          status: r.status,
          note: r.changes.note ?? null,
          source: r.changes.source ?? null,
          changes: shown[i]!.map((c, n) => ({ ...c, status: r.decisions[n]!, needs: needsOf(r, n) })),
          same_name: same[r.id] ?? {},
        }),
      );
    });
  }
  return rows.flatMap((r) => out.get(r.id) ?? []);
}

/** A person sees all that was proposed to them, an assistant only what it proposed itself. */
function reader(p: Principal): { account: string; assistant: string | null } {
  requireRole(p, 'user');
  if (p.asTeam && !p.assistant) throw forbidden('what was proposed to you is out of sight while you see what your team sees');
  return { account: p.viewer!, assistant: p.assistant?.id ?? null };
}
const ofReader = (tx: Tx, { account, assistant }: ReturnType<typeof reader>) =>
  tx`layer_id = ${layerOf(account)} ${assistant ? tx`and assistant_id = ${assistant}` : tx``}`;

const numericId = (id: string) => {
  if (!/^\d{1,18}$/.test(id)) throw notFound('no such proposal');
  return id;
};

async function load(deps: ProposalDeps, p: Principal, id: string): Promise<Row> {
  const who = reader(p);
  const [row] = await deps.db.withView(own(who.account), (tx) => tx<Row[]>`select * from proposal where id = ${numericId(id)} and ${ofReader(tx, who)}`);
  if (!row) throw notFound('no such proposal');
  return row;
}

export async function readProposal(deps: ProposalDeps, p: Principal, id: string): Promise<ProposalOut> {
  const [out] = await present(deps, p, [await load(deps, p, id)]);
  if (!out) throw notFound('no such proposal');
  return out;
}

export async function listProposals(deps: ProposalDeps, p: Principal, q: { status: string; before: string | null; limit: number }): Promise<{ proposals: ProposalOut[]; next: string | null }> {
  const who = reader(p);
  if (!['open', 'decided', 'withdrawn', 'any'].includes(q.status)) throw badRequest('status must be open, decided, withdrawn or any');
  const rows = await deps.db.withView(own(who.account), (tx) => tx<Row[]>`
    select * from proposal
    where ${ofReader(tx, who)} and (${q.status} = 'any' or status = ${q.status}) and (${q.before}::bigint is null or id < ${q.before}::bigint)
    order by id desc limit ${q.limit}`);
  return { proposals: await present(deps, p, rows), next: rows.length === q.limit ? rows.at(-1)!.id : null };
}

// ---------------------------------------------------------------- an assistant proposes

const head = z.object({ who: spaceSchema, replaces: z.number().int().positive().nullish() });

const sameDay = (a: string | null | undefined, b: string | null | undefined) => (a && b ? isoToMs(a) === isoToMs(b) : !a && !b);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What a change to a link leaves out stays as it is: "she left in May" says nothing about when she started. */
function completed(c: Change, now: ShownChange['current']): Change {
  if (c.op !== 'set' || !c.object || !now) return c;
  const value = c.value === undefined ? now.value : isRecord(c.value) && isRecord(now.value) ? { ...now.value, ...c.value } : c.value;
  const next = {
    ...c,
    value,
    valid_from: c.valid_from === undefined ? now.valid_from : c.valid_from,
    valid_to: c.valid_to === undefined ? now.valid_to : c.valid_to,
  };
  // "Ended, date unknown" is over once the date is known.
  if (next.valid_to && isRecord(value) && value.status === 'past') {
    const { status: _, ...rest } = value;
    next.value = Object.keys(rest).length ? rest : undefined;
  }
  return next;
}

/** Whether the space itself says what a change would take back: it cannot take back what the public graph says. */
async function keptBy(tx: Tx, layer: string, c: Change): Promise<boolean> {
  if (!('id' in c.subject)) return false;
  const rows = await tx`
    select 1 from claim
    where layer_id = ${layer} and subject = ${c.subject.id} and predicate = ${c.predicate}
      and ${c.object ? tx`object_id = ${'id' in c.object ? c.object.id : null} and rebox_episode(object_id, value) = ${episode(c.value)}` : c.value == null ? tx`true` : tx`value = ${tx.json(c.value as never)}::jsonb`}
    limit 1`;
  return rows.length > 0;
}

export async function propose(deps: ProposalDeps, p: Principal, raw: unknown): Promise<ProposalOut> {
  if (!p.assistant) throw forbidden('only an assistant proposes changes; make yours with POST /v0/edits');
  requireRole(p, 'user');
  if (!p.assistant.writes) throw forbidden('this assistant may only read');
  const { who, replaces, ...rest } = (raw ?? {}) as Record<string, unknown>;
  const { who: to, replaces: old } = parse(head, { who, replaces });
  if (to === 'everyone' && !can(p, (await deps.settings.get()).writes).suggest) throw forbidden('this graph takes changes from its editors only');
  const v = await deps.vocab.get();
  let body = prepare(parse(to === 'everyone' ? changesBody : privateChangesBody, rest), v);
  if (body.taken_down !== undefined) throw badRequest('taken_down: only the person can say this');
  if (body.changes.length > MAX_CHANGES) throw badRequest(`at most ${MAX_CHANGES} changes at a time`);
  if (!body.note && !body.source) throw badRequest('say why, or where this comes from, so that the person can check it');
  const unused = Object.keys(body.new).filter((key) => !body.changes.some((c) => keysOf(c).includes(key)));
  if (unused.length) throw badRequest(`new: nothing is said about ${unused.join(', ')}`);

  const { view, space } = await audience(deps, p, to);
  body = await deps.db.withView({ ...view, writable: [] }, async (tx) => {
    const found = Object.fromEntries([...(await findExisting(tx, body, v))].map(([key, ref]) => [key, ref.id]));
    const bound = bindFound(body, found);
    const [shown] = await showChanges(tx, [bound], v);
    const details: ErrorDetail[] = [];
    const changes: Change[] = [];
    for (const [index, c] of bound.changes.entries()) {
      const now = shown![index]!.current;
      const next = completed(c, now);
      changes.push(next);
      if (c.op === 'remove') {
        if (space ? !(await keptBy(tx, space.layer, c)) : !now) {
          details.push({ index, message: space ? `${c.predicate}: this space keeps no such fact of its own to take back` : `${c.predicate}: the graph does not say this, so there is nothing to take back` });
        }
      } else if (now && isDeepStrictEqual(next.value ?? null, now.value ?? null) && (!c.object || (sameDay(next.valid_from, now.valid_from) && sameDay(next.valid_to, now.valid_to)))) {
        details.push({ index, message: `${c.predicate}: the graph says this already` });
      }
    }
    if (details.length) throw validation(details);
    return { ...bound, changes };
  });
  if (!body.changes.length) throw badRequest('the graph says all of this already');
  // The whole write is tried and rolled back, so that nobody is asked about something that cannot be written.
  if (space) await editFacts(deps.db, deps.writer, v, space, body, { rehearsal: true });
  else await rehearse(deps, v, body, p.viewer!);

  const account = p.viewer!;
  const layer = layerOf(account);
  const row = await deps.db.withView(own(account), async (tx) => {
    await tx`select 1 from account where id = ${account} for update`;
    await tx`insert into layer (id, scope, owner, source, status) values (${layer}, 'user', ${account}, 'proposals', 'ready') on conflict (id) do nothing`;
    if (old) await withdraw(tx, p, String(old));
    const [{ n }] = (await tx`select count(*)::int as n from proposal where layer_id = ${layer} and status = 'open'`) as unknown as [{ n: number }];
    if (n >= MAX_OPEN) throw conflict(`${n} proposals wait for the person already; ask them to look at those first`);
    const [made] = await tx<Row[]>`
      insert into proposal (layer_id, account_id, assistant_id, via, space, changes, decisions)
      values (${layer}, ${account}, ${p.assistant!.id}, ${p.assistant!.name}, ${to}, ${tx.json(body as never)}, ${body.changes.map(() => 'open')}::text[])
      returning *`;
    return made!;
  });
  return (await present(deps, p, [row]))[0]!;
}

async function withdraw(tx: Tx, p: Principal, id: string): Promise<void> {
  const mine = ofReader(tx, reader(p));
  const done = await tx`
    update proposal set status = 'withdrawn', decided_at = now()
    where id = ${numericId(id)} and ${mine} and status = 'open' and coalesce(busy_until < now(), true)`;
  if (done.count) return;
  const [row] = await tx`select 1 from proposal where id = ${id} and ${mine}`;
  throw row ? conflict('the person has decided on that one, or is deciding right now') : notFound('no such proposal');
}

/** An assistant takes back what it proposed. What was approved of it by then stays. */
export async function withdrawProposal(deps: ProposalDeps, p: Principal, id: string): Promise<{ id: number; status: 'withdrawn' }> {
  if (!p.assistant) throw forbidden('only the assistant takes back what it proposed; you can decline it');
  await deps.db.withView(own(reader(p).account), (tx) => withdraw(tx, p, id));
  return { id: Number(id), status: 'withdrawn' };
}

// ---------------------------------------------------------------- the person decides

/** `changes` are positions in the proposal; left out, all that are still open. */
const decision = z.object({ changes: z.array(z.number().int().min(0)).min(1).max(MAX_CHANGES).optional() }).strict();
const approval = decision.extend({ taken_down: z.boolean().optional() });

function requirePerson(p: Principal): string {
  if (p.assistant || p.app) throw forbidden('only the person can decide on this');
  return reader(p).account;
}

/** One decision at a time: a second click, or another tab, is refused instead of writing it twice. */
async function deciding<T>(deps: ProposalDeps, p: Principal, id: string, run: (r: Row) => Promise<{ row: Pick<Row, 'decisions' | 'made' | 'sent'>; answer: T }>): Promise<T> {
  const account = requirePerson(p);
  const found = await load(deps, p, id);
  const [taken] = await deps.db.withView(own(account), (tx) => tx<Row[]>`
    update proposal set busy_until = now() + ${BUSY}::interval
    where id = ${found.id} and status = 'open' and coalesce(busy_until < now(), true) returning *`);
  if (!taken) throw conflict(found.status === 'open' ? 'this is being decided right now' : found.status === 'withdrawn' ? 'the assistant took this back' : 'this has already been decided');
  try {
    const { row, answer } = await run(taken);
    const over = !row.decisions.includes('open');
    await deps.db.withView(own(account), (tx) => tx`
      update proposal set decisions = ${row.decisions}::text[], made = ${tx.json(row.made)}, sent = ${tx.json(row.sent)}, busy_until = null,
             status = ${over ? 'decided' : 'open'}, decided_at = ${over ? tx`now()` : null}
      where id = ${taken.id}`);
    return answer;
  } catch (err) {
    await deps.db.withView(own(account), (tx) => tx`update proposal set busy_until = null where id = ${taken.id}`);
    throw err;
  }
}

function chosen(r: Row, given: readonly number[] | undefined): Set<number> {
  const open = r.decisions.flatMap((d, i) => (d === 'open' ? [i] : []));
  if (!given) return new Set(open);
  const gone = given.find((i) => !open.includes(i));
  if (gone !== undefined) throw gone < r.decisions.length ? conflict('some of this has already been decided') : badRequest(`changes: there is no change ${gone}`);
  return new Set(given);
}
const decided = (r: Row, picked: ReadonlySet<number>, as: Decision) => r.decisions.map((d, i) => (picked.has(i) ? as : d));

/** What a steward made of the new things that went to one. */
async function settled(deps: ProposalDeps, r: Row): Promise<Row> {
  const waiting = Object.entries(r.sent).filter(([key]) => !Object.hasOwn(r.made, key));
  if (!waiting.length) return r;
  const rows = await deps.db.withView(NO_VIEW, (tx) => tx<{ id: string; entities: Record<string, string> | null }[]>`
    select id::text as id, entities from suggestion where id = any(${waiting.map(([, s]) => s)}::bigint[]) and status = 'accepted'`);
  const made = { ...r.made };
  for (const [key, s] of waiting) {
    const id = rows.find((x) => x.id === s)?.entities?.[key];
    if (id) made[key] = id;
  }
  return { ...r, made };
}

export type Approved = { proposal: ProposalOut } & (Pick<Extract<Changed, { published: true }>, 'published' | 'entities' | 'action'> | { published: false });

/** Writes what the person approves as their own change, or files it with a steward when that is all they may do. */
export async function approve(deps: ProposalDeps, p: Principal, id: string, raw: unknown): Promise<Approved> {
  requirePerson(p);
  const given = parse(approval, raw);
  const answer = await deciding(deps, p, id, async (taken): Promise<{ row: Row; answer: { published: true; entities: Record<string, string>; action: string | null } | { published: false } }> => {
    const r = await settled(deps, taken);
    const picked = chosen(r, given.changes);
    for (const i of picked) for (const n of needsOf(r, i)) picked.add(n);
    for (const i of picked) {
      if (r.decisions[i] === 'open') continue;
      const name = String(r.changes.changes[i]!.value);
      throw conflict(`${name} is not on the graph: a steward has not accepted it. Approve the rest once it is there, or decline it`);
    }
    const bound = bind(r.changes, r.made);
    const some = bound.changes.filter((_, i) => picked.has(i));
    let body: Changes = {
      ...bound,
      new: Object.fromEntries(Object.entries(bound.new).filter(([key]) => some.some((c) => keysOf(c).includes(key)))),
      changes: some,
      ...(given.taken_down ? { taken_down: true } : {}),
    };
    const { space } = await audience(deps, p, r.space);
    const write = (b: Changes): Promise<Changed> => (space ? deps.vocab.get().then((v) => editFacts(deps.db, deps.writer, v, space, b, { via: r.via })) : changeGraph(deps, p, () => b, r.via));
    let found: Record<string, string> = {};
    const done = await write(body).catch((err: unknown) => {
      // Somebody has added one of them in the meantime.
      if (!(err instanceof ApiError) || err.code !== 'exists') throw err;
      found = Object.fromEntries(Object.entries((err.body().entities ?? {}) as Record<string, EntityRef>).map(([key, ref]) => [key, ref.id]));
      body = bindFound(body, found);
      return body.changes.length ? write(body) : { published: true as const, entities: {}, action: null };
    });
    const entities = { ...found, ...(done.published ? done.entities : {}) };
    const sent = done.published ? {} : Object.fromEntries(Object.keys(body.new).map((key) => [key, String(done.suggestion.id)]));
    return {
      row: { ...r, decisions: decided(r, picked, 'approved'), made: { ...r.made, ...entities }, sent: { ...r.sent, ...sent } },
      answer: done.published ? { published: true, entities, action: done.action } : { published: false },
    };
  });
  return { ...answer, proposal: await readProposal(deps, p, id) };
}

/** Without the thing it is about, a change cannot stand: it is declined with it. */
export async function decline(deps: ProposalDeps, p: Principal, id: string, raw: unknown): Promise<ProposalOut> {
  requirePerson(p);
  const given = parse(decision, raw);
  await deciding(deps, p, id, async (r) => {
    const picked = chosen(r, given.changes);
    r.decisions.forEach((d, i) => {
      if (d === 'open' && needsOf(r, i).some((n) => picked.has(n))) picked.add(i);
    });
    return { row: { ...r, decisions: decided(r, picked, 'declined') }, answer: null };
  });
  return readProposal(deps, p, id);
}
