/** Taking an entity down for good, and keeping it down (CONTRACTS §20). */
import { sha256Hex } from './auth.js';
import { findByKeys, findByName, forgetEverywhere, type Key } from './crm/entries.js';
import type { Db, Tx } from './db.js';
import { getEntity, mergedFrom } from './entities.js';
import { notFound } from './errors.js';
import type { Vocab } from './vocab.js';

/** Writers hold it shared and a takedown alone, so no batch can slip in with what is being removed. */
const LOCK = 'rebox.removal';

/** People often list their employer's website, so it does not tell who someone is. */
const NOT_PERSONAL = new Set(['website']);

export const identityHash = (kind: string, predicate: string, value: string) => `sha256:${sha256Hex(`${kind}|${predicate}|${value}`)}`;
const identityKeys = (vocab: Vocab) => [...vocab.predicates.values()].filter((p) => p.meta.identity && !NOT_PERSONAL.has(p.id)).map((p) => p.id);

/** The same name written another way: case, accents, spaces and punctuation do not tell two names apart. */
const sameName = (name: string) => name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const nameHash = (kind: string, name: string) => identityHash(kind, 'name', sameName(name));

export interface IncomingClaim {
  subject: string;
  object: string | null;
  predicate: string;
  value: unknown;
  url?: string | null;
}

/**
 * Which claims of a batch are about something that was removed. A new entity that arrives with a
 * removed identity is removed as well, whatever id it was given. One a bot adds with only the name of
 * something removed may be somebody else: it is left out too, and held for an owner to decide.
 */
export async function removedClaims(tx: Tx, claims: readonly IncomingClaim[], newIds: readonly string[], vocab: Vocab, bot: string | null): Promise<boolean[]> {
  await tx`select pg_advisory_xact_lock_shared(hashtext(${LOCK}))`;
  const [any] = await tx`select 1 from removed_key limit 1`;
  if (!any) return claims.map(() => false);
  const identity = new Set(identityKeys(vocab));
  const kindOf = (id: string) => id.split(':')[1]!;
  const hashes = claims.map((c) =>
    identity.has(c.predicate) ? (Array.isArray(c.value) ? c.value : [c.value]).filter((v) => v != null).map((v) => identityHash(kindOf(c.subject), c.predicate, String(v))) : [],
  );
  const minted = new Set(newIds);
  const names = claims.map((c) => (bot && c.predicate === 'name' && minted.has(c.subject) && typeof c.value === 'string' ? nameHash(kindOf(c.subject), c.value) : null));
  const keys = [...new Set([...hashes.flat(), ...names.filter((h) => h !== null), ...claims.flatMap((c) => (c.object ? [c.subject, c.object] : [c.subject]))])];
  const found = await tx<{ key: string; removal_id: string }[]>`select key, removal_id::text as removal_id from removed_key where key = any(${keys}::text[])`;
  if (found.length === 0) return claims.map(() => false);
  const removed = new Map(found.map((r) => [r.key, r.removal_id]));

  const back = new Map<string, string>();
  const named = new Map<string, string>();
  claims.forEach((c, i) => {
    const hit = hashes[i]!.find((h) => removed.has(h));
    if (hit && minted.has(c.subject) && !removed.has(c.subject)) back.set(c.subject, removed.get(hit)!);
    const name = names[i];
    if (name && removed.has(name) && !removed.has(c.subject)) named.set(c.subject, removed.get(name)!);
  });
  if (back.size || named.size) {
    const existing = new Set((await tx<{ id: string }[]>`select id from entity where id = any(${[...back.keys(), ...named.keys()]}::text[])`).map((r) => r.id));
    for (const id of existing) back.delete(id);
    const cleared = await tx<{ entity_id: string }[]>`select entity_id from removal where status = 'lifted' and entity_id = any(${[...named.keys()]}::text[])`;
    for (const id of [...existing, ...back.keys(), ...cleared.map((r) => r.entity_id)]) named.delete(id);
    const rows = [...back].map(([key, removal_id]) => ({ key, removal_id }));
    if (rows.length) await tx`insert into removed_key ${tx(rows)} on conflict do nothing`;
    for (const [id, removal] of back) removed.set(id, removal);
    for (const [id, namesake] of named) {
      const url = claims.find((c) => c.subject === id && c.url)?.url ?? null;
      removed.set(id, await hold(tx, id, namesake, bot!, url));
    }
  }
  return claims.map((c, i) => removed.has(c.subject) || (c.object !== null && removed.has(c.object)) || hashes[i]!.some((h) => removed.has(h)));
}

