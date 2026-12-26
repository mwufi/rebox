/**
 * Copying entries from one graph to another. What is copied is read without a sign-in, so nothing
 * that only some people can see on the first graph ever reaches the second (CONTRACTS §16). It is
 * written there as ordinary changes, which say where they come from and can be undone.
 */
import { ApiError, createClient, isRedirect, type Client, type EditBody, type EntityRef, type EntityView, type Fact, type Predicate, type ServerCard } from '../api';
import { spaceOfLayer, type AddTo } from './audience';
import { periodOf } from './facts';
import type { ServerEntry } from './servers';

export interface Destination {
  server: ServerEntry;
  client: Client;
  card: ServerCard;
}

/** Who a person may add things for on a graph. */
export function addToOn({ you }: ServerCard): AddTo[] {
  if (you.role !== 'user') return [];
  return [...(you.can?.publish || you.can?.suggest ? (['everyone'] as const) : []), ...(you.spaces ?? [])];
}
export const suggests = (d: Destination, to: AddTo) => to === 'everyone' && !d.card.you.can?.publish;

/** Entries read at once from a graph. */
const AT_ONCE = 6;
async function each<T, R>(items: readonly T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const work = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return out;
}

/** What a visitor sees of each entry; the ones a visitor cannot open are left out. */
export async function readPublic(origin: string, ids: readonly string[]): Promise<EntityView[]> {
  const visitor = createClient({ base: origin });
  const seen = await each(ids, (id) =>
    visitor
      .entity(id)
      .then((r) => (isRedirect(r) ? r.entity : r))
      .catch((err: unknown) => {
        if (err instanceof ApiError && [401, 403, 404].includes(err.status)) return null;
        throw err;
      }),
  );
  return seen.filter((v) => v !== null);
}

const edgesOf = (view: EntityView) => [...view.facts.filter((f) => f.object), ...view.incoming];

/** The entries at the other end of an entry's links, each once, with the first link that names it. */
export function neighbours(view: EntityView): { entity: EntityRef; link: Fact }[] {
  const found = new Map<string, { entity: EntityRef; link: Fact }>();
  for (const link of edgesOf(view)) {
    const entity = link.object && link.object.id !== view.id ? link.object : link.subject;
    if (entity.id !== view.id && entity.kind !== 'list' && !found.has(entity.id)) found.set(entity.id, { entity, link });
  }
  return [...found.values()];
}

/** Counted by a bot, and out of date the moment it is copied. */
const COUNTED = new Set(['x_followers', 'points']);

export interface CopyRow {
  view: EntityView;
  /** The entry it is over there, by its website, handle or other identity. */
  same: EntityRef | null;
  /** The only one there with this name, when nothing else says who it is. */
  named: EntityRef | null;
  /** What each of those says already. */
  known: EntityView | null;
  /** Why it cannot be copied. */
  blocked: 'kind' | 'name' | 'identity' | null;
}

export interface Plan {
  rows: CopyRow[];
  fields: ReadonlyMap<string, Predicate>;
  /** Fields the other graph does not have, or that hold something else there. */
  missing(view: EntityView): string[];
}

/** Whether a fact can be said on the other graph as it stands. */
function fits(f: Fact, p: Predicate | undefined, from: Predicate | undefined, kind: string): boolean {
  if (!p || p.object_kind !== null || p.meta.private || !(p.subject_kinds.includes(kind) || p.subject_kinds.includes('*'))) return false;
  if (from && ((from.meta.value_type ?? 'text') !== (p.meta.value_type ?? 'text') || (from.meta.currency ?? null) !== (p.meta.currency ?? null))) return false;
  return !p.meta.options || p.meta.options.includes(f.value as string);
}

const isFact = (f: Fact) => !f.object && f.predicate !== 'name' && !COUNTED.has(f.predicate);

