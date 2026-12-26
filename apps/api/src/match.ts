/**
 * Whether entries from somewhere else are here already (CONTRACTS §19): asked before copying from
 * another graph. Answers only with what the view it runs in can see, and writes nothing.
 */
import { z } from 'zod';
import { inspectKeys, findByName, normalizeKey } from './matching.js';
import { parse } from './crm/util.js';
import type { Tx } from './db.js';
import { entityRefs, type EntityRef } from './entities.js';
import type { Vocab } from './vocab.js';

const matchBody = z
  .object({
    entries: z
      .array(
        z
          .object({
            kind: z.string().regex(/^[a-z]+$/),
            name: z.string().max(300).nullish(),
            /** Identity values by predicate: {"domain": ["acme.com"]}. Ones this graph does not know are ignored. */
            keys: z.record(z.string().max(100), z.array(z.string().max(1000)).max(20)).default({}),
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();

export interface Matched {
  /** The entry with the same website, handle or other identity. */
  same: EntityRef | null;
  /** Without one: entries of that kind with exactly this name, which may be somebody else. */
  named: EntityRef[];
  review?: true;
}

export async function matchEntries(tx: Tx, vocab: Vocab, raw: unknown): Promise<{ entries: Matched[] }> {
  const wanted = parse(matchBody, raw).entries.map((e) => ({
    kind: e.kind,
    name: e.name?.trim() || null,
    keys: Object.entries(e.keys).flatMap(([predicate, values]) => values.flatMap((v) => normalizeKey(vocab, e.kind, predicate, v) ?? [])),
  }));
  const byKey = await inspectKeys(tx, wanted);
  const byName = await findByName(tx, wanted.map((w, i) => ({ kind: w.kind, name: byKey[i]!.candidates.length ? '' : (w.name ?? '') })));
  const refs = await entityRefs(tx, [...byKey.flatMap((row) => row.id ? [row.id] : []), ...byName.flat()]);
  const entries = wanted.map((w, i): Matched => {
    const result = byKey[i]!;
    const named = byName[i]!.flatMap((id) => refs.get(id) ?? [])
      .filter((e) => e.name?.trim().toLowerCase() === w.name?.toLowerCase()).slice(0, 5);
    return { same: result.id ? refs.get(result.id) ?? null : null, named, ...(result.review ? { review: true } : {}) };
  });
  return { entries };
}
