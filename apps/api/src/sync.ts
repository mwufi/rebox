/**
 * What a program says its entries look like now (docs/PROTOCOL.md, "Sync"). The entries become claims
 * in one layer, user/<account>/<source> or firm/<source>, under a source_ref that says whose they are,
 * so each account replaces only what it wrote itself.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { localIdPrefix, TEAM_ID_PREFIX } from './auth.js';
import { isIsoDate } from './dates.js';
import type { Db, Tx } from './db.js';
import { syncRef } from './edits.js';
import { validation, type ErrorDetail } from './errors.js';
import { episode } from './fold.js';
import { forgetClaims, type Forget } from './forget.js';
import { isNormalizerName, normalizers } from './normalize.js';
import { isEdge, type Vocab } from './vocab.js';
import { checkRoom, ensureLayer, parseLayer, writeSynced, type AccountActor, type ClaimIn, type ParsedLayer } from './writer.js';

export const MAX_ENTRIES = 500;
export const MAX_FACTS = 2000;
/** An index on values takes no longer ones. */
const MAX_VALUE_BYTES = 2500;
/** What people keep for themselves in the explorer. */
const OWN_KINDS = ['list', 'graph', 'view'];
/** Layers with rules of their own. */
export const RESERVED_SOURCES = ['crm', 'lists', 'graphs', 'people'];
export const sourceId = z
  .string()
  .regex(/^[a-z0-9_-]{1,40}$/, 'must match [a-z0-9_-], at most 40')
  .refine((s) => !RESERVED_SOURCES.includes(s), 'is taken');

const kind = z.string().regex(/^[a-z]+$/, 'must match [a-z]+');
const key = z.string().min(1).max(500);
const date = z.string().refine(isIsoDate, 'must be a valid ISO date or timestamp').nullish();
const props = z.record(z.string(), z.unknown()).nullish();
const link = z.union([
  z.object({ kind, key, props, from: date, to: date }).strict(),
  z.object({ id: z.string().regex(/^(rbx|local):[a-z]+:[a-z0-9-]+$/, 'must be the id of an entry'), props, from: date, to: date }).strict(),
]);
type Link = z.infer<typeof link>;
const name = z.string().min(1).max(100);
const entry = z.object({ kind, key, fields: z.record(name, z.unknown()).default({}), links: z.record(name, z.array(link)).default({}) }).strict();
type Entry = z.infer<typeof entry>;
const target = z.object({ kind, key }).strict();
const bodySchema = z
  .object({
    source: sourceId,
    visibility: z.enum(['me', 'team']),
    entries: z.array(z.unknown()).default([]),
    remove: z.array(target).default([]),
  })
  .strict()
  .refine((b) => b.entries.length + b.remove.length > 0, 'nothing to sync')
  .refine((b) => b.entries.length + b.remove.length <= MAX_ENTRIES, `at most ${MAX_ENTRIES} entries and removals a request`);

export interface SyncBody {
  source: string;
  visibility: 'me' | 'team';
  entries: Entry[];
  remove: { kind: string; key: string }[];
}
export interface SyncResult {
  entries: { kind: string; key: string; id: string }[];
  written: number;
  deleted: number;
}

const issues = (err: z.ZodError) => err.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; ');

export function parseSync(raw: unknown): SyncBody {
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) throw validation([{ index: -1, message: issues(parsed.error) }]);
  const details: ErrorDetail[] = [];
  const entries = parsed.data.entries.flatMap((e, index) => {
    const r = entry.safeParse(e);
    if (r.success) return [r.data];
    details.push({ index, message: issues(r.error) });
    return [];
  });
  if (details.length) throw validation(details);
  return { ...parsed.data, entries };
}