export async function planCopy(d: Destination, to: AddTo, views: readonly EntityView[], from: ReadonlyMap<string, Predicate>): Promise<Plan> {
  const space = to === 'everyone' ? undefined : to;
  const fields = new Map((await d.client.predicates()).map((p) => [p.id, p]));
  const keysOf = (view: EntityView) => {
    const keys: Record<string, string[]> = {};
    for (const f of view.facts) if (!f.object && typeof f.value === 'string' && fields.get(f.predicate)?.meta.identity) (keys[f.predicate] ??= []).push(f.value);
    return keys;
  };
  const { entries } = views.length ? await d.client.match(views.map((v) => ({ kind: v.kind, name: v.name, keys: keysOf(v) })), space) : { entries: [] };
  const rows = await each(
    views.map((view, i) => ({ view, found: entries[i]! })),
    async ({ view, found }): Promise<CopyRow> => {
      const named = found.named.length === 1 ? found.named[0]! : null;
      const there = found.same ?? named;
      const known = there && (await d.client.entity(there.id).then((r) => (isRedirect(r) ? r.entity : r)));
      return { view, same: found.same, named, known, blocked: found.review || found.named.length > 1 ? 'identity' : d.card.kinds.includes(view.kind) ? (view.name ? null : 'name') : 'kind' };
    },
  );
  return {
    rows,
    fields,
    missing: (view) => [...new Set(view.facts.filter((f) => isFact(f) && !fits(f, fields.get(f.predicate), from.get(f.predicate), view.kind)).map((f) => f.predicate))],
  };
}

/** What everyone who will see the copy can see there already. */
const heard = (known: EntityView | null, to: AddTo) => {
  const shared = (f: Fact) => to === 'me' || spaceOfLayer(f.layer) === null || spaceOfLayer(f.layer) === to;
  return { facts: known?.facts.filter(shared) ?? [], incoming: known?.incoming.filter(shared) ?? [] };
};

/** The facts an entry would bring: what is there already stays as it is. */
export function newFacts(plan: Plan, from: ReadonlyMap<string, Predicate>, row: CopyRow, into: string | null, to: AddTo): Fact[] {
  const { facts } = heard(into ? row.known : null, to);
  return row.view.facts.filter((f) => {
    const p = plan.fields.get(f.predicate);
    if (!isFact(f) || !fits(f, p, from.get(f.predicate), row.view.kind)) return false;
    return !facts.some((h) => h.predicate === f.predicate && (p!.cardinality === 'one' || JSON.stringify(h.value) === JSON.stringify(f.value)));
  });
}

type Change = EditBody['changes'][number];
const day = (iso: string | null) => iso?.slice(0, 10) ?? null;
const dates = (f: Fact) => ({ ...(f.valid_from ? { valid_from: day(f.valid_from) } : {}), ...(f.valid_to ? { valid_to: day(f.valid_to) } : {}) });

export interface Copied {
  /** Entries the other graph did not have, and ones it had that learned something. */
  created: number;
  updated: number;
  suggested: boolean;
  problems: { name: string; message: string }[];
  /** Where the first entry is now; null while it is only suggested. */
  first: string | null;
  undo: (() => Promise<void>) | null;
}

export interface CopyJob {
  to: AddTo;
  plan: Plan;
  from: ReadonlyMap<string, Predicate>;
  /** What to copy, and the entry there that it is added to, or null for a new one. */
  items: { row: CopyRow; into: string | null }[];
  /** The graph they come from, and the page of each entry on it. */
  source: { name: string; pageOf: (id: string) => string };
}

/** Server limit on one request (CONTRACTS §19). */
const MAX_CHANGES = 200;

