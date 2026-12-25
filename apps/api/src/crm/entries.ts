/**
 * Entries in a space: finding or creating the entity behind a name, domain or handle, and what the
 * space keeps about it.
 *
 * A person's write never mints an `rbx:` id. It first looks for a visible entity with the same
 * identity key; only when there is none does it create a `local:` one in the space's layer.
 * `reconcile` later points that one at the public entity a bot found (merged_into on the local row,
 * which nobody outside the layer can read) and moves the space's rows over.
 */
import { z } from 'zod';
import type { Db, Tx, View } from '../db.js';
import { canonicalIds, entityRefs, type EntityRef } from '../entities.js';
import { badRequest, notFound } from '../errors.js';
import { foldFacts } from '../fold.js';
import { isShared, MAX_HOLDERS } from '../keys.js';
import { isNormalizerName, normalizers } from '../normalize.js';
import type { Vocab } from '../vocab.js';
import type { Actor, Writer } from '../writer.js';
import type { Space } from './access.js';
import { loadCards } from './cards.js';
import { loadNotes, loadTasks } from './notes.js';
import { loadFields, peopleIndex, spacePeople } from './settings.js';
import { accountId, ensureSpace, entityIdParam, label, logEvents, newId, parse, type EventInput } from './util.js';
import { entriesIn, loadValues, parseValues, saveValues, type ValueChange } from './values.js';

export interface Key {
  predicate: string;
  value: string;
}

/** Strongest first: the first key that finds something decides. */
const KEY_ORDER = ['wikidata', 'domain', 'linkedin', 'x_handle', 'github', 'email', 'website', 'url'];
const rank = (p: string) => (KEY_ORDER.includes(p) ? KEY_ORDER.indexOf(p) : KEY_ORDER.length);

/** Normalizes an identity value the way every other writer does; null when it is not one. */
export function normalizeKey(vocab: Vocab, kind: string, predicate: string, raw: string): Key | null {
  const p = vocab.predicates.get(predicate);
  if (!p?.meta.identity || !p.subject_kinds.includes(kind) || !isNormalizerName(p.meta.normalize)) return null;
  const value = normalizers[p.meta.normalize](raw);
  if (value === null || value.length > 1000 || (p.meta.normalize !== 'exact' && /\s/.test(value))) return null;
  return { predicate, value };
}

export interface Wanted {
  kind: string;
  name: string | null;
  keys: Key[];
}

/** The keys that say who this is; `info@acme.com` or `linktr.ee` is kept as a fact only. */
export const telling = (w: Wanted) => w.keys.filter((k) => !isShared(w.kind, k.predicate, k.value, w.name));

/** For each wanted entry, the un-merged entities its keys find, the strongest key's first. */
export async function findByKeys(tx: Tx, wanted: readonly Wanted[]): Promise<string[][]> {
  const rows = wanted.flatMap((w, i) => telling(w).map((k) => ({ i, kind: w.kind, predicate: k.predicate, value: k.value, rank: rank(k.predicate) })));
  if (rows.length === 0) return wanted.map(() => []);
  const hits = await tx<{ i: number; rank: number; key: string; id: string }[]>`
    select distinct x.i, x.rank, x.predicate || ' ' || x.value as key, e.id
    from jsonb_to_recordset(${tx.json(rows as never)}::jsonb) as x(i int, kind text, predicate text, value text, rank int)
    join claim c on c.predicate = x.predicate and c.value_text = x.value and c.object_id is null and not c.retract
    join entity e on e.id = c.subject and e.kind = x.kind
    order by x.i, x.rank, e.id`;
  const canon = await canonicalIds(tx, hits.map((h) => h.id));
  const holders = new Map<string, Set<string>>();
  for (const h of hits) holders.set(`${h.i} ${h.key}`, (holders.get(`${h.i} ${h.key}`) ?? new Set()).add(canon.get(h.id) ?? h.id));
  const out: string[][] = wanted.map(() => []);
  for (const h of hits) {
    const id = canon.get(h.id) ?? h.id;
    if (holders.get(`${h.i} ${h.key}`)!.size <= MAX_HOLDERS && !out[h.i]!.includes(id)) out[h.i]!.push(id);
  }
  return out;
}