const nameOf = (e: { kind: string; key: string }) => JSON.stringify([e.kind, e.key]);
const hash = (text: string, length: number) => createHash('sha256').update(text).digest('hex').slice(0, length);
/** Who syncs, and what they may do however narrow the key they use. */
export interface Syncer {
  actor: AccountActor;
  /** The account is in the team, so what it wrote there can be taken back even with a key that no longer writes there. */
  canTeam: boolean;
  /** Only this server can work it out, so an id does not give away the key it was made from. */
  digest: (text: string) => string;
}

/** One of the values this account wrote, as far as telling it from the others goes. */
interface Written {
  subject: string;
  predicate: string;
  object: string | null;
  source_ref: string;
  episode: string;
}
interface Existing extends Written {
  value: unknown;
  valid_from: Date | null;
  valid_to: Date | null;
}
const same = (w: Written) => JSON.stringify([w.subject, w.predicate, w.object, w.source_ref, w.episode]);

/** Everything `ref` wrote in a layer that is about, or with `pointing` points at, these entries. */
async function writtenBy(tx: Tx, layer: string, ref: string, ids: string[], pointing = false): Promise<Existing[]> {
  const mine = tx`c.layer_id = ${layer} and (c.source_ref = ${ref} or starts_with(c.source_ref, ${`${ref}:`}))`;
  const cols = tx`c.id, c.subject, c.predicate, c.object_id as object, c.source_ref, rebox_episode(c.object_id, c.value) as episode, c.value, c.valid_from, c.valid_to`;
  return tx<Existing[]>`
    select ${cols} from claim c where c.subject = any(${ids}::text[]) and ${mine}
    ${pointing ? tx`union select ${cols} from claim c where c.object_id = any(${ids}::text[]) and ${mine}` : tx``}`;
}

const asForget = (w: Written): Forget => ({ subject: w.subject, predicate: w.predicate, object: w.object, source_ref: w.source_ref, episode: w.episode });

/** The claims of one entry. `find` answers with the id of a link's other end, or says why there is none. */
function claimsOf(e: Entry, id: string, ref: string, vocab: Vocab, find: (l: Link) => { id: string } | { problem: string }): { claims: ClaimIn[]; problems: string[] } {
  const claims: ClaimIn[] = [];
  const problems: string[] = [];
  const subject = { mint: { id, kind: e.kind } };
  for (const [predicate, given] of Object.entries(e.fields)) {
    const p = vocab.predicates.get(predicate);
    if (!p || isEdge(p)) {
      problems.push(p ? `${predicate} is a link: put it under links` : `unknown field ${JSON.stringify(predicate)}`);
      continue;
    }
    if (given === null) continue;
    const many = p.cardinality === 'many';
    const normalize = p.meta.identity && isNormalizerName(p.meta.normalize) ? normalizers[p.meta.normalize] : null;
    for (const v of many && Array.isArray(given) ? given : [given]) {
      const value = normalize && typeof v === 'string' ? normalize(v) : v;
      if (value === null) {
        problems.push(`${predicate}: ${JSON.stringify(v)} is not valid`);
        continue;
      }
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      if (Buffer.byteLength(text) > MAX_VALUE_BYTES) problems.push(`${predicate}: at most ${MAX_VALUE_BYTES} bytes`);
      else if (JSON.stringify(value).includes('\\u0000')) problems.push(`${predicate}: has a character that cannot be stored`);
      else claims.push({ subject, predicate, value, source_ref: many ? `${ref}:${hash(JSON.stringify(value), 16)}` : ref });
    }
  }
  for (const [predicate, links] of Object.entries(e.links)) {
    const p = vocab.predicates.get(predicate);
    if (!p || !isEdge(p)) {
      problems.push(p ? `${predicate} is a field: put it under fields` : `unknown link ${JSON.stringify(predicate)}`);
      continue;
    }
    for (const l of links) {
      const to = find(l);
      if ('problem' in to) problems.push(`${predicate}: ${to.problem}`);
      else if (JSON.stringify(l.props ?? null).includes('\\u0000')) problems.push(`${predicate}: has a character that cannot be stored`);
      else claims.push({ subject, predicate, object: { id: to.id }, value: l.props ?? null, valid_from: l.from ?? null, valid_to: l.to ?? null, source_ref: ref });
    }
  }
  return { claims, problems };
}

