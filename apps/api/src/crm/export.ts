/** Taking a space's data out: one kind or pipeline as CSV, or all of it as JSON (CONTRACTS §21). */
import { z } from 'zod';
import type { Tx } from '../db.js';
import { badRequest } from '../errors.js';
import { foldFacts } from '../fold.js';
import { isEdge, type Vocab } from '../vocab.js';
import type { Space } from './access.js';
import { loadCards, type Card } from './cards.js';
import { toCsv } from './csv.js';
import { refsWithLabels } from './entries.js';
import { formerPeople, getPipeline, loadFields, loadSettings, spacePeople } from './settings.js';
import { idParam, parse } from './util.js';
import { entriesIn, holdsEntries, loadValues, type Field } from './values.js';

const BATCH = 1000;
const MAX_LINKS = 20;
/** Shown in the explorer, of no use in a spreadsheet. */
const LEFT_OUT = new Set(['name', 'avatar']);

const csvQuery = z
  .object({ kind: z.string().optional(), pipeline: idParam.optional() })
  .refine((q) => (q.kind === undefined) !== (q.pipeline === undefined), 'give either a kind or a pipeline');

export async function exportCsv(tx: Tx, s: Space, vocab: Vocab, query: unknown): Promise<{ filename: string; csv: string }> {
  const q = parse(csvQuery, query);
  const pipeline = q.pipeline ? await getPipeline(tx, s, q.pipeline) : null;
  const kind = pipeline?.kind ?? q.kind!;
  if (!vocab.kinds.has(kind)) throw badRequest(`kind: unknown kind ${JSON.stringify(kind)}`);
  const cards = pipeline ? await loadCards(tx, s, { pipeline: pipeline.id }) : null;
  const records = await tx<{ entity_id: string; owner: string | null; last_touch_at: Date | null; added_at: Date }[]>`
    select entity_id, owner, last_touch_at, added_at from crm_record where layer_id = ${s.layer} and kind = ${kind} order by added_at, entity_id`;
  const record = new Map(records.map((r) => [r.entity_id, r]));
  const ids = cards ? [...new Set(cards.map((c) => c.entity.id))] : records.map((r) => r.entity_id);

  const facts = await loadFacts(tx, s, vocab, kind, ids);
  const refs = await refsWithLabels(tx, s, ids);
  const allFields = await loadFields(tx, s);
  const fields = allFields.filter((f) => f.kind === kind);
  const cardFields = pipeline ? allFields.filter((f) => f.pipeline_id === pipeline.id) : [];
  const values = await loadValues(tx, s, ids);
  const people = await peopleNames(tx, s);
  const text = await valueText(tx, s, [...fields, ...cardFields], [...values.values(), ...(cards ?? []).map((c) => c.values)], people);
  const day = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString().slice(0, 10) : '');
  const person = (id: string | null | undefined) => (id ? (people.get(id) ?? id) : '');

  const header = [
    'Name',
    ...facts.columns.map((c) => c.label),
    ...(pipeline ? ['Stage', 'Card title', 'Value', 'In stage since', ...cardFields.map((f) => f.name)] : []),
    'Owner',
    ...fields.map((f) => f.name),
    'Last touch',
    'Added',
    'Rebox id',
  ];
  const line = (id: string, card: Card | null) => [
    refs.get(id)?.name,
    ...facts.columns.map((c) => facts.of.get(id)?.get(c.id)),
    ...(card
      ? [pipeline!.stages.find((x) => x.id === card.stage_id)?.name, card.title, card.value, day(card.stage_since), ...cardFields.map((f) => text(f, card.values[f.id]))]
      : []),
    person(card ? card.owner : record.get(id)?.owner),
    ...fields.map((f) => text(f, values.get(id)?.[f.id])),
    day(record.get(id)?.last_touch_at),
    day(card ? card.created_at : record.get(id)?.added_at),
    id,
  ];
  const rows = cards ? cards.map((c) => line(c.entity.id, c)) : ids.map((id) => line(id, null));
  const name = (pipeline?.name ?? kind).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'export';
  return { filename: `${name}.csv`, csv: toCsv([header, ...rows]) };
}

