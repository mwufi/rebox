/** Changes people make to the public graph, by hand or as a suggestion (CONTRACTS §19). */
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { parseFormat } from './crm/values.js';
import type { Db, Tx } from './db.js';
import { isIsoDate } from './dates.js';
import { PEOPLE_LAYER, type EditMeta } from './edits.js';
import { canonicalIds, entityRefs, type EntityRef } from './entities.js';
import { ApiError, badRequest, validation, type ErrorDetail } from './errors.js';
import { episode, foldFacts } from './fold.js';
import { inspectKeys } from './matching.js';
import { isShared } from './keys.js';
import { isNormalizerName, normalizers } from './normalize.js';
import { namesakes } from './removal.js';
import { isEdge, type Predicate, type Vocab } from './vocab.js';
import type { PeopleActor, Writer } from './writer.js';

const publicId = z.string().regex(/^rbx:[a-z]+:[a-z0-9-]+$/, 'must be the id of something on the public graph');
const newKey = z.string().regex(/^[a-z0-9]{1,20}$/);
/** In a private space a change may name anything its people can see. */
const anyId = z.string().regex(/^(rbx|local):[a-z]+:[a-z0-9-]+$/, 'must be the id of an entry');
const date = z.string().refine(isIsoDate, 'must be a date').nullish();
const changeOf = (id: typeof publicId) => {
  const target = z.union([z.object({ id }).strict(), z.object({ new: newKey }).strict()]);
  return z
    .object({
      op: z.enum(['set', 'remove']),
      subject: target,
      predicate: z.string().min(1).max(100),
      value: z.unknown().optional(),
      object: target.nullish(),
      valid_from: date,
      valid_to: date,
    })
    .strict();
};
const httpUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((u) => URL.canParse(u) && /^https?:$/.test(new URL(u).protocol), 'must be an http(s) address');
export const noteText = z.string().trim().min(1).max(1000);

/** Enough for one entry of another graph with everything said about it. */
const MAX_CHANGES = 200;

const bodyOf = (id: typeof publicId) =>
  z
    .object({
      /** Things that do not exist yet; changes name them as {"new": key}. */
      new: z.record(newKey, z.object({ kind: z.string().regex(/^[a-z]+$/) }).strict()).default({}),
      changes: z.array(changeOf(id)).min(1).max(MAX_CHANGES),
      note: noteText.nullish(),
      source: httpUrl.nullish(),
      /** The person knows that a new thing has the name of one that was taken down. */
      taken_down: z.boolean().optional(),
    })
    .strict();
export const changesBody = bodyOf(publicId);
export const privateChangesBody = bodyOf(anyId);

export type Change = Changes['changes'][number];
export type Target = Change['subject'];
export type Changes = z.infer<typeof changesBody>;

/** Identity keys, strongest first, as the worker mints with them (CONTRACTS §3). */
const MINT_ORDER = ['wikidata', 'open_library', 'isbn', 'cosign_id', 'domain', 'github', 'x_id', 'x_handle', 'linkedin', 'hn_user', 'hn_story', 'url', 'website'];
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';

function base32(bytes: Buffer): string {
  let [out, acc, bits] = ['', 0, 0];
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += B32[(acc >> bits) & 31];
    }
    acc &= (1 << bits) - 1;
  }
  return out;
}

/** The id the worker would mint for the same thing, so a bot that meets it later converges on it. */
export function mintId(kind: string, identity: ReadonlyMap<string, readonly string[]>): string | null {
  for (const key of MINT_ORDER) {
    const value = [...(identity.get(key) ?? [])].sort()[0];
    if (value) return `rbx:${kind}:${base32(createHash('sha256').update(`${kind}|${key}|${value}`).digest()).slice(0, 20)}`;
  }
  return null;
}
const randomId = (kind: string) => `rbx:${kind}:${base32(randomBytes(13)).slice(0, 20)}`;
/** For a thing with no identity: the same seed always gives the same id. */
export const seededId = (kind: string, seed: string) => `rbx:${kind}:${base32(createHash('sha256').update(seed).digest()).slice(0, 20)}`;

/** Puts identity values in their stored form and checks what the writer cannot: the new things. */
export function prepare(body: Changes, vocab: Vocab): Changes {
  const details: ErrorDetail[] = [];
  const changes = body.changes.map((c, index) => {
    for (const t of [c.subject, c.object]) {
      if (t && 'new' in t && !Object.hasOwn(body.new, t.new)) details.push({ index, message: `"${t.new}" is not listed under new` });
    }
    const p = vocab.predicates.get(c.predicate);
    if (p?.meta.options && c.op === 'set' && !p.meta.options.includes(c.value as string)) details.push({ index, message: `${p.meta.label ?? p.id} is one of: ${p.meta.options.join(', ')}` });
    if (p?.meta.format && c.op === 'set') {
      const r = parseFormat(p.meta, p.meta.label ?? p.id, c.value);
      if (r.ok && r.value !== null) return { ...c, value: r.value };
      details.push({ index, message: r.ok ? `${p.meta.label ?? p.id} needs a value` : r.error });
      return c;
    }
    const normalize = p?.meta.identity && isNormalizerName(p.meta.normalize) ? normalizers[p.meta.normalize] : null;
    if (!normalize || typeof c.value !== 'string') return c;
    const value = normalize(c.value);
    if (value === null) details.push({ index, message: `${JSON.stringify(c.value)} is not a valid ${p!.meta.label ?? p!.id}` });
    return { ...c, value };
  });
  for (const key of Object.keys(body.new)) {
    const named = changes.some((c) => c.op === 'set' && c.predicate === 'name' && 'new' in c.subject && c.subject.new === key && typeof c.value === 'string' && c.value.trim());
    if (!named) details.push({ index: -1, message: `"${key}" needs a name` });
  }
  if (details.length) throw validation(details);
  return { ...body, changes };
}

