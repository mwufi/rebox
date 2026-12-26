/**
 * What a person connects from outside (CONTRACTS §24). Everything read stays in their own layer; what
 * they share is matched to the entries of the space they share with, and copied there.
 */
import { z } from 'zod';
import { requireCan, requireRole, type GraphRole, type Principal } from '../auth.js';
import { openSpace, ownLayer, TEAM_LAYER, type Space } from '../crm/access.js';
import { inspectKeys } from '../matching.js';
import { addRecords, makeEntries, normalizeKey, placeOf, refsWithLabels, type Wanted } from '../crm/entries.js';
import { touch } from '../crm/notes.js';
import { ensureSpace, idParam, logEvents, newId, parse } from '../crm/util.js';
import { NO_VIEW, type Db, type Tx, type View } from '../db.js';
import type { EntityRef } from '../entities.js';
import { badRequest, conflict, notFound } from '../errors.js';
import type { Identity } from '../identity.js';
import { isShared } from '../keys.js';
import type { Vocab, VocabCache } from '../vocab.js';
import type { Writer } from '../writer.js';
import { hostOf, MAIL_HOSTS, parseCalendar, PAST_DAYS, type Calendar, type Item, type Someone } from './calendar.js';
import { checkLink, LinkError, readLink } from './fetch.js';

/** Who sees that a meeting took place: only its owner, the team, or the team with its title. */
const SHARE = ['me', 'when', 'title'] as const;
type Share = (typeof SHARE)[number];

export interface ConnectDeps {
  db: Db;
  vocab: VocabCache;
  writer: Writer;
  identity: () => Promise<Identity>;
  /** Development only: links may be http and lead to this machine. */
  local: boolean;
}

interface Row {
  id: string;
  layer_id: string;
  account_id: string;
  type: 'calendar';
  name: string;
  secret: string;
  share: Share;
  synced_at: Date | null;
  error: string | null;
}

export interface Connection {
  id: string;
  type: 'calendar';
  name: string;
  share: Share;
  synced_at: string | null;
  error: string | null;
  meetings: number;
}

export interface Missing extends Someone {
  /** Already in the graph, but not in the space. */
  entity: EntityRef | null;
  times: number;
  last_at: string;
}

const MAX_CONNECTIONS = 5;
const MAX_MISSING = 100;

const own = (p: Principal): View => {
  requireRole(p, 'user');
  return { visible: [ownLayer(p.viewer!)], writable: [ownLayer(p.viewer!)] };
};
const spaceFor = (deps: ConnectDeps, p: Principal, share: Share) => openSpace(deps.db, deps.identity, p, share === 'me' ? 'me' : 'team');
/** The two places a connection writes to. */
const both = (account: string): View => ({ visible: [ownLayer(account), TEAM_LAYER], writable: [ownLayer(account), TEAM_LAYER] });

async function load(tx: Tx, layer: string, id: string, lock = false): Promise<Row> {
  const [row] = await tx<Row[]>`select * from crm_connection where layer_id = ${layer} and id = ${parse(idParam, id)} ${lock ? tx`for update` : tx``}`;
  if (!row) throw notFound('no such connection');
  return row;
}

export async function listConnections(deps: ConnectDeps, p: Principal, id?: string): Promise<Connection[]> {
  const rows = await deps.db.withView(own(p), (tx) =>
    tx<(Row & { meetings: number })[]>`
      select c.*, (select count(*)::int from crm_connection_item i where i.connection_id = c.id and i.starts_at <= now()) as meetings
      from crm_connection c where c.layer_id = ${ownLayer(p.viewer!)} ${id ? tx`and c.id = ${id}` : tx``} order by c.created_at, c.id`);
  return rows.map((r) => ({ id: r.id, type: r.type, name: r.name, share: r.share, synced_at: r.synced_at?.toISOString() ?? null, error: r.error, meetings: r.meetings }));
}