async function hold(tx: Tx, id: string, namesake: string, bot: string, url: string | null): Promise<string> {
  await tx`select pg_advisory_xact_lock(hashtext(${`${LOCK}|${id}`}))`;
  const [known] = await tx<{ removal_id: string }[]>`select removal_id::text as removal_id from removed_key where key = ${id}`;
  if (known) return known.removal_id;
  const [held] = await tx<{ id: string }[]>`
    insert into removal (entity_id, kind, status, namesake_of, worker_id, source_url)
    values (${id}, ${id.split(':')[1]!}, 'held', ${namesake}, ${bot}, ${url}) returning id::text as id`;
  await tx`insert into removed_key ${tx([{ key: id, removal_id: held!.id }])}`;
  return held!.id;
}

/** For each entry a person is about to add, whether one of its keys belonged to something removed. */
export async function removedIdentities(tx: Tx, vocab: Vocab, entries: readonly { kind: string; keys: readonly { predicate: string; value: string }[] }[]): Promise<boolean[]> {
  const identity = new Set(identityKeys(vocab));
  const hashes = entries.map((e) => e.keys.filter((k) => identity.has(k.predicate)).map((k) => identityHash(e.kind, k.predicate, k.value)));
  const found = new Set((await tx<{ key: string }[]>`select key from removed_key where key = any(${[...new Set(hashes.flat())]}::text[])`).map((r) => r.key));
  return hashes.map((of) => of.some((h) => found.has(h)));
}

/**
 * For each entry a person is about to add, whether it has only its name in common with something taken
 * down: it may be somebody else, so the person decides. Never told to a member (CONTRACTS §20).
 */
export async function namesakes(tx: Tx, entries: readonly { kind: string; name: string | null; keys: Key[] }[]): Promise<boolean[]> {
  const hashes = entries.map((e) => (e.name && sameName(e.name) ? nameHash(e.kind, e.name) : null));
  const known = new Set((await tx<{ key: string }[]>`select key from removed_key where key = any(${[...new Set(hashes.filter((h) => h !== null))]}::text[])`).map((r) => r.key));
  const suspects = entries.flatMap((e, i) => (hashes[i] && known.has(hashes[i]) ? [{ i, kind: e.kind, name: e.name!, keys: e.keys }] : []));
  // One that is on the graph now was let back in, or was somebody else all along.
  const [byKey, byName] = [await findByKeys(tx, suspects), await findByName(tx, suspects)];
  const back = new Set(suspects.flatMap(({ i }, n) => (byKey[n]!.length || byName[n]!.length ? [] : [i])));
  return entries.map((_, i) => back.has(i));
}

export interface Takedown {
  removal_id: number;
  entities: number;
  claims: number;
}