/** What the graph says about each entry, as text; only the columns that have something in them. */
async function loadFacts(tx: Tx, s: Space, vocab: Vocab, kind: string, ids: readonly string[]) {
  const predicates = [...vocab.predicates.values()].filter(
    (p) => p.subject_kinds.includes(kind) && p.object_kind !== '*' && p.meta.value_type !== 'json' && !LEFT_OUT.has(p.id),
  );
  const of = new Map<string, Map<string, unknown>>();
  const used = new Set<string>();
  for (let i = 0; i < ids.length; i += BATCH) {
    const rows = await foldFacts(tx, { roots: ids.slice(i, i + BATCH), dir: 'out', predicates: predicates.map((p) => p.id) });
    const names = await refsWithLabels(tx, s, rows.flatMap((r) => (r.other && r.valid_to === null ? [r.other] : [])));
    const lists = new Map<string, unknown[]>();
    for (const r of rows) {
      // A job someone has left is history, not where to reach them.
      if (r.other && r.valid_to !== null) continue;
      const key = `${r.root} ${r.predicate}`;
      lists.set(key, [...(lists.get(key) ?? []), r.other ? names.get(r.other)!.name : vocab.predicates.get(r.predicate)!.meta.format === 'percent' ? `${r.value}%` : r.value]);
    }
    for (const [key, list] of lists) {
      const [root, predicate] = key.split(' ') as [string, string];
      const row = of.get(root) ?? new Map<string, unknown>();
      row.set(predicate, list.length === 1 ? list[0] : list.slice(0, MAX_LINKS).join('; '));
      of.set(root, row);
      used.add(predicate);
    }
  }
  const columns = predicates.filter((p) => used.has(p.id)).sort((a, b) => Number(isEdge(a)) - Number(isEdge(b)));
  return { of, columns: columns.map((p) => ({ id: p.id, label: p.meta.label ?? p.id })) };
}

async function peopleNames(tx: Tx, s: Space): Promise<Map<string, string>> {
  const current = await spacePeople(tx, s);
  return new Map([...current, ...(await formerPeople(tx, s, current))].map((p) => [p.id, p.name ?? p.id]));
}

/** A function from a stored field value to what a person reads. */
export async function valueText(tx: Tx, s: Space, fields: readonly Field[], rows: readonly Record<string, unknown>[], people: ReadonlyMap<string, string>) {
  const entryFields = fields.filter((f) => holdsEntries(f.type)).map((f) => f.id);
  const linked = await refsWithLabels(tx, s, rows.flatMap((r) => entryFields.flatMap((id) => entriesIn(r[id]))));
  const option = (f: Field, id: unknown) => f.options.find((o) => o.id === id)?.label ?? '';
  return (f: Field, v: unknown): unknown => {
    if (v === null || v === undefined) return '';
    if (f.type === 'select') return option(f, v);
    if (f.type === 'multi_select') return (v as string[]).map((id) => option(f, id)).join('; ');
    if (f.type === 'member') return people.get(v as string) ?? v;
    if (holdsEntries(f.type)) return entriesIn(v).map((id) => linked.get(id)?.name ?? id).join('; ');
    if (f.type === 'percent') return `${v}%`;
    if (f.type === 'checkbox') return v ? 'Yes' : 'No';
    return v;
  };
}

/** Everything the space holds, in the shape it is stored in. */
export async function exportJson(tx: Tx, s: Space) {
  const of = (table: string, order: string) => tx`select * from ${tx(table)} where layer_id = ${s.layer} order by ${tx(order)}`;
  const strip = (rows: Iterable<Record<string, unknown>>) => [...rows].map(({ layer_id: _layer, value_key: _key, value_num: _num, ...r }) => r);
  const [settings, entries, cards, values, notes, noteEntries, tasks, taskEntries, ties, events, claims] = await Promise.all([
    loadSettings(tx, s),
    of('crm_record', 'entity_id'),
    of('crm_card', 'id'),
    of('crm_value', 'field_id'),
    of('crm_note', 'happened_at'),
    of('crm_note_entry', 'note_id'),
    of('crm_task', 'created_at'),
    of('crm_task_entry', 'task_id'),
    of('crm_tie', 'entity_id'),
    of('crm_event', 'at'),
    tx`select subject, predicate, object_id, value, valid_from, valid_to, retract, source_ref, updated_at from claim where layer_id = ${s.layer} order by id`,
  ]);
  return {
    rebox_crm: 1,
    exported_at: new Date().toISOString(),
    ...settings,
    entries: strip(entries),
    cards: strip(cards),
    values: strip(values),
    notes: strip(notes),
    note_entries: strip(noteEntries),
    tasks: strip(tasks),
    task_entries: strip(taskEntries),
    ties: strip(ties),
    activity: strip(events),
    facts: [...claims],
  };
}