/** Un-merged entities whose visible name is exactly this one, ignoring case. */
export async function findByName(tx: Tx, wanted: readonly { kind: string; name: string }[]): Promise<string[][]> {
  if (wanted.length === 0) return [];
  const rows = wanted.map((w, i) => ({ i, kind: w.kind, name: w.name.trim().toLowerCase() }));
  const hits = await tx<{ i: number; id: string }[]>`
    with x as materialized (select * from jsonb_to_recordset(${tx.json(rows as never)}::jsonb) as x(i int, kind text, name text)),
    own as materialized (
      select c.subject, lower(c.value_text) as name from claim c join layer l on l.id = c.layer_id
      where l.scope <> 'public' and c.layer_id = any(rebox_visible()) and c.predicate = 'name' and not c.retract)
    select x.i, e.id from x join search_name s on lower(s.name) = x.name and s.layer_id = any(rebox_visible())
      join entity e on e.id = s.entity_id and e.kind = x.kind
    union
    select x.i, e.id from x join own o on o.name = x.name join entity e on e.id = o.subject and e.kind = x.kind`;
  const canon = await canonicalIds(tx, hits.map((h) => h.id));
  const out: string[][] = wanted.map(() => []);
  for (const h of hits) {
    const id = canon.get(h.id) ?? h.id;
    if (!out[h.i]!.includes(id)) out[h.i]!.push(id);
  }
  return out;
}

/** The same key always gives the same id, so two people adding a company at once make one entry. */
export function localId(s: Space, entry: Wanted, fallback: string): string {
  const { kind } = entry;
  const key = telling(entry).sort((a, b) => rank(a.predicate) - rank(b.predicate))[0];
  const seed = key ? `${kind}|${key.predicate}|${key.value}` : fallback;
  return `local:${kind}:${s.idPrefix}${s.digest(seed).slice(0, 20)}`;
}

/** Where entries are made: a space, or the graph itself. */
export interface Place {
  layer: string;
  view: View;
  actor: Actor;
  /** The ids of entries that nothing visible matches; the same entry and seed always give the same id. */
  newIds(tx: Tx, entries: readonly { entry: Wanted; seed: string }[]): Promise<string[]>;
  /** What tells one statement from the next in the layer: an entry may have several values of `many`. */
  sourceRef(predicate: string, value: unknown, many: boolean): string;
  /** The same for a link that an import states. */
  linkRef: string;
}

const text = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));

export const placeOf = (s: Space): Place => ({
  layer: s.layer,
  view: s.view,
  actor: s.actor,
  newIds: async (_tx, entries) => entries.map(({ entry, seed }) => localId(s, entry, seed)),
  sourceRef: (predicate, value, many) => `crm:${many ? `${predicate}:${text(value)}` : predicate}`.slice(0, 1000),
  linkRef: 'crm:import',
});

export interface Fact {
  predicate: string;
  value: unknown;
  /** The entry may have several. */
  many: boolean;
}

export interface EntryInput {
  kind: string;
  name: string | null;
  keys: Key[];
  facts?: Fact[];
  /** Use this entity instead of looking for one. */
  entity?: string | null;
  /** Makes the id of an entry that has no key; random when absent. */
  seed?: string;
}

export interface MadeEntry {
  id: string;
  created: boolean;
}

/**
 * Finds or creates the entity behind each input and fills in what is not known yet: a found entity
 * keeps its name and gains only keys and facts nobody has stated, unless `replace` lets a new value
 * take the place of one. Claims go through the writer, the only write path for facts; it commits
 * before the caller stores rows about the entries, and repeating the call after a failure finds the
 * same entities.
 */