/** Deletes an entity, everything merged into it and every claim about it, in every layer, and blocks its return. */
export async function takeDown(db: Db, vocab: Vocab, id: string, by: string, reason: string, record: (tx: Tx, removalId: string) => Promise<void>): Promise<Takedown> {
  const layers = await db.withView({ visible: [], writable: [] }, async (tx) => (await tx<{ id: string }[]>`select id from layer`).map((l) => l.id));
  return db.withView({ visible: layers, writable: layers }, async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${LOCK}))`;
    const entity = await getEntity(tx, id);
    if (!entity) throw notFound(`entity ${id} not found`);
    const group = [id, ...(await mergedFrom(tx, id))];

    const identities = await tx<{ predicate: string; value: string; shared: boolean }[]>`
      select distinct c.predicate, c.value_text as value,
             exists (
               select 1 from claim o join entity e on e.id = o.subject
               where o.predicate = c.predicate and o.value_text = c.value_text and o.object_id is null
                 and o.subject <> all(${group}::text[]) and e.kind = ${entity.kind}
             ) as shared
      from claim c
      where c.subject = any(${group}::text[]) and c.predicate = any(${identityKeys(vocab)}::text[]) and c.value_text is not null`;
    const names = await tx<{ name: string }[]>`
      select distinct value_text as name from claim where subject = any(${group}::text[]) and predicate = 'name' and value_text is not null`;
    const [removal] = await tx<{ id: string }[]>`
      insert into removal (entity_id, kind, status, reason, decided_by, decided_at) values (${id}, ${entity.kind}, 'done', ${reason}, ${by}, now()) returning id`;
    const keys = [...group, ...identities.filter((i) => !i.shared).map((i) => identityHash(entity.kind, i.predicate, i.value)), ...names.filter((n) => sameName(n.name)).map((n) => nameHash(entity.kind, n.name))];
    await tx`insert into removed_key ${tx([...new Set(keys)].map((key) => ({ key, removal_id: removal!.id })))} on conflict (key) do nothing`;

    // Articles about its neighbours may name it; they are written again from what is left.
    await tx`
      delete from entity_wiki where entity_id = any(${group}::text[]) or entity_id in (
        select object_id from claim where subject = any(${group}::text[]) and object_id is not null
        union select subject from claim where object_id = any(${group}::text[]))`;
    await tx`delete from edit where subject = any(${group}::text[]) or object_id = any(${group}::text[])`;
    await tx`
      update suggestion set changes = '{"new": {}, "changes": []}', entities = null, note = 'removed on request', source = null,
             status = case when status = 'open' then 'declined' else status end, reason = null
      where exists (
        select 1 from jsonb_array_elements(changes -> 'changes') ch
        where ch #>> '{subject,id}' = any(${group}::text[]) or ch #>> '{object,id}' = any(${group}::text[]))
        or exists (select 1 from jsonb_each_text(coalesce(entities, '{}')) made where made.value = any(${group}::text[]))`;
    await tx`
      delete from proposal
      where exists (
        select 1 from jsonb_array_elements(changes -> 'changes') ch
        where ch #>> '{subject,id}' = any(${group}::text[]) or ch #>> '{object,id}' = any(${group}::text[]))
        or exists (select 1 from jsonb_each_text(made) m where m.value = any(${group}::text[]))`;
    await tx`delete from upstream_sent where entities && ${group}::text[] or remote_entity = any(${group}::text[])`;
    await tx`delete from held_identity where entity_id = any(${group}::text[]) or target = any(${group}::text[]) or candidates && ${group}::text[]`;
    await tx`delete from review_item where entity_ids && ${group}::text[]`;
    await tx`delete from merge_log where from_id = any(${group}::text[]) or into_id = any(${group}::text[])`;
    await tx`delete from resolution_log where entity_id = any(${group}::text[])`;
    const values = [...new Set(identities.map((i) => i.value.toLowerCase()))];
    await tx`update frontier set status = 'skipped', label = null, payload = null where lower(key) = any(${values}::text[]) or lower(ltrim(label, '@')) = any(${values}::text[])`;
    await tx`delete from removal where entity_id = any(${group}::text[]) and status = 'open'`;
    await forgetEverywhere(tx, group);
    const claims = await tx`delete from claim where subject = any(${group}::text[]) or object_id = any(${group}::text[])`;
    const entities = await tx`delete from entity where id = any(${group}::text[])`;
    await record(tx, removal!.id);
    return { removal_id: Number(removal!.id), entities: entities.count, claims: claims.count };
  });
}