export async function sync(db: Db, vocab: Vocab, { actor, canTeam, digest }: Syncer, body: SyncBody): Promise<SyncResult> {
  const { source, entries } = body;
  const ref = syncRef(actor.userId);
  const own = parseLayer(`user/${actor.userId}/${source}`)!;
  const team = parseLayer(`firm/${source}`)!;
  const [here, there]: [ParsedLayer, ParsedLayer] = body.visibility === 'me' ? [own, team] : [team, own];
  const prefix = { [own.id]: localIdPrefix(actor.userId), [team.id]: TEAM_ID_PREFIX };
  // Source, kind and key make the id; the prefix keeps each account's ids and the team's apart.
  const idFor = (layer: ParsedLayer, e: { kind: string; key: string }) => `local:${e.kind}:${prefix[layer.id]}${digest(`sync\n${JSON.stringify([source, e.kind, e.key])}`).slice(0, 24)}`;

  const details: ErrorDetail[] = [];
  const at = new Map<string, number>();
  entries.forEach((e, index) => {
    if (at.has(nameOf(e))) details.push({ index, message: 'this entry is in the request twice' });
    at.set(nameOf(e), index);
    if (!vocab.kinds.has(e.kind) || OWN_KINDS.includes(e.kind)) details.push({ index, message: `unknown kind ${JSON.stringify(e.kind)}` });
  });
  for (const e of body.remove) if (at.has(nameOf(e))) details.push({ index: at.get(nameOf(e))!, message: 'this entry is under entries and under remove' });
  const facts = entries.reduce(
    (n, e) => n + Object.values(e.fields).reduce<number>((m, v) => m + (Array.isArray(v) ? Math.max(1, v.length) : 1), 0) + Object.values(e.links).reduce((m, l) => m + Math.max(1, l.length), 0),
    0,
  );
  if (facts > MAX_FACTS) details.push({ index: -1, message: `at most ${MAX_FACTS} facts a request, this has ${facts}` });
  if (details.length) throw validation(details);

  // Everything the account sees here, and both places it may write. A fact for the team is written with
  // personal layers out of sight, so it can never point into one.
  const both = [own.id, ...(canTeam ? [team.id] : [])];
  const wide = [...new Set([...actor.visible, ...both])];
  const narrow = here.scope === 'user' ? wide : [...new Set([here.id, ...actor.visible.filter((l) => !l.startsWith('user/'))])];
  const look = (tx: Tx, visible: string[], writable: string[]) =>
    tx`select rebox_set_view(array(select id from layer where scope = 'public') || ${visible}::text[], ${writable}::text[])`;

  return db.withView({ visible: wide, writable: both, allPublic: true }, async (tx) => {
    // The team's lock too: an entry is deleted with its last fact, which must not cross with a teammate adding one.
    for (const layer of both) await tx`select pg_advisory_xact_lock(hashtextextended(${`rebox.sync ${layer}`}, 0))`;
    await ensureLayer(tx, here, actor);

    const ids = entries.map((e) => idFor(here, e));
    const before = entries.map((e) => idFor(there, e));
    const targets = entries.flatMap((e) => Object.values(e.links).flat());
    const asked = [...ids, ...targets.flatMap((l) => ('id' in l ? [l.id] : [idFor(own, l), idFor(team, l)]))];
    const exists = new Set((await tx<{ id: string }[]>`select id from entity where id = any(${asked}::text[])`).map((r) => r.id));
    const moving = both.includes(there.id) ? await writtenBy(tx, there.id, ref, before) : [];

    const find = (l: Link): { id: string } | { problem: string } => {
      if ('id' in l) {
        if (!exists.has(l.id)) return { problem: `there is no entry ${l.id}` };
        return here.scope === 'firm' && l.id.startsWith(`local:${l.id.split(':')[1]}:u`) ? { problem: `the team cannot see ${l.id}` } : { id: l.id };
      }
      if (at.has(nameOf(l))) return { id: idFor(here, l) };
      const known = (here.scope === 'user' ? [own, team] : [team]).map((layer) => idFor(layer, l)).find((id) => exists.has(id));
      if (known) return { id: known };
      const what = `${l.kind} ${JSON.stringify(l.key)}`;
      return { problem: exists.has(idFor(own, l)) ? `only you can see ${what}; sync it for the team first` : `${what} is not known; send it first or in the same request` };
    };

    const claims: ClaimIn[] = [];
    /** Which entry each claim came from. */
    const from: number[] = [];
    const named = new Set<string>();
    const add = (index: number, c: ClaimIn) => {
      claims.push(c);
      from.push(index);
    };
    // Where an entry that moves pointed at something of its own source, the team may have its own of it.
    const across = await teamTwins(tx, moving, prefix[own.id]!);
    entries.forEach((e, index) => {
      const made = claimsOf(e, ids[index]!, ref, vocab, find);
      for (const message of made.problems) details.push({ index, message });
      for (const c of made.claims) add(index, c);
      const said = new Set([...Object.keys(e.fields), ...Object.keys(e.links)]);
      for (const p of said) named.add(JSON.stringify([ids[index], p]));
      // What it does not mention stays as it was, wherever it was.
      const carried = moving.filter((w) => w.subject === before[index] && !said.has(w.predicate));
      for (const w of carried) {
        let object = w.object;
        if (object && here.scope === 'firm' && object.split(':')[2]!.startsWith('u')) {
          const twin = before.includes(object) ? ids[before.indexOf(object)]! : across.get(object);
          if (!twin) continue;
          object = twin;
        } else if (object && before.includes(object)) object = ids[before.indexOf(object)]!;
        add(index, {
          subject: { mint: { id: ids[index]!, kind: e.kind } },
          predicate: w.predicate,
          ...(object ? { object: { id: object } } : {}),
          value: w.value,
          valid_from: w.valid_from?.toISOString() ?? null,
          valid_to: w.valid_to?.toISOString() ?? null,
          source_ref: w.source_ref,
        });
      }
      const hasName = e.fields.name !== undefined ? typeof e.fields.name === 'string' && e.fields.name.trim() !== '' : exists.has(ids[index]!) || carried.some((w) => w.predicate === 'name');
      if (!hasName) details.push({ index, message: 'needs a name' });
    });
    if (details.length) throw validation(details.sort((a, b) => a.index - b.index));

    let written = 0;
    if (claims.length) {
      // Entries first, so that links in the same request find both ends.
      const order = claims.map((_, i) => i).sort((a, b) => Number(Boolean(claims[a]!.object)) - Number(Boolean(claims[b]!.object)) || a - b);
      const minted = new Set(ids);
      const sent = order.map((i) => {
        const c = claims[i]!;
        const to = c.object && 'id' in c.object ? c.object.id : null;
        return to && minted.has(to) ? { ...c, object: { mint: { id: to, kind: to.split(':')[1]! } } } : c;
      });
      await look(tx, narrow, [here.id]);
      try {
        written = await writeSynced(tx, here, sent, vocab);
      } catch (err) {
        const found = (err as { details?: ErrorDetail[] }).details;
        if (!found) throw err;
        throw validation(found.map((d) => ({ index: d.index < 0 ? -1 : from[order[d.index]!]!, message: d.message })).sort((a, b) => a.index - b.index));
      }
      await look(tx, wide, both);
    }

    // What this request says is no longer so.
    const says = new Set(claims.map((c) => same({ subject: 'mint' in c.subject ? c.subject.mint.id : c.subject.id, predicate: c.predicate, object: c.object && 'id' in c.object ? c.object.id : null, source_ref: c.source_ref, episode: c.object ? episode(c.value) : '' })));
    const old = (await writtenBy(tx, here.id, ref, ids)).filter((w) => named.has(JSON.stringify([w.subject, w.predicate])) && !says.has(same(w)));
    const drop = body.remove.map((e) => idFor(here, e));
    const gone = [...old, ...(drop.length ? await writtenBy(tx, here.id, ref, drop, true) : [])];
    // The entry itself may already be without facts of its own.
    let deleted = gone.length || drop.length ? (await forgetClaims(tx, here, actor.userId, [...gone.map(asForget), ...drop.map((subject) => ({ subject, source_ref: ref }))], null)).deleted : 0;

    if (drop.length && here.scope === 'firm') {
      // Private links to what the team no longer has would point at nothing.
      const nameless = await tx<{ id: string }[]>`
        select id from unnest(${drop}::text[]) as x(id) where not exists (select 1 from claim c where c.subject = x.id and not c.layer_id = ${own.id})`;
      const links = await writtenBy(tx, own.id, ref, nameless.map((r) => r.id), true);
      deleted += (await forgetClaims(tx, own, actor.userId, links.map(asForget), null)).deleted;
      await forgetClaims(tx, here, actor.userId, drop.map((subject) => ({ subject, source_ref: ref })), null);
    }
    const left = new Map(entries.flatMap((_, i) => (moving.some((w) => w.subject === before[i]) ? [[before[i]!, ids[i]!] as const] : [])));
    if (left.size) {
      // The account's private links go along; nobody else sees them.
      await repoint(tx, own.id, left);
      const rest = await writtenBy(tx, there.id, ref, [...left.keys()], true);
      deleted += (await forgetClaims(tx, there, actor.userId, rest.map(asForget), null)).deleted;
      // An entry that only had links pointing at it is a subject of none of those.
      await forgetClaims(tx, there, actor.userId, [...left.keys()].map((subject) => ({ subject, source_ref: ref })), null);
    }
    if (written && here.scope === 'user' && actor.limited) await checkRoom(tx, actor.userId);
    await tx`update account set last_seen_at = now() where id = ${actor.userId}`;
    return { entries: entries.map((e, i) => ({ kind: e.kind, key: e.key, id: ids[i]! })), written, deleted };
  });
}