export async function makeEntries(db: Db, writer: Writer, place: Place, inputs: readonly EntryInput[], replace = false): Promise<MadeEntry[]> {
  const { made, claims } = await db.withView(place.view, async (tx) => {
    const found = await findByKeys(tx, inputs);
    const ids = await place.newIds(tx, inputs.map((entry) => ({ entry, seed: entry.seed ?? newId() })));
    const made = inputs.map((input, i): MadeEntry => {
      const id = input.entity ?? found[i]![0];
      return id ? { id, created: false } : { id: ids[i]!, created: true };
    });
    const statements = inputs.flatMap((input, i) => [
      ...(made[i]!.created ? [{ i, predicate: 'name', value: (input.name ?? nameFromKey(input.keys)) as unknown, many: false }] : []),
      ...input.keys.map((k) => ({ i, predicate: k.predicate, value: k.value as unknown, many: true })),
      ...(input.facts ?? []).map((f) => ({ i, ...f })),
    ]);
    const existing = made.filter((m) => !m.created).map((m) => m.id);
    const known = new Map<string, Set<string>>();
    if (existing.length) {
      const predicates = [...new Set(statements.map((x) => x.predicate))];
      for (const f of await foldFacts(tx, { roots: existing, dir: 'out', attributesOnly: true, predicates })) {
        const of = known.get(f.root) ?? new Set<string>();
        of.add(f.predicate).add(`${f.predicate}=${JSON.stringify(f.value)}`);
        known.set(f.root, of);
      }
    }
    const stated = new Set<string>();
    const claims = statements.flatMap(({ i, predicate, value, many }) => {
      const { id, created } = made[i]!;
      if (value === null || value === undefined) return [];
      const have = known.get(id);
      if (many || replace ? have?.has(`${predicate}=${JSON.stringify(value)}`) : have?.has(predicate)) return [];
      // Two rows about one entry: the first one to state something wins.
      const statement = `${id} ${predicate}${many ? ` ${text(value)}` : ''}`;
      if (stated.has(statement)) return [];
      stated.add(statement);
      const subject = created ? { mint: { id, kind: inputs[i]!.kind } } : { id };
      return [{ subject, predicate, value, source_ref: place.sourceRef(predicate, value, many) }];
    });
    return { made, claims };
  });
  for (let i = 0; i < claims.length; i += 1000) {
    await writer.write({ layer: place.layer, claims: claims.slice(i, i + 1000) }, place.actor);
  }
  return made;
}

