/** A CSV file into the public graph (CONTRACTS §22): read and matched like one for a space, written like an edit (§19). */
import { z } from 'zod';
import { mintId, seededId, sourceRef } from './changes.js';
import { type Place, telling } from './crm/entries.js';
import { type BatchResult, cells, checkSpec, graphSpec, planRows, type PreviewRow, previewRows, readRow, type RowContext, rowsInput, type Spec, withoutRemoved, writeRows } from './crm/import.js';
import { parse } from './crm/util.js';
import type { Db, Tx } from './db.js';
import { PEOPLE_LAYER } from './edits.js';
import { badRequest, conflict } from './errors.js';
import { findAction, IMPORT } from './history.js';
import type { Vocab } from './vocab.js';
import type { Writer } from './writer.js';

export const PUBLIC_VIEW = { visible: [], writable: [], allPublic: true };
const previewInput = graphSpec.extend({ rows: cells });
const batchInput = graphSpec.extend(rowsInput.shape);
/** The browser makes it, so sending the first batch again adds to the same import. */
export const importId = z.string().regex(new RegExp(`^${IMPORT}[a-z0-9]{16,40}$`), 'is not a valid import id');

function read(vocab: Vocab, spec: Spec, rows: readonly string[][]) {
  checkSpec(vocab, spec, null, []);
  spec.mapping.forEach((m, i) => {
    if (m && 'predicate' in m && vocab.predicates.get(m.predicate)!.meta.private) throw badRequest(`mapping.${i}: ${m.predicate} is private and cannot be on the public graph`);
  });
  const cx: RowContext = { vocab, spec, pipeline: null, fields: [], currency: '', people: new Map() };
  return { cx, parsed: rows.map((r) => readRow(cx, r)) };
}

/** The graph itself as a place for entries. */
function graph(vocab: Vocab, userId: string, action: string): Place {
  return {
    layer: PEOPLE_LAYER,
    view: PUBLIC_VIEW,
    actor: { kind: 'people', userId, meta: { action, note: 'Imported from a CSV file' } },
    async newIds(tx, entries) {
      const minted = entries.map(({ entry }) => {
        const identity = new Map<string, string[]>();
        for (const k of telling(entry)) identity.set(k.predicate, [...(identity.get(k.predicate) ?? []), k.value]);
        return mintId(entry.kind, identity);
      });
      // An id already taken belongs to something that no longer has this identity.
      const taken = new Set((await tx<{ id: string }[]>`select id from entity where id = any(${minted.filter((m) => m !== null)}::text[])`).map((r) => r.id));
      return entries.map(({ entry, seed }, i) => (minted[i] && !taken.has(minted[i]) ? minted[i] : seededId(entry.kind, `${action}|${seed}`)));
    },
    sourceRef: (predicate, value) => sourceRef(vocab.predicates.get(predicate), value),
    linkRef: 'people',
  };
}

export async function previewGraphImport(tx: Tx, vocab: Vocab, userId: string, body: unknown): Promise<{ rows: PreviewRow[] }> {
  const { rows, ...spec } = parse(previewInput, body);
  const { cx, parsed } = read(vocab, spec, rows);
  return { rows: await previewRows(tx, graph(vocab, userId, 'preview'), spec, await withoutRemoved(tx, cx, parsed)) };
}

/** Writes one batch. Sending it again changes nothing more. */
export async function importGraphRows(db: Db, writer: Writer, vocab: Vocab, userId: string, id: string, body: unknown): Promise<BatchResult> {
  const { rows, offset, decisions, ...spec } = parse(batchInput, body);
  const { cx, parsed } = read(vocab, spec, rows);
  const problems: BatchResult['problems'] = [];
  const items = await db.withView(PUBLIC_VIEW, async (tx) => {
    const [begun] = await tx`select 1 from edit where action = ${id} limit 1`;
    if (begun) {
      const { actor, undone } = await findAction(tx, id);
      if (actor !== userId) throw conflict('this import is someone else’s');
      if (undone) throw conflict('this import has been undone');
    }
    return planRows(tx, spec, await withoutRemoved(tx, cx, parsed), { id, offset, decisions }, problems);
  });
  const made = await writeRows(db, writer, graph(vocab, userId, id), spec, items, undefined, spec.options.overwrite);
  const created = new Set(made.filter((m) => m.created).map((m) => m.id)).size;
  return { created, updated: items.length - created, skipped: rows.length - items.length, problems };
}
