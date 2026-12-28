/**
 * Facts and entries that only a space can see, written with the same body as a change to the public
 * graph (CONTRACTS §19, §21). `set` states a fact in the space; there it stands in front of what the
 * graph says, for those who see the space and nobody else. `remove` takes the space's own fact back.
 * `rehearsal` checks all of it and writes nothing.
 */
import { randomUUID } from 'node:crypto';
import { alreadyHere, identityOf, prepare, privateChangesBody, rolledBack, type Target } from '../changes.js';
import type { Db } from '../db.js';
import { entityRefs } from '../entities.js';
import { badRequest } from '../errors.js';
import { episode } from '../fold.js';
import { inspectKeys } from '../matching.js';
import { forgetClaims } from '../forget.js';
import { isEdge, type Vocab } from '../vocab.js';
import type { Writer } from '../writer.js';
import type { Space } from './access.js';
import { addRecords, placeOf, type Wanted } from './entries.js';
import { ensureSpace, logEvents, newId, parse } from './util.js';

export async function editFacts(db: Db, writer: Writer, vocab: Vocab, s: Space, raw: unknown, how: { via?: string; rehearsal?: true } = {}): Promise<{ published: true; entities: Record<string, string>; action: string | null }> {
  const body = prepare(parse(privateChangesBody, raw), vocab);
  const place = placeOf(s);
  const added = Object.entries(body.new).map(([key, { kind }]) => {
    if (!vocab.kinds.has(kind)) throw badRequest(`kind: unknown kind ${JSON.stringify(kind)}`);
    const keys = [...identityOf(body, key, vocab)].flatMap(([predicate, values]) => values.map((value) => ({ predicate, value })));
    const name = body.changes.find((c) => c.op === 'set' && c.predicate === 'name' && 'new' in c.subject && c.subject.new === key)!.value as string;
    return { key, entry: { kind, name: name.trim(), keys } satisfies Wanted };
  });
  const ids = await db.withView(s.view, async (tx) => {
    if (!how.rehearsal) await ensureSpace(tx, s);
    // Whatever its people can already see is the entry to add to, wherever it is kept.
    const matches = await inspectKeys(tx, added.map((a) => a.entry));
    if (matches.some((m) => m.review)) throw badRequest('These identifiers disagree. Check the existing entries before adding another.');
    const found = matches.map((m) => m.id ?? undefined);
    const refs = await entityRefs(tx, found.filter((id) => id !== undefined));
    const here = new Map(added.flatMap(({ key }, i) => (found[i] ? [[key, refs.get(found[i])!] as const] : [])));
    if (here.size) throw alreadyHere(here);
    const made = await place.newIds(tx, added.map(({ entry }) => ({ entry, seed: newId() })));
    return new Map(added.map(({ key }, i) => [key, made[i]!]));
  });
  const idOf = (t: Target) => ('id' in t ? t.id : ids.get(t.new)!);
  const ref = (t: Target) => ('id' in t ? { id: t.id } : { mint: { id: ids.get(t.new)!, kind: body.new[t.new]!.kind } });

  const meta = { note: body.note ?? null, via: how.via ?? null, action: randomUUID() };
  const claims = body.changes
    .filter((c) => c.op === 'set')
    .map((c) => {
      const p = vocab.predicates.get(c.predicate);
      return {
        subject: ref(c.subject),
        predicate: c.predicate,
        ...(c.object ? { object: ref(c.object) } : {}),
        ...(c.value === undefined ? {} : { value: c.value }),
        valid_from: c.valid_from ?? null,
        valid_to: c.valid_to ?? null,
        source_ref: p && isEdge(p) ? place.linkRef : place.sourceRef(c.predicate, c.value, p?.cardinality === 'many'),
        evidence: body.source ? [{ url: body.source }] : null,
      };
    });
  const write = (more: Partial<Space['actor']> = {}) => writer.write({ layer: s.layer, claims }, { ...s.actor, meta, ...more });
  if (how.rehearsal) {
    if (claims.length) await rolledBack((undo) => write({ rehearsal: true, after: undo }));
    return { published: true, entities: Object.fromEntries(ids), action: null };
  }
  if (claims.length) await write();

  const removed = body.changes.filter((c) => c.op === 'remove');
  await db.withView(s.view, async (tx) => {
    if (removed.length) {
      const items = removed.map((c) => ({ subject: idOf(c.subject), predicate: c.predicate, object: c.object ? idOf(c.object) : null, value: c.object ? null : c.value, episode: c.object ? episode(c.value) : undefined }));
      await forgetClaims(tx, { id: s.layer, scope: s.id === 'team' ? 'firm' : 'user' }, s.account, items, meta);
    }
    if (added.length) {
      await addRecords(tx, s, added.map(({ key, entry }) => ({ id: ids.get(key)!, kind: entry.kind, label: entry.name })));
      await logEvents(tx, s, added.map(({ key }) => ({ entity: ids.get(key)!, verb: 'created' })));
    }
  });
  return { published: true, entities: Object.fromEntries(ids), action: s.id === 'team' ? meta.action : null };
}