/** The team's own entry for each private one these facts point at, where it has one. */
async function teamTwins(tx: Tx, moving: Existing[], ownPrefix: string): Promise<Map<string, string>> {
  const twins = new Map<string, string>();
  for (const { object } of moving) {
    const [, kind, tail] = object?.split(':') ?? [];
    if (tail?.startsWith(ownPrefix)) twins.set(object!, `local:${kind}:${TEAM_ID_PREFIX}${tail.slice(ownPrefix.length)}`);
  }
  if (twins.size === 0) return twins;
  const there = new Set((await tx<{ id: string }[]>`select id from entity where id = any(${[...twins.values()]}::text[])`).map((r) => r.id));
  return new Map([...twins].filter(([, id]) => there.has(id)));
}

/** Turns links to the old ids into links to the new ones, where there is no such link yet. */
async function repoint(tx: Tx, layer: string, moved: ReadonlyMap<string, string>): Promise<void> {
  await tx`
    update claim c set object_id = m.new, updated_at = now()
    from unnest(${[...moved.keys()]}::text[], ${[...moved.values()]}::text[]) as m(old, new)
    where c.layer_id = ${layer} and c.object_id = m.old
      and not exists (select 1 from claim d where d.layer_id = c.layer_id and d.source_ref = c.source_ref and d.subject = c.subject and d.predicate = c.predicate
                        and d.object_id = m.new and rebox_episode(d.object_id, d.value) = rebox_episode(c.object_id, c.value))`;
}