export function identityOf(body: Changes, key: string, vocab: Vocab): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const { kind } = body.new[key]!;
  const own = body.changes.flatMap((c) => (c.op === 'set' && 'new' in c.subject && c.subject.new === key && typeof c.value === 'string' ? [{ predicate: c.predicate, value: c.value }] : []));
  const name = own.find((c) => c.predicate === 'name')?.value ?? null;
  for (const c of own) {
    if (vocab.predicates.get(c.predicate)?.meta.identity && !isShared(kind, c.predicate, c.value, name)) out.set(c.predicate, [...(out.get(c.predicate) ?? []), c.value]);
  }
  return out;
}

/** What is already on the public graph under the identity (website, handle…) a new thing was given. */
export async function findExisting(tx: Tx, body: Changes, vocab: Vocab): Promise<Map<string, EntityRef>> {
  const found = new Map<string, EntityRef>();
  for (const [key, { kind }] of Object.entries(body.new)) {
    const pairs = [...identityOf(body, key, vocab)].flatMap(([predicate, values]) => values.map((value) => ({ predicate, value })));
    if (pairs.length === 0) continue;
    const [match] = await inspectKeys(tx, [{ kind, keys: pairs, name: null }]);
    if (match!.review) throw badRequest('These identifiers disagree. Check the existing entries before adding another.');
    if (!match!.id) continue;
    const id = match!.id;
    const ref = (await entityRefs(tx, [id])).get(id);
    if (ref) found.set(key, ref);
  }
  return found;
}

/** One stable key per fact, so the next person's change replaces this one instead of standing beside it. */
export function sourceRef(p: Predicate | undefined, value: unknown): string {
  if (!p || isEdge(p) || p.cardinality === 'one') return 'people';
  return `people:${createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex').slice(0, 16)}`;
}

export interface Published {
  /** The id each new thing got. */
  entities: Record<string, string>;
  action: string | null;
}

/** Writes the changes to the public graph as `userId`. `use` maps new things to ones that exist. */
export async function publish(
  deps: { db: Db; writer: Writer },
  vocab: Vocab,
  body: Changes,
  who: { userId: string; meta?: EditMeta; use?: ReadonlyMap<string, EntityRef>; then?: (tx: Tx, action: string | null, entities: Record<string, string>) => Promise<void>; rehearsal?: boolean },
): Promise<Published> {
  const ids = new Map<string, string>([...(who.use ?? [])].map(([key, ref]) => [key, ref.id]));
  const fresh = Object.entries(body.new).filter(([key]) => !ids.has(key));
  const minted = fresh.map(([key, { kind }]) => mintId(kind, identityOf(body, key, vocab)));
  // An id already taken belongs to something that no longer has this identity.
  const taken = new Set(
    (await deps.db.withView({ visible: [], writable: [], allPublic: true }, (tx) => tx<{ id: string }[]>`select id from entity where id = any(${minted.filter((m) => m !== null)}::text[])`)).map((r) => r.id),
  );
  fresh.forEach(([key, { kind }], i) => ids.set(key, minted[i] && !taken.has(minted[i]) ? minted[i] : randomId(kind)));

  const ref = (t: Target) => {
    if ('id' in t) return { id: t.id };
    const id = ids.get(t.new)!;
    return who.use?.has(t.new) ? { id } : { mint: { id, kind: body.new[t.new]!.kind } };
  };
  const claims = body.changes
    // A new thing that turned out to exist keeps the name it has.
    .filter((c) => !(c.predicate === 'name' && 'new' in c.subject && who.use?.has(c.subject.new)))
    .map((c) => ({
      subject: ref(c.subject),
      predicate: c.predicate,
      ...(c.object ? { object: ref(c.object) } : {}),
      ...(c.value === undefined ? {} : { value: c.value }),
      valid_from: c.valid_from ?? null,
      valid_to: c.valid_to ?? null,
      retract: c.op === 'remove',
      source_ref: sourceRef(vocab.predicates.get(c.predicate), c.value),
      evidence: body.source ? [{ url: body.source }] : null,
    }));
  let action: string | null = null;
  const actor: PeopleActor = {
    kind: 'people',
    userId: who.userId,
    ...(who.rehearsal ? { rehearsal: true } : {}),
    meta: { note: body.note ?? null, ...who.meta },
    then: async (tx, made) => {
      action = made;
      await who.then?.(tx, made, Object.fromEntries(ids));
    },
  };
  if (claims.length) await deps.writer.write({ layer: PEOPLE_LAYER, claims }, actor);
  else await deps.db.withView({ visible: [], writable: [] }, (tx) => who.then?.(tx, null, Object.fromEntries(ids)) ?? Promise.resolve());
  return { entities: Object.fromEntries(ids), action };
}

