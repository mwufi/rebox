/** Makes two entries one, or takes that back, and writes down who did (CONTRACTS §7). */
import type { Tx } from './db.js';

/** `layer`: whose readers may hear of it, for an entry in a private one; null for everyone. */
async function emit(tx: Tx, op: 'merge' | 'split', from: string, into: string, layer: string | null): Promise<number> {
  const [row] = await tx<{ seq: string }[]>`
    insert into change (op, layer_id, subject, object_id) values (${op}, ${layer}, ${from}, ${into}) returning seq::text as seq`;
  return Number(row!.seq);
}

export async function mergeInto(tx: Tx, from: string, into: string, actor: string, layer: string | null = null): Promise<number> {
  await tx`update entity set merged_into = ${into} where id = ${from}`;
  await tx`insert into merge_log (op, from_id, into_id, actor) values ('merge', ${from}, ${into}, ${actor})`;
  return emit(tx, 'merge', from, into, layer);
}

export async function splitFrom(tx: Tx, id: string, was: string, actor: string, layer: string | null = null): Promise<number> {
  await tx`update entity set merged_into = null where id = ${id}`;
  await tx`insert into merge_log (op, from_id, into_id, actor) values ('split', ${id}, ${was}, ${actor})`;
  return emit(tx, 'split', id, was, layer);
}