async function read(deps: ConnectDeps, account: string, link: string): Promise<Calendar> {
  const mine = await deps.db.withView(NO_VIEW, (tx) => tx<{ email: string }[]>`select lower(email) as email from account_identity where account_id = ${account} and email is not null`);
  const text = await readLink(link, deps.local);
  const calendar = parseCalendar(text, mine.map((m) => m.email));
  if (!calendar.has_guests && calendar.items.length === 0 && text.includes('BEGIN:VEVENT')) {
    throw new LinkError('This calendar does not say who was at your meetings, so there is nothing to connect. Google’s secret address does.');
  }
  return calendar;
}

const input = z.object({ type: z.literal('calendar'), link: z.string().max(2000), share: z.enum(SHARE).default('when') }).strict();

export async function addConnection(deps: ConnectDeps, p: Principal, body: unknown): Promise<Connection> {
  requireCan(p, 'team');
  const { type, link, share } = parse(input, body);
  const account = p.viewer!;
  const layer = ownLayer(account);
  const v = await deps.vocab.get();
  if (!v.predicates.get('email')?.meta.identity) throw conflict('this graph keeps no email addresses, so a calendar says nothing about its entries');
  let calendar: Calendar;
  let secret: string;
  try {
    secret = checkLink(link, deps.local).href;
    calendar = await read(deps, account, secret);
  } catch (err) {
    throw err instanceof LinkError ? badRequest(err.message) : err;
  }
  const mine = await openSpace(deps.db, deps.identity, p, 'me');
  const id = newId();
  await deps.db.withView(own(p), async (tx) => {
    await ensureSpace(tx, mine);
    const before = await tx<{ secret: string }[]>`select secret from crm_connection where layer_id = ${layer}`;
    if (before.some((c) => c.secret === secret)) throw conflict('this calendar is already connected');
    if (before.length >= MAX_CONNECTIONS) throw conflict(`you can connect ${MAX_CONNECTIONS} calendars at most`);
    await tx`
      insert into crm_connection (id, layer_id, account_id, type, name, secret, share, next_at)
      values (${id}, ${layer}, ${account}, ${type}, ${(calendar.name ?? 'Calendar').slice(0, 200)}, ${secret}, ${share}, now() + interval '1 hour')`;
  });
  await save(deps, p, id, calendar.items);
  return (await listConnections(deps, p, id))[0]!;
}

/** Keeps what was read, and shares it as the connection says. */
async function save(deps: ConnectDeps, p: Principal, id: string, items: readonly Item[]): Promise<void> {
  const layer = ownLayer(p.viewer!);
  await deps.db.withView(own(p), async (tx) => {
    await load(tx, layer, id, true);
    // What has left the calendar goes, except what is too old for us to have looked.
    await tx`
      delete from crm_connection_item where connection_id = ${id} and key <> all(${items.map((i) => i.key)}::text[])
        and starts_at >= now() - make_interval(days => ${PAST_DAYS})`;
    await tx`
      insert into crm_connection_item (layer_id, connection_id, key, starts_at, ends_at, title, people)
      select ${layer}, ${id}, x.key, x.starts_at, x.ends_at, x.title, x.people
      from jsonb_to_recordset(${tx.json([...new Map(items.map((i) => [i.key, i])).values()] as never)}::jsonb) as x(key text, starts_at timestamptz, ends_at timestamptz, title text, people jsonb)
      on conflict (connection_id, key) do update set starts_at = excluded.starts_at, ends_at = excluded.ends_at, title = excluded.title, people = excluded.people`;
    await tx`update crm_connection set synced_at = now(), error = null where id = ${id}`;
  });
  await shareItems(deps, p, id);
}