class Rehearsed extends Error {}

/** Runs a write that ends by calling `undo` inside its transaction, so that nothing of it stays. */
export async function rolledBack(write: (undo: () => Promise<never>) => Promise<unknown>): Promise<void> {
  try {
    await write(async () => {
      throw new Rehearsed();
    });
  } catch (err) {
    if (!(err instanceof Rehearsed)) throw err;
  }
}

/** Runs the whole write and rolls it back, so a suggestion that could never be accepted is refused now. */
export async function rehearse(deps: { db: Db; writer: Writer }, vocab: Vocab, body: Changes, userId: string): Promise<void> {
  await rolledBack((undo) => publish(deps, vocab, body, { userId, rehearsal: true, then: undo }));
}

export const alreadyHere = (found: ReadonlyMap<string, EntityRef>) => {
  const names = [...found.values()].map((r) => r.name ?? r.id).join(', ');
  return new ApiError(409, 'exists', `already on this graph: ${names}`, undefined, { entities: Object.fromEntries(found) });
};

/** The names of new things that something taken down had too. */
export async function takenDownNames(tx: Tx, body: Changes, vocab: Vocab): Promise<string[]> {
  const added = Object.entries(body.new).map(([key, { kind }]) => ({
    kind,
    name: String(body.changes.find((c) => c.op === 'set' && c.predicate === 'name' && 'new' in c.subject && c.subject.new === key)!.value),
    keys: [...identityOf(body, key, vocab)].flatMap(([predicate, values]) => values.map((value) => ({ predicate, value }))),
  }));
  const same = await namesakes(tx, added);
  return added.flatMap((a, i) => (same[i] ? [a.name] : []));
}

interface Current {
  value: unknown;
  valid_from: string | null;
  valid_to: string | null;
}
type Shown = EntityRef | { new: string; kind: string; name: string | null };
export interface ShownChange {
  op: Change['op'];
  subject: Shown;
  predicate: string;
  value: unknown;
  object: Shown | null;
  valid_from: string | null;
  valid_to: string | null;
  /** What the public graph says today: the value being replaced or removed, or null. */
  current: Current | null;
}

/** Changes with names in place of ids, next to what the graph says now. */
export async function showChanges(tx: Tx, bodies: readonly Changes[], vocab: Vocab): Promise<ShownChange[][]> {
  const all = bodies.flatMap((b) => b.changes);
  const ids = [...new Set(all.flatMap((c) => [c.subject, c.object]).flatMap((t) => (t && 'id' in t ? [t.id] : [])))];
  const canon = await canonicalIds(tx, ids);
  const subjects = [...new Set(all.flatMap((c) => ('id' in c.subject ? [canon.get(c.subject.id) ?? c.subject.id] : [])))];
  const [refs, facts] = await Promise.all([
    entityRefs(tx, [...ids, ...canon.values()]),
    subjects.length ? foldFacts(tx, { roots: subjects, dir: 'out', predicates: [...new Set(all.map((c) => c.predicate))] }) : [],
  ]);
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  return bodies.map((b) => {
    const nameOf = (key: string) => b.changes.find((c) => c.op === 'set' && c.predicate === 'name' && 'new' in c.subject && c.subject.new === key)?.value;
    const show = (t: Target): Shown => {
      if ('new' in t) return { new: t.new, kind: b.new[t.new]?.kind ?? 'unknown', name: (nameOf(t.new) as string | undefined) ?? null };
      const id = canon.get(t.id) ?? t.id;
      return refs.get(id) ?? { id, kind: id.split(':')[1]!, name: null };
    };
    return b.changes.map((c) => {
      const p = vocab.predicates.get(c.predicate);
      const subject = show(c.subject);
      const object = c.object ? show(c.object) : null;
      const now =
        'id' in subject
          ? facts.find(
              (f) =>
                f.root === subject.id &&
                f.predicate === c.predicate &&
                (object ? 'id' in object && f.other === object.id && episode(f.value) === episode(c.value) : p?.cardinality === 'one' || JSON.stringify(f.value) === JSON.stringify(c.value)),
            )
          : undefined;
      return {
        op: c.op,
        subject,
        predicate: c.predicate,
        value: c.value ?? null,
        object,
        valid_from: c.valid_from ?? null,
        valid_to: c.valid_to ?? null,
        current: now ? { value: now.value, valid_from: iso(now.valid_from), valid_to: iso(now.valid_to) } : null,
      };
    });
  });
}