export async function copyEntries(d: Destination, job: CopyJob, onProgress: (done: number) => void = () => {}): Promise<Copied> {
  const { to, plan, from, items, source } = job;
  const space = to === 'everyone' ? undefined : to;
  const asking = suggests(d, to);
  const at = new Map<string, Change['subject']>();
  const made = new Set<string>();
  const sent: { action: string | null; changes: Change[] }[] = [];
  const out: Copied = { created: 0, updated: 0, suggested: asking, problems: [], first: null, undo: null };
  const linked = new Set<string>();

  /** What one entry says, with its links to the ones before it. */
  const changesOf = ({ row, into }: CopyJob['items'][number], key: string): Change[] => {
    const subject = into ? { id: into } : { new: key };
    const changes: Change[] = [
      ...(into ? [] : [{ op: 'set' as const, subject, predicate: 'name', value: row.view.name }]),
      ...newFacts(plan, from, row, into, to).map((f) => ({ op: 'set' as const, subject, predicate: f.predicate, value: f.value, ...dates(f) })),
    ];
    const had = heard(into ? row.known : null, to);
    for (const f of edgesOf(row.view)) {
      const [s, o] = [f.subject.id === row.view.id ? subject : at.get(f.subject.id), f.object!.id === row.view.id ? subject : at.get(f.object!.id)];
      const p = plan.fields.get(f.predicate);
      const seen = `${f.subject.id} ${f.predicate} ${f.object!.id} ${periodOf(f)}`;
      if (!s || !o || linked.has(seen) || !p || p.object_kind === null || p.meta.private || f.subject.id === f.object!.id) continue;
      if (![f.subject.kind, '*'].some((k) => p.subject_kinds.includes(k)) || ![f.object!.kind, '*'].includes(p.object_kind)) continue;
      linked.add(seen);
      if ('id' in s && 'id' in o && [...had.facts, ...had.incoming].some((h) => h.predicate === f.predicate && periodOf(h) === periodOf(f) && h.subject.id === s.id && h.object?.id === o.id)) continue;
      changes.push({ op: 'set', subject: s, predicate: f.predicate, object: o, ...(f.value == null ? {} : { value: f.value }), ...dates(f) });
    }
    return changes;
  };

  /** A value the other graph will not take is left out and named; the rest of the entry goes in. */
  const send = async (body: EditBody, name: string) => {
    try {
      return await d.client.edit(body, space);
    } catch (err) {
      const bad = new Set(err instanceof ApiError ? err.body?.details?.map((x) => x.index) : []);
      const changes = body.changes.filter((c, i) => !bad.has(i) || (c.predicate === 'name' && 'new' in c.subject));
      if (changes.length === 0 || changes.length === body.changes.length) throw err;
      const done = await d.client.edit({ ...body, changes }, space);
      out.problems.push(...(err as ApiError).body!.details!.map((x) => ({ name, message: x.message })));
      return done;
    }
  };
  const note = `Copied from ${source.name}`;

  if (asking) {
    // A suggestion cannot name what is only suggested, so everything goes in one.
    const all = items.map((item, i) => {
      const changes = changesOf(item, `n${i}`);
      at.set(item.row.view.id, item.into ? { id: item.into } : { new: `n${i}` });
      return changes;
    });
    const changes = all.flat();
    if (changes.length > MAX_CHANGES) throw new Error('That is too much for one suggestion. Copy fewer entries at a time.');
    if (changes.length) await send({ new: Object.fromEntries(items.flatMap(({ row, into }, i) => (into ? [] : [[`n${i}`, { kind: row.view.kind }]]))), changes, note, source: source.pageOf(items[0]!.row.view.id) }, items[0]!.row.view.name!);
    out.created = items.filter((i) => !i.into).length;
    out.updated = items.filter((item, i) => item.into && all[i]!.length).length;
    return out;
  }

  for (const [i, item] of items.entries()) {
    const { row, into } = item;
    const name = row.view.name ?? row.view.id;
    try {
      const changes = changesOf(item, 'it');
      let id = into;
      for (let n = 0; n < changes.length; n += MAX_CHANGES) {
        const part = changes.slice(n, n + MAX_CHANGES).map((c) => (id && !into ? named(c, id) : c));
        const done = await send({ ...(id ? {} : { new: { it: { kind: row.view.kind } } }), changes: part, note, source: source.pageOf(row.view.id) }, name);
        if (!done.published) continue;
        if (!id) made.add((id = done.entities.it!));
        sent.push({ action: done.action, changes: part.map((c) => named(c, id!)) });
      }
      if (!id) continue;
      at.set(row.view.id, { id });
      out.first ??= id;
      if (!into) out.created++;
      else if (changes.length) out.updated++;
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      out.problems.push({ name, message: err.message });
    }
    onProgress(i + 1);
  }

  if (sent.length) {
    out.undo = async () => {
      // Last first, so that a link goes before what it points at.
      for (const { action, changes } of [...sent].reverse()) {
        if (!space) {
          if (action) await d.client.undo(action);
          continue;
        }
        const own = changes.filter((c) => !('id' in c.subject && made.has(c.subject.id)));
        if (own.length) await d.client.edit({ changes: own.map(({ valid_from: _, valid_to: __, ...c }) => ({ ...c, op: 'remove' as const })) }, space);
      }
      if (space && made.size) for (let n = 0, ids = [...made]; n < ids.length; n += 500) await d.client.removeFrom(space, ids.slice(n, n + 500));
    };
  }
  return out;
}

/** The change with an id where it said "the new one". */
const named = (c: Change, id: string): Change => ({ ...c, subject: 'new' in c.subject ? { id } : c.subject, ...(c.object ? { object: 'new' in c.object ? { id } : c.object } : {}) });