/** Which entries of the space each address stands for: the person, and the company whose domain it is at. */
async function entriesOf(tx: Tx, s: Space, v: Vocab, emails: readonly string[]): Promise<Map<string, string[]>> {
  const wanted: (Wanted & { email: string })[] = emails.flatMap((email) => {
    const host = hostOf(email);
    const tried = [['email', email], ...(MAIL_HOSTS.has(host) ? [] : [['domain', host]])] as [string, string][];
    return tried.flatMap(([predicate, raw]) =>
      [...(v.predicates.get(predicate)?.subject_kinds ?? [])].flatMap((kind) => {
        const key = normalizeKey(v, kind, predicate, raw);
        return key ? [{ email, kind, name: null, keys: [key] }] : [];
      }),
    );
  });
  const found = await inspectKeys(tx, wanted);
  const typed = await tx<{ email: string; id: string }[]>`
    select v.value_key as email, v.subject as id from crm_value v join crm_field f on f.id = v.field_id
    where v.layer_id = ${s.layer} and f.type = 'email' and f.kind is not null and v.value_key = any(${[...emails]}::text[])`;
  // A meeting may belong on both a person and a company. Two people with the
  // same address, even across a graph key and a CRM field, are ambiguous.
  const groups = new Map<string, { email: string; ids: Set<string>; blocked: boolean }>();
  function group(email: string, kind: string) {
    const key = `${kind}:${email}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { email, ids: new Set(), blocked: false }));
    return g;
  }
  for (const [i, w] of wanted.entries()) {
    const g = group(w.email, w.kind);
    const match = found[i]!;
    if (match.id) g.ids.add(match.id);
    if (match.review || match.ignored.length) g.blocked = true;
  }
  for (const { email, id } of typed) group(email, id.split(':')[1]!).ids.add(id);
  const pairs = [...groups.values()].flatMap(({ email, ids, blocked }) =>
    !blocked && ids.size === 1 ? [{ email, id: [...ids][0]! }] : []);
  const kept = await tx<{ entity_id: string }[]>`
    select entity_id from crm_record where layer_id = ${s.layer} and entity_id = any(${[...new Set(pairs.map((x) => x.id))]}::text[])`;
  const here = new Set(kept.map((r) => r.entity_id));
  const out = new Map<string, string[]>();
  for (const { email, id } of pairs) if (here.has(id)) out.set(email, [...new Set([...(out.get(email) ?? []), id])]);
  return out;
}

const itemsOf = (tx: Tx, id: string) =>
  tx<Item[]>`select key, starts_at, ends_at, title, people from crm_connection_item where connection_id = ${id} order by starts_at desc, key`;
const emailsIn = (items: readonly Item[]) => [...new Set(items.flatMap((i) => i.people.map((x) => x.email)))];

/** Copies the meetings to the entries they were with, in the space the connection shares with. */
async function shareItems(deps: ConnectDeps, p: Principal, id: string): Promise<void> {
  const { c, items } = await deps.db.withView(own(p), async (tx) => ({ c: await load(tx, ownLayer(p.viewer!), id), items: await itemsOf(tx, id) }));
  const [s, v] = [await spaceFor(deps, p, c.share), await deps.vocab.get()];
  // Looked up as the space sees it: what someone keeps to themselves about a person must not decide what the team is told.
  const entries = await deps.db.withView(s.view, (tx) => entriesOf(tx, s, v, emailsIn(items)));
  const rows = items.flatMap((i) =>
    [...new Set(i.people.flatMap((x) => entries.get(x.email) ?? []))].map((entity_id) => ({
      key: i.key, entity_id, starts_at: i.starts_at, ends_at: i.ends_at, title: c.share === 'when' ? null : i.title,
    })),
  );
  await deps.db.withView(both(p.viewer!), async (tx) => {
    if ((await load(tx, ownLayer(p.viewer!), id, true)).share !== c.share) throw conflict('the connection has just been changed; try again');
    const gone = await unshare(tx, id);
    await tx`
      insert into crm_meeting (layer_id, connection_id, key, entity_id, account_id, starts_at, ends_at, title)
      select ${s.layer}, ${id}, x.key, x.entity_id, ${p.viewer!}, x.starts_at, x.ends_at, x.title
      from jsonb_to_recordset(${tx.json(rows as never)}::jsonb) as x(key text, entity_id text, starts_at timestamptz, ends_at timestamptz, title text)`;
    await touch(tx, s, [...new Set([...gone, ...rows].map((r) => r.entity_id))]);
  });
}

/** Takes back what a connection shared, and says what that was about. */
async function unshare(tx: Tx, id: string): Promise<{ entity_id: string }[]> {
  const gone = await tx<{ layer_id: string; entity_id: string }[]>`delete from crm_meeting where connection_id = ${id} returning layer_id, entity_id`;
  for (const layer of new Set(gone.map((r) => r.layer_id))) {
    await touch(tx, { layer }, [...new Set(gone.filter((r) => r.layer_id === layer).map((r) => r.entity_id))]);
  }
  return gone;
}

const patch = z.object({ share: z.enum(SHARE) }).strict();

export async function updateConnection(deps: ConnectDeps, p: Principal, id: string, body: unknown): Promise<Connection> {
  requireCan(p, 'team');
  const { share } = parse(patch, body);
  await deps.db.withView(both(p.viewer!), async (tx) => {
    await load(tx, ownLayer(p.viewer!), id, true);
    await unshare(tx, id);
    await tx`update crm_connection set share = ${share} where id = ${id}`;
  });
  await shareItems(deps, p, id);
  return (await listConnections(deps, p, id))[0]!;
}

/** Works for someone who has left the team too: it is their calendar. */
export async function removeConnection(deps: ConnectDeps, p: Principal, id: string): Promise<void> {
  requireRole(p, 'user');
  await deps.db.withView(both(p.viewer!), async (tx) => {
    await load(tx, ownLayer(p.viewer!), id, true);
    await unshare(tx, id);
    await tx`delete from crm_connection where id = ${id}`;
  });
}

/** Reads the calendar again. What goes wrong is kept for its owner to see. */
export async function syncConnection(deps: ConnectDeps, p: Principal, id: string): Promise<Connection> {
  requireCan(p, 'team');
  const c = await deps.db.withView(own(p), (tx) => load(tx, ownLayer(p.viewer!), id));
  try {
    await save(deps, p, c.id, (await read(deps, c.account_id, c.secret)).items);
  } catch (err) {
    if (!(err instanceof LinkError)) throw err;
    await deps.db.withView(own(p), (tx) => tx`update crm_connection set error = ${err.message} where id = ${c.id}`);
  }
  return (await listConnections(deps, p, c.id))[0]!;
}

/** People from the meetings who are not in the space, the ones met most often first. */
export async function missingPeople(deps: ConnectDeps, p: Principal, id: string): Promise<Missing[]> {
  requireCan(p, 'team');
  const { c, items } = await deps.db.withView(own(p), async (tx) => ({ c: await load(tx, ownLayer(p.viewer!), id), items: await itemsOf(tx, id) }));
  const [s, v] = [await spaceFor(deps, p, c.share), await deps.vocab.get()];
  const seen = new Map<string, Omit<Missing, 'entity'>>();
  for (const i of items.filter((i) => i.starts_at.getTime() <= Date.now())) {
    for (const { email, name } of i.people) {
      const was = seen.get(email);
      seen.set(email, { email, name: was?.name ?? name, times: (was?.times ?? 0) + 1, last_at: was?.last_at ?? i.starts_at.toISOString() });
    }
  }
  const kinds = personKinds(v);
  return deps.db.withView(s.view, async (tx) => {
    const entries = await entriesOf(tx, s, v, [...seen.keys()]);
    const known = (email: string) => (entries.get(email) ?? []).some((e) => kinds.includes(e.split(':')[1]!));
    const missing = [...seen.values()]
      .filter((x) => !known(x.email) && !isShared('person', 'email', x.email, null))
      .sort((a, b) => b.times - a.times || b.last_at.localeCompare(a.last_at))
      .slice(0, MAX_MISSING);
    const found = await inspectKeys(tx, missing.map((x) => ({ kind: kinds[0]!, name: x.name, keys: [{ predicate: 'email', value: x.email }] })));
    const refs = await refsWithLabels(tx, s, found.flatMap((m) => m.id ? [m.id] : []));
    return missing.flatMap((x, i) => {
      const match = found[i]!;
      if (match.review || match.ignored.length) return [];
      return [{ ...x, entity: match.id ? refs.get(match.id)! : null }];
    });
  });
}

const personKinds = (v: Vocab) => [...(v.predicates.get('email')?.subject_kinds ?? [])];

const chosen = z.object({ emails: z.array(z.string().max(254)).min(1).max(MAX_MISSING) }).strict();

/** Adds people from the meetings to the space, with their meetings. */
export async function addPeople(deps: ConnectDeps, p: Principal, id: string, body: unknown): Promise<{ added: number }> {
  requireCan(p, 'team');
  const { emails } = parse(chosen, body);
  const people = (await missingPeople(deps, p, id)).filter((x) => emails.includes(x.email));
  const { share } = await deps.db.withView(own(p), (tx) => load(tx, ownLayer(p.viewer!), id));
  const s = await spaceFor(deps, p, share);
  const kind = personKinds(await deps.vocab.get())[0]!;
  const named = people.map((x) => ({ ...x, label: x.entity?.name ?? x.name ?? x.email.split('@')[0]! }));
  const made = await makeEntries(deps.db, deps.writer, placeOf(s), named.map((x) => ({ kind, name: x.label, keys: [{ predicate: 'email', value: x.email }] })));
  const added = await deps.db.withView(s.view, async (tx) => {
    await ensureSpace(tx, s);
    const added = await addRecords(tx, s, made.map((m, i) => ({ id: m.id, kind, label: named[i]!.label })));
    await logEvents(tx, s, made.filter((m) => added.has(m.id)).map((m) => ({ entity: m.id, verb: m.created ? 'created' : 'added' })));
    return added.size;
  });
  await shareItems(deps, p, id);
  return { added };
}

/** Titles the caller keeps to themselves, for meetings the space shows without one. */
export async function ownTitles(db: Db, account: string, keys: readonly string[]): Promise<Map<string, string>> {
  if (keys.length === 0) return new Map();
  const rows = await db.withView({ visible: [ownLayer(account)], writable: [] }, (tx) =>
    tx<{ key: string; title: string }[]>`select key, title from crm_connection_item where layer_id = ${ownLayer(account)} and title is not null and key = any(${[...keys]}::text[])`);
  return new Map(rows.map((r) => [r.key, r.title]));
}

/** The next connection to read, now claimed for an hour. Only those of people who are still on the team. */
async function nextDue(db: Db): Promise<{ id: string; account_id: string; role: GraphRole } | undefined> {
  const accounts = await db.withView(NO_VIEW, (tx) => tx<{ id: string; role: GraphRole }[]>`select id, role from account where status = 'active' and role <> 'member'`);
  const layers = accounts.map((a) => ownLayer(a.id));
  const [due] = await db.withView({ visible: layers, writable: layers }, (tx) =>
    tx<{ id: string; account_id: string }[]>`
      update crm_connection set next_at = now() + interval '1 hour'
      where id = (select id from crm_connection where layer_id = any(${layers}::text[]) and next_at <= now() order by next_at limit 1 for update skip locked)
      returning id, account_id`);
  return due && { ...due, role: accounts.find((a) => a.id === due.account_id)!.role };
}

export async function syncDue(deps: ConnectDeps): Promise<number> {
  let n = 0;
  for (let due = await nextDue(deps.db); due; due = await nextDue(deps.db), n++) {
    await syncConnection(deps, { role: 'user', viewer: due.account_id, graphRole: due.role }, due.id);
  }
  return n;
}

export function watchConnections(deps: ConnectDeps, log: (line: Record<string, unknown>) => void, everyMs = 60_000): () => void {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await syncDue(deps);
    } catch (err) {
      log({ at: new Date().toISOString(), level: 'error', msg: 'reading a connection failed', error: err instanceof Error ? err.message : String(err) });
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