/** "acme.com" → "Acme": something to show until a person or a bot names it. */
function nameFromKey(keys: readonly Key[]): string {
  const k = keys[0]!;
  if (k.predicate === 'domain') {
    const word = k.value.split('.')[0]!;
    return word.charAt(0).toUpperCase() + word.slice(1);
  }
  return k.value.replace(/^https?:\/\//, '');
}

export interface RecordInput {
  id: string;
  kind: string;
  label: string | null;
  owner?: string | null;
}

/** Marks entities as in the space. Ones already there keep their owner. Returns the new ones. */
export async function addRecords(tx: Tx, s: Space, records: readonly RecordInput[], importId: string | null = null): Promise<Set<string>> {
  if (records.length === 0) return new Set();
  const unique = [...new Map(records.map((r) => [r.id, r])).values()];
  const rows = unique.map((r) => ({ entity_id: r.id, kind: r.kind, label: r.label, owner: r.owner ?? null }));
  const added = await tx<{ entity_id: string }[]>`
    insert into crm_record (layer_id, entity_id, kind, label, owner, import_id, added_by)
    select ${s.layer}, x.entity_id, x.kind, x.label, x.owner, ${importId}, ${s.account}
    from jsonb_to_recordset(${tx.json(rows as never)}::jsonb) as x(entity_id text, kind text, label text, owner text)
    on conflict (layer_id, entity_id) do nothing returning entity_id`;
  return new Set(added.map((r) => r.entity_id));
}

/** The un-merged id behind `id`, or 404 when the caller cannot see it. */
export async function visibleEntity(tx: Tx, id: string): Promise<{ id: string; kind: string }> {
  const canon = (await canonicalIds(tx, [id])).get(id);
  if (!canon) throw notFound('no such entry');
  return { id: canon, kind: canon.split(':')[1]! };
}

/** Puts entities a note, task or card is about into the space, with the name they have now. */
export async function track(tx: Tx, s: Space, ids: readonly string[]): Promise<string[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  await ensureSpace(tx, s);
  const canon = await canonicalIds(tx, unique);
  const missing = unique.find((id) => !canon.has(id));
  if (missing) throw badRequest(`no such entry ${missing}`);
  const resolved = [...new Set(canon.values())];
  const refs = await entityRefs(tx, resolved);
  const added = await addRecords(tx, s, resolved.map((id) => ({ id, kind: refs.get(id)!.kind, label: refs.get(id)!.name })));
  await logEvents(tx, s, [...added].map((entity) => ({ entity, verb: 'added' })));
  return resolved;
}

const entryInput = z
  .object({
    entity: entityIdParam.optional(),
    kind: z.string().optional(),
    name: label(300).optional(),
    keys: z.record(z.string(), z.string().max(2000)).default({}),
    owner: accountId.nullish(),
    values: z.record(z.string(), z.unknown()).default({}),
  })
  .strict()
  .refine((e) => e.entity !== undefined || (e.kind !== undefined && (e.name !== undefined || Object.keys(e.keys).length > 0)), 'give an entity, or a kind with a name or a key');

/** POST entries: adds something to the space, creating it when nothing visible has its keys. */
export async function addEntry(db: Db, writer: Writer, vocab: Vocab, s: Space, body: unknown): Promise<{ id: string; created: boolean; added: boolean }> {
  const input = parse(entryInput, body);
  const kind = input.entity ? input.entity.split(':')[1]! : input.kind!;
  if (!vocab.kinds.has(kind)) throw badRequest(`kind: unknown kind ${JSON.stringify(kind)}`);
  if (input.name && !vocab.predicates.get('name')?.subject_kinds.includes(kind)) throw badRequest(`kind: ${kind} has no names on this graph`);
  const keys = Object.entries(input.keys).map(([predicate, raw]) => {
    const key = normalizeKey(vocab, kind, predicate, raw);
    if (!key) throw badRequest(`${JSON.stringify(raw)} is not a valid ${vocab.predicates.get(predicate)?.meta.label ?? predicate}`);
    return key;
  });
  await db.withView(s.view, (tx) => ensureSpace(tx, s));
  let made: MadeEntry;
  if (input.entity) made = { id: (await db.withView(s.view, (tx) => visibleEntity(tx, input.entity!))).id, created: false };
  else [made] = (await makeEntries(db, writer, placeOf(s), [{ kind, name: input.name ?? null, keys }])) as [MadeEntry];
  const added = await db.withView(s.view, async (tx) => {
    const ref = (await entityRefs(tx, [made.id])).get(made.id);
    const added = await addRecords(tx, s, [{ id: made.id, kind, label: ref?.name ?? null }]);
    if (added.size) await logEvents(tx, s, [{ entity: made.id, verb: made.created ? 'created' : 'added' }]);
    await patchEntry(tx, s, made.id, { owner: input.owner ?? undefined, values: input.values });
    return added.size > 0;
  });
  return { ...made, added };
}

interface RecordRow {
  entity_id: string;
  owner: string | null;
  last_touch_at: Date | null;
  last_touch_by: string | null;
  added_by: string;
  added_at: Date;
}

/** Everything the space keeps about one entry. */
export async function entryPanel(tx: Tx, s: Space, rawId: string) {
  const { id } = await visibleEntity(tx, rawId);
  const [[record], values, linked, cards, notes, tasks, meetings, ties, contacts] = await Promise.all([
    tx<RecordRow[]>`select entity_id, owner, last_touch_at, last_touch_by, added_by, added_at from crm_record where layer_id = ${s.layer} and entity_id = ${id}`,
    loadValues(tx, s, [id]),
    loadLinked(tx, s, id),
    loadCards(tx, s, { entity: id }),
    loadNotes(tx, s, { entity: id, limit: 20 }),
    loadTasks(tx, s, { entity: id, limit: 50 }),
    loadMeetings(tx, s, id),
    tx<{ account_id: string; strength: number; context: string | null }[]>`
      select account_id, strength, context from crm_tie where layer_id = ${s.layer} and entity_id = ${id}`,
    tx<{ account_id: string; n: number; last_at: Date }[]>`
      select account_id, count(*)::int as n, max(at) as last_at from (
        select n.author as account_id, n.happened_at as at from crm_note_entry x join crm_note n on n.id = x.note_id
        where x.layer_id = ${s.layer} and x.entity_id = ${id} and n.type <> 'note' and n.happened_at <= now()
        union all
        select account_id, starts_at from crm_meeting where layer_id = ${s.layer} and entity_id = ${id} and starts_at <= now()) t
      group by 1`,
  ]);
  const known = new Map<string, { account: string; strength: number | null; context: string | null; touches: number; last_at: string | null }>();
  const of = (account: string) => {
    const k = known.get(account) ?? { account, strength: null, context: null, touches: 0, last_at: null };
    known.set(account, k);
    return k;
  };
  for (const t of ties) Object.assign(of(t.account_id), { strength: t.strength, context: t.context });
  for (const c of contacts) Object.assign(of(c.account_id), { touches: c.n, last_at: c.last_at.toISOString() });
  return {
    id,
    in_space: Boolean(record),
    owner: record?.owner ?? null,
    added_by: record?.added_by ?? null,
    added_at: record?.added_at.toISOString() ?? null,
    last_touch: record?.last_touch_at ? { at: record.last_touch_at.toISOString(), by: record.last_touch_by } : null,
    values: values.get(id)!,
    linked,
    cards,
    notes,
    tasks,
    meetings,
    known_by: [...known.values()].sort((a, b) => (b.strength ?? 0) - (a.strength ?? 0) || b.touches - a.touches || a.account.localeCompare(b.account)),
  };
}

export interface Meeting {
  key: string;
  at: string;
  ends_at: string;
  /** Null when whoever was there keeps it to themselves. */
  title: string | null;
  /** The accounts that were there. */
  who: string[];
}

/** From the calendars people connected (CONTRACTS §24): the next one, and the last ten. */
async function loadMeetings(tx: Tx, s: Space, id: string): Promise<Meeting[]> {
  const rows = await tx<{ key: string; at: Date; ends_at: Date; title: string | null; who: string[] }[]>`
    with m as (
      select key, min(starts_at) as at, max(ends_at) as ends_at, max(title) as title, array_agg(distinct account_id order by account_id) as who
      from crm_meeting where layer_id = ${s.layer} and entity_id = ${id} group by key)
    (select * from m where at > now() order by at limit 1) union all (select * from m where at <= now() order by at desc limit 10)`;
  return rows.map((m) => ({ ...m, at: m.at.toISOString(), ends_at: m.ends_at.toISOString() }));
}

const MAX_LINKED = 200;

/** What points at the entry through fields that have a name for this side, by field. A deal's field gives the deal's entry and its card. */
async function loadLinked(tx: Tx, s: Space, id: string): Promise<Record<string, { entity: EntityRef; card: string | null }[]>> {
  const rows = await tx<{ field_id: string; card: string | null; entity: string }[]>`
    select l.field_id, c.id as card, coalesce(c.entity_id, l.subject) as entity
    from crm_link l join crm_field f on f.id = l.field_id and f.inverse_name is not null
    left join crm_card c on f.pipeline_id is not null and c.id = l.subject
    where l.layer_id = ${s.layer} and l.entity_id = ${id} order by l.field_id, l.subject limit ${MAX_LINKED}`;
  const refs = await refsWithLabels(tx, s, rows.map((r) => r.entity));
  const out: Record<string, { entity: EntityRef; card: string | null }[]> = {};
  for (const r of rows) (out[r.field_id] ??= []).push({ entity: refs.get(r.entity)!, card: r.card });
  return out;
}

const entryIds = z.array(entityIdParam).max(200).default([]);
export const entryPatch = z
  .object({
    owner: accountId.nullable().optional(),
    values: z.record(z.string(), z.unknown()).default({}),
    /** The other side of fields that hold entries: whose value starts or stops holding this one. */
    linked: z.record(z.string(), z.object({ add: entryIds, remove: entryIds }).strict()).default({}),
  })
  .strict();

/** Sets the owner and custom fields; something not in the space yet is added first. */
export async function patchEntry(tx: Tx, s: Space, rawId: string, patch: { owner?: string | null | undefined; values: Record<string, unknown>; linked?: z.infer<typeof entryPatch>['linked'] }): Promise<void> {
  const [id] = await track(tx, s, [rawId]);
  const kind = id!.split(':')[1];
  const people = peopleIndex(await spacePeople(tx, s));
  const events: EventInput[] = [];
  if (patch.owner !== undefined) {
    if (patch.owner !== null && !people.has(patch.owner)) throw badRequest('owner: is not someone in this space');
    const [was] = await tx<{ owner: string | null }[]>`select owner from crm_record where layer_id = ${s.layer} and entity_id = ${id!}`;
    if (was!.owner !== patch.owner) {
      await tx`update crm_record set owner = ${patch.owner} where layer_id = ${s.layer} and entity_id = ${id!}`;
      events.push({ entity: id!, verb: 'owner', data: { from: was!.owner, to: patch.owner } });
    }
  }
  if (Object.keys(patch.values).length) {
    const fields = (await loadFields(tx, s)).filter((f) => f.kind === kind);
    const changed = await saveValues(tx, s, parseValues(fields, patch.values, id!, { people }));
    events.push(...changed.map((c) => ({ entity: id!, verb: 'field', data: { field: c.field.id, from: c.before, to: c.value } })));
  }
  const relinked = await saveValues(tx, s, await linkChanges(tx, s, id!, patch.linked ?? {}));
  events.push(...relinked.map((c) => ({ entity: c.subject, verb: 'field', data: { field: c.field.id, from: c.before, to: c.value } })));
  await logEvents(tx, s, events);
}

/** The values of other entries that change when `id` is linked or unlinked from its own side. */
async function linkChanges(tx: Tx, s: Space, id: string, linked: z.infer<typeof entryPatch>['linked']): Promise<ValueChange[]> {
  if (Object.keys(linked).length === 0) return [];
  const fields = await loadFields(tx, s);
  const changes: ValueChange[] = [];
  for (const [fieldId, { add, remove }] of Object.entries(linked)) {
    const field = fields.find((f) => f.id === fieldId && f.kind !== null && f.inverse_name !== null);
    if (!field) throw badRequest(`linked: no such field ${fieldId}`);
    if (field.target_kind && field.target_kind !== id.split(':')[1]) throw badRequest(`linked: ${field.name} takes a ${field.target_kind}`);
    if (add.some((e) => e.split(':')[1] !== field.kind)) throw badRequest(`linked: ${field.name} is a field of ${field.kind} entries`);
    const added = await track(tx, s, add);
    const subjects = [...added, ...remove.filter((e) => !added.includes(e))];
    const had = await tx<{ subject: string; value: unknown }[]>`
      select subject, value from crm_value where layer_id = ${s.layer} and field_id = ${field.id} and subject = any(${subjects}::text[]) order by subject for update`;
    const held = new Map(had.map((v) => [v.subject, entriesIn(v.value)]));
    for (const subject of subjects) {
      const others = (held.get(subject) ?? []).filter((e) => e !== id);
      const next = !added.includes(subject) ? others : field.type === 'entry' ? [id] : [...others, id];
      changes.push({ field, subject, value: next.length === 0 ? null : field.type === 'entry' ? next[0] : next });
    }
  }
  return changes;
}

/**
 * Takes entries out of the space with everything kept about them. An entity the space created goes
 * too, unless something else still points at it.
 */
export async function removeEntries(tx: Tx, s: Pick<Space, 'layer'>, ids: readonly string[]): Promise<number> {
  const list = [...ids];
  const gone = await tx`delete from crm_record where layer_id = ${s.layer} and entity_id = any(${list}::text[])`;
  await tx`
    delete from crm_value where layer_id = ${s.layer} and (subject = any(${list}::text[])
      or subject in (select id from crm_card where layer_id = ${s.layer} and entity_id = any(${list}::text[])))`;
  await tx`
    delete from crm_import_change where layer_id = ${s.layer} and (subject = any(${list}::text[])
      or subject in (select id from crm_card where layer_id = ${s.layer} and entity_id = any(${list}::text[])))`;
  await tx`delete from crm_card where layer_id = ${s.layer} and entity_id = any(${list}::text[])`;
  await tx`delete from crm_tie where layer_id = ${s.layer} and entity_id = any(${list}::text[])`;
  await tx`delete from crm_event where layer_id = ${s.layer} and entity_id = any(${list}::text[])`;
  await tx`delete from crm_meeting where layer_id = ${s.layer} and entity_id = any(${list}::text[])`;
  const notes = await tx<{ id: string }[]>`delete from crm_note_entry where layer_id = ${s.layer} and entity_id = any(${list}::text[]) returning note_id as id`;
  const tasks = await tx<{ id: string }[]>`delete from crm_task_entry where layer_id = ${s.layer} and entity_id = any(${list}::text[]) returning task_id as id`;
  await tx`delete from crm_note n where n.id = any(${notes.map((n) => n.id)}::text[]) and not exists (select 1 from crm_note_entry x where x.note_id = n.id)`;
  await tx`delete from crm_task t where t.id = any(${tasks.map((t) => t.id)}::text[]) and not exists (select 1 from crm_task_entry x where x.task_id = t.id)`;
  // Links between two entries that both go would otherwise keep each other alive.
  await tx`
    delete from claim c using entity e where c.layer_id = ${s.layer} and e.id = c.subject and e.home_layer = ${s.layer} and e.id = any(${list}::text[])
      and not exists (select 1 from claim o where o.object_id = e.id and not (o.subject = any(${list}::text[])))`;
  const deleted = await tx<{ id: string }[]>`
    delete from entity e where e.home_layer = ${s.layer} and e.id = any(${list}::text[])
      and not exists (select 1 from claim c where c.subject = e.id or c.object_id = e.id)
      and not exists (select 1 from entity m where m.merged_into = e.id) returning e.id`;
  await swapInValues(tx, s, deleted.map((e) => e.id), null);
  return gone.count;
}

/** In fields that hold entries, puts `into` in the place of `ids`, or takes them out. */
async function swapInValues(tx: Tx, s: Pick<Space, 'layer'>, ids: readonly string[], into: string | null): Promise<void> {
  if (ids.length === 0) return;
  await tx`
    with at as (select distinct field_id, subject from crm_link where layer_id = ${s.layer} and entity_id = any(${[...ids]}::text[])),
    held as (
      select v.field_id, v.subject, jsonb_typeof(v.value) = 'array' as many, case when e.id = any(${[...ids]}::text[]) then ${into}::text else e.id end as id, e.at
      from at join crm_value v using (field_id, subject),
        jsonb_array_elements_text(case jsonb_typeof(v.value) when 'array' then v.value else jsonb_build_array(v.value) end) with ordinality as e(id, at)),
    kept as (select field_id, subject, many, id, min(at) as at from held where id is not null group by 1, 2, 3, 4),
    next as (select field_id, subject, case when many then jsonb_agg(id order by at) else to_jsonb(min(id)) end as value from kept group by field_id, subject, many),
    gone as (delete from crm_value v using at where v.field_id = at.field_id and v.subject = at.subject and not exists (select 1 from next n where n.field_id = at.field_id and n.subject = at.subject))
    update crm_value v set value = n.value from next n where v.field_id = n.field_id and v.subject = n.subject`;
}

/** For a takedown: every space forgets these entities. The caller can write to every layer. */
export async function forgetEverywhere(tx: Tx, ids: readonly string[]): Promise<void> {
  for (const { layer_id: layer } of await tx<{ layer_id: string }[]>`select layer_id from crm_space`) {
    await removeEntries(tx, { layer }, ids);
    await swapInValues(tx, { layer }, ids, null);
  }
  const quoted = ids.map((id) => `%"${id}"%`);
  await tx`update crm_value set prev = null where prev::text like any(${quoted}::text[])`;
  await tx`delete from crm_event where verb in ('field', 'card_field') and data::text like any(${quoted}::text[])`;
}

const RECONCILE_EVERY_S = 60;

/**
 * Points entries this space created at the public entities that have since appeared with the same
 * key, and moves the space's rows from any merged entity to the one it became. At most once a
 * minute per space, by whichever request comes first; the others do not wait for it.
 */
export async function reconcile(tx: Tx, s: Space, force = false): Promise<number> {
  const due = await tx`
    update crm_space set reconciled_at = now()
    where layer_id = (select layer_id from crm_space where layer_id = ${s.layer}
      and (${force} or reconciled_at is null or reconciled_at < now() - make_interval(secs => ${RECONCILE_EVERY_S})) for update skip locked)`;
  if (due.count === 0) return 0;
  const twins = await tx<{ id: string; twins: string[] }[]>`
    select e.id, array_agg(distinct pe.id) as twins
    from entity e
    join claim c on c.subject = e.id and c.layer_id = ${s.layer} and c.object_id is null and not c.retract
    join predicate p on p.id = c.predicate and (p.meta->>'identity')::boolean
    join claim pc on pc.predicate = c.predicate and pc.value_text = c.value_text and pc.object_id is null and not pc.retract
    join layer pl on pl.id = pc.layer_id and pl.scope = 'public'
    join entity pe on pe.id = pc.subject and pe.kind = e.kind
    where e.home_layer = ${s.layer} and e.merged_into is null
    group by e.id`;
  const canon = await canonicalIds(tx, twins.flatMap((t) => t.twins));
  for (const t of twins) {
    const targets = new Set(t.twins.map((id) => canon.get(id) ?? id));
    if (targets.size === 1) await tx`update entity set merged_into = ${[...targets][0]!} where id = ${t.id}`;
  }
  return followMerges(tx, s);
}

async function followMerges(tx: Tx, s: Space): Promise<number> {
  const merged = await tx<{ id: string }[]>`
    select e.id from entity e where e.merged_into is not null and e.id in (
      select entity_id from crm_record where layer_id = ${s.layer}
      union select entity_id from crm_card where layer_id = ${s.layer}
      union select entity_id from crm_note_entry where layer_id = ${s.layer}
      union select entity_id from crm_task_entry where layer_id = ${s.layer}
      union select entity_id from crm_meeting where layer_id = ${s.layer}
      union select entity_id from crm_link where layer_id = ${s.layer})`;
  if (merged.length === 0) return 0;
  const canon = await canonicalIds(tx, merged.map((m) => m.id));
  for (const [from, into] of canon) {
    if (from === into) continue;
    await tx`
      insert into crm_record (layer_id, entity_id, kind, label, owner, last_touch_at, last_touch_by, import_id, added_by, added_at)
      select layer_id, ${into}, kind, label, owner, last_touch_at, last_touch_by, import_id, added_by, added_at
      from crm_record where layer_id = ${s.layer} and entity_id = ${from}
      on conflict (layer_id, entity_id) do update set
        owner = coalesce(crm_record.owner, excluded.owner),
        last_touch_by = case when excluded.last_touch_at > coalesce(crm_record.last_touch_at, '-infinity') then excluded.last_touch_by else crm_record.last_touch_by end,
        last_touch_at = greatest(crm_record.last_touch_at, excluded.last_touch_at)`;
    await tx`delete from crm_record where layer_id = ${s.layer} and entity_id = ${from}`;
    await tx`
      update crm_value v set subject = ${into} where v.layer_id = ${s.layer} and v.subject = ${from}
        and not exists (select 1 from crm_value o where o.field_id = v.field_id and o.subject = ${into})`;
    await tx`delete from crm_value where layer_id = ${s.layer} and subject = ${from}`;
    await tx`update crm_card set entity_id = ${into} where layer_id = ${s.layer} and entity_id = ${from}`;
    await tx`
      update crm_import_change x set subject = ${into} where x.layer_id = ${s.layer} and x.subject = ${from}
        and not exists (select 1 from crm_import_change o where o.import_id = x.import_id and o.subject = ${into})`;
    await tx`update crm_event set entity_id = ${into} where layer_id = ${s.layer} and entity_id = ${from}`;
    await tx`
      update crm_tie t set entity_id = ${into} where t.layer_id = ${s.layer} and t.entity_id = ${from}
        and not exists (select 1 from crm_tie o where o.layer_id = t.layer_id and o.entity_id = ${into} and o.account_id = t.account_id)`;
    await tx`delete from crm_tie where layer_id = ${s.layer} and entity_id = ${from}`;
    for (const [table, owner] of [['crm_note_entry', 'note_id'], ['crm_task_entry', 'task_id']] as const) {
      await tx`
        update ${tx(table)} x set entity_id = ${into} where x.layer_id = ${s.layer} and x.entity_id = ${from}
          and not exists (select 1 from ${tx(table)} o where o.${tx(owner)} = x.${tx(owner)} and o.entity_id = ${into})`;
      await tx`delete from ${tx(table)} where layer_id = ${s.layer} and entity_id = ${from}`;
    }
    await tx`
      update crm_meeting m set entity_id = ${into} where m.layer_id = ${s.layer} and m.entity_id = ${from}
        and not exists (select 1 from crm_meeting o where o.connection_id = m.connection_id and o.key = m.key and o.entity_id = ${into})`;
    await tx`delete from crm_meeting where layer_id = ${s.layer} and entity_id = ${from}`;
    await swapInValues(tx, s, [from], into);
  }
  return merged.length;
}

/** Refs with the last known name for entities whose source is gone. */
export async function refsWithLabels(tx: Tx, s: Space, ids: readonly string[]): Promise<Map<string, EntityRef>> {
  const refs = await entityRefs(tx, ids);
  const lost = [...new Set(ids)].filter((id) => !refs.get(id)?.name);
  if (lost.length) {
    const rows = await tx<{ entity_id: string; kind: string; label: string | null }[]>`
      select entity_id, kind, label from crm_record where layer_id = ${s.layer} and entity_id = any(${lost}::text[])`;
    for (const r of rows) refs.set(r.entity_id, { id: r.entity_id, kind: r.kind, name: r.label });
  }
  for (const id of ids) if (!refs.has(id)) refs.set(id, { id, kind: id.split(':')[1]!, name: null });
  return refs;
}
