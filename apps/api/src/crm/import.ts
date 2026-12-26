/**
 * CSV import (CONTRACTS §21). The browser reads the file and sends rows in batches, so a large file
 * needs no large request, shows real progress and can stop half way.
 *
 *   preview          what each row would do; writes nothing
 *   start            stores the mapping, creates the new fields it asks for
 *   rows             writes one batch; sending a batch again changes nothing more
 *   finish / undo
 */
import { z } from 'zod';
import { forbidden } from '../auth.js';
import type { Db, Tx } from '../db.js';
import { entityRefs, type EntityRef } from '../entities.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { foldFacts } from '../fold.js';
import { namesakes, removedIdentities } from '../removal.js';
import type { PredicateMeta, Vocab } from '../vocab.js';
import type { Writer } from '../writer.js';
import type { Space } from './access.js';
import { inspectKeys } from '../matching.js';
import { addRecords, findByName, makeEntries, normalizeKey, placeOf, removeEntries, type Fact, type Key, type MadeEntry, type Place } from './entries.js';
import { createField, getPipeline, loadFields, loadSettings, peopleIndex, spacePeople, type Pipeline } from './settings.js';
import { ensureSpace, entityIdParam, idParam, label, logEvents, newId, oneLine, parse } from './util.js';
import { entryKey, FIELD_TYPES, holdsEntries, inOtherCurrency, parseDate, parseFormat, parseNumber, parseValue, saveValues, type Field, type ValueChange } from './values.js';

export const MAX_ROWS = 500;

/** What a column can be on any graph: something the graph itself says about an entry. */
const graphTargets = [
  z.object({ to: z.literal('name') }).strict(),
  z.object({ to: z.literal('first_name') }).strict(),
  z.object({ to: z.literal('last_name') }).strict(),
  z.object({ to: z.literal('fact'), predicate: z.string() }).strict(),
  /** A link to another entry, found by a key or else by name: a person's company. */
  z.object({ to: z.literal('link'), predicate: z.string(), by: z.string() }).strict(),
  z.object({ to: z.literal('link_prop'), predicate: z.string(), prop: z.string() }).strict(),
  /** A link that starts at the other entry, which is of `kind`: a book's author wrote it. */
  z.object({ to: z.literal('link_from'), predicate: z.string(), kind: z.string(), by: z.string() }).strict(),
] as const;
const target = z.discriminatedUnion('to', [
  ...graphTargets,
  z.object({ to: z.literal('field'), field: idParam }).strict(),
  z.object({ to: z.literal('new_field'), name: label(100), type: z.enum(FIELD_TYPES) }).strict(),
  z.object({ to: z.literal('owner') }).strict(),
  z.object({ to: z.literal('note') }).strict(),
  z.object({ to: z.literal('stage') }).strict(),
  z.object({ to: z.literal('value') }).strict(),
]);
type Target = z.infer<typeof target>;

const options = z
  .object({
    /** Replace values that are there already; otherwise only fill empty ones. */
    overwrite: z.boolean().default(false),
    /** Use an existing entry when the name is the same and there is no key to go by. */
    match_names: z.boolean().default(false),
    date_order: z.enum(['mdy', 'dmy']).default('mdy'),
    /** Add new entries that have the name of one that was taken down; otherwise they are left out. */
    taken_down: z.boolean().default(false),
  })
  .strict()
  .prefault({});
const spec = z.object({ kind: z.string(), pipeline_id: idParam.nullish(), mapping: z.array(target.nullable()).min(1).max(200), options }).strict();
export type Spec = z.infer<typeof spec>;
export const graphSpec = z.object({ kind: z.string(), mapping: z.array(z.discriminatedUnion('to', [...graphTargets]).nullable()).min(1).max(200), options }).strict();

export const cells = z.array(z.array(z.string().max(50_000)).max(200)).min(1).max(MAX_ROWS);
const previewInput = spec.extend({ rows: cells });
const startInput = spec.extend({ filename: z.string().max(300).nullish() });
export const rowsInput = z
  .object({
    /** Row number in the file of the first row here. */
    offset: z.number().int().min(0),
    rows: cells,
    /** Per row number: an entry to use, "new" to create one anyway, or "skip". */
    decisions: z.record(z.string(), z.union([z.enum(['new', 'skip']), entityIdParam])).default({}),
  })
  .strict();

interface LinkCell {
  predicate: string;
  /** Starts at the other entry instead of the row's. */
  from: boolean;
  /** Of the other entry. */
  kind: string;
  name: string | null;
  keys: Key[];
  props: Record<string, unknown>;
}

export interface ParsedRow {
  name: string | null;
  keys: Key[];
  facts: Fact[];
  owner: string | null;
  note: string | null;
  stage: string | null;
  value: number | null;
  links: LinkCell[];
  values: { target: number; raw: string }[];
  problems: string[];
  /** The new entries in it, its own or linked ones, with the name of something that was taken down. */
  taken_down: { kind: string; name: string }[];
}

export interface RowContext {
  vocab: Vocab;
  spec: Spec;
  pipeline: Pipeline | null;
  fields: Field[];
  currency: string;
  people: Map<string, string>;
}
interface Context extends RowContext {
  s: Space;
}

const NAMED = 'name';

export function checkSpec(vocab: Vocab, sp: Spec, pipeline: Pipeline | null, fields: readonly Field[]): void {
  if (!vocab.kinds.has(sp.kind)) throw badRequest(`kind: unknown kind ${JSON.stringify(sp.kind)}`);
  if (pipeline && pipeline.kind !== sp.kind) throw badRequest(`pipeline_id: ${pipeline.name} is a pipeline of ${pipeline.kind} entries`);
  const has = (t: Target['to']) => sp.mapping.some((m) => m?.to === t);
  if ((has('stage') || has('value')) && !pipeline) throw badRequest('mapping: stage and value need a pipeline');
  let identifies = has('name') || has('first_name') || has('last_name');
  sp.mapping.forEach((m, i) => {
    const fail = (message: string) => badRequest(`mapping.${i}: ${message}`);
    const checkBy = (by: string) => {
      if (by !== NAMED && !vocab.predicates.get(by)?.meta.identity) throw fail(`cannot find entries by ${by}`);
    };
    if (!m) return;
    if (m.to === 'fact') {
      const p = vocab.predicates.get(m.predicate);
      if (!p || p.object_kind !== null || !p.subject_kinds.includes(sp.kind) || p.meta.value_type === 'json') throw fail(`${m.predicate} is not a field of ${sp.kind}`);
      if (p.meta.identity) identifies = true;
    } else if (m.to === 'field') {
      const f = fields.find((x) => x.id === m.field);
      if (!f || (f.kind !== sp.kind && (!pipeline || f.pipeline_id !== pipeline.id))) throw fail('no such field');
    } else if (m.to === 'link' || m.to === 'link_prop') {
      const p = vocab.predicates.get(m.predicate);
      if (!p || p.object_kind === null || p.object_kind === '*' || !p.subject_kinds.includes(sp.kind)) throw fail(`${m.predicate} is not a link from ${sp.kind}`);
      if (m.to === 'link') checkBy(m.by);
    } else if (m.to === 'link_from') {
      const p = vocab.predicates.get(m.predicate);
      if (!p || p.object_kind !== sp.kind || !p.subject_kinds.includes(m.kind)) throw fail(`${m.predicate} is not a link from ${m.kind} to ${sp.kind}`);
      checkBy(m.by);
    }
  });
  if (!identifies) throw badRequest('mapping: match one column to a name, or to something that identifies the entry');
}

export function readRow(cx: RowContext, row: readonly string[]): ParsedRow {
  const { vocab, spec: sp } = cx;
  const out: ParsedRow = { name: null, keys: [], facts: [], owner: null, note: null, stage: null, value: null, links: [], values: [], problems: [], taken_down: [] };
  const parts = { first_name: '', last_name: '' };
  const link = (m: { predicate: string; kind?: string }): LinkCell => {
    const from = m.kind !== undefined;
    const kind = m.kind ?? vocab.predicates.get(m.predicate)!.object_kind!;
    let l = out.links.find((x) => x.predicate === m.predicate && x.from === from && x.kind === kind);
    if (!l) out.links.push((l = { predicate: m.predicate, from, kind, name: null, keys: [], props: {} }));
    return l;
  };
  sp.mapping.forEach((m, i) => {
    // A spreadsheet export guards cells that start like a formula with a quote mark.
    const raw = (row[i] ?? '').replaceAll('\0', '').trim().replace(/^'(?=[=+\-@])/, '');
    if (!m || !raw) return;
    switch (m.to) {
      case 'name':
        out.name = oneLine(raw).slice(0, 300) || null;
        break;
      case 'first_name':
      case 'last_name':
        parts[m.to] = oneLine(raw);
        break;
      case 'fact': {
        const p = vocab.predicates.get(m.predicate)!;
        const values = p.cardinality === 'many' ? raw.split(/[;,\n]/).map((x) => x.trim()).filter(Boolean) : [raw];
        for (const v of values) {
          if (p.meta.identity) {
            const key = normalizeKey(vocab, sp.kind, p.id, v);
            if (key) out.keys.push(key);
            else out.problems.push(`${JSON.stringify(v.slice(0, 60))} is not a valid ${p.meta.label ?? p.id}`);
            continue;
          }
          const { options } = p.meta;
          const value = options ? options.find((o) => o.toLowerCase() === v.toLowerCase()) : factValue(p.meta, v, sp.options.date_order);
          if (value === undefined) out.problems.push(`${p.meta.label ?? p.id}: ${JSON.stringify(v.slice(0, 60))} is not one of its choices`);
          else if (value === null) out.problems.push(`${p.meta.label ?? p.id}: ${JSON.stringify(v.slice(0, 60))} cannot be read`);
          else out.facts.push({ predicate: p.id, value, many: p.cardinality === 'many' });
        }
        break;
      }
      case 'field':
      case 'new_field':
        out.values.push({ target: i, raw });
        break;
      case 'owner': {
        const id = cx.people.get(raw.toLowerCase());
        if (id) out.owner = id;
        else out.problems.push(`Owner: ${JSON.stringify(raw.slice(0, 60))} is not someone in this space`);
        break;
      }
      case 'note':
        out.note = raw;
        break;
      case 'stage': {
        const stage = cx.pipeline!.stages.find((x) => x.name.toLowerCase() === oneLine(raw).toLowerCase());
        if (stage) out.stage = stage.id;
        else out.problems.push(`Stage: ${cx.pipeline!.name} has no stage ${JSON.stringify(raw.slice(0, 60))}`);
        break;
      }
      case 'value': {
        const n = parseNumber(raw);
        if (n === null) out.problems.push(`Value: ${JSON.stringify(raw.slice(0, 60))} is not a number`);
        else if (inOtherCurrency(raw, cx.currency)) out.problems.push(`Value: ${JSON.stringify(raw)} is not in ${cx.currency}`);
        else out.value = n;
        break;
      }
      case 'link':
      case 'link_from': {
        const l = link(m);
        if (m.by === NAMED) l.name = oneLine(raw).slice(0, 300) || null;
        else {
          const key = normalizeKey(vocab, l.kind, m.by, raw);
          if (key) l.keys.push(key);
          else out.problems.push(`${JSON.stringify(raw.slice(0, 60))} is not a valid ${vocab.predicates.get(m.by)!.meta.label ?? m.by}`);
        }
        break;
      }
      case 'link_prop':
        link(m).props[m.prop] = raw;
        break;
    }
  });
  out.name ??= [parts.first_name, parts.last_name].filter(Boolean).join(' ').slice(0, 300) || null;
  out.links = out.links.flatMap((l) => {
    if (l.keys.length) return [l];
    // "Fantasy; Humour" is two genres. A comma is as often part of one name.
    const names = new Set((l.name ?? '').split(';').map((n) => n.trim()).filter(Boolean));
    return [...names].map((name) => ({ ...l, name }));
  });
  return out;
}

function factValue(meta: PredicateMeta, raw: string, order: 'mdy' | 'dmy'): unknown {
  if (meta.format) {
    const r = parseFormat(meta, '', raw);
    return r.ok ? r.value : null;
  }
  switch (meta.value_type) {
    case 'int': {
      const n = parseNumber(raw);
      return n === null ? null : Math.round(n);
    }
    case 'number':
      return parseNumber(raw);
    case 'date':
      return parseDate(raw, order);
    case 'bool':
      return /^(true|yes|1)$/i.test(raw) ? true : /^(false|no|0)$/i.test(raw) ? false : null;
    default:
      return raw.slice(0, 10_000);
  }
}

type Match = { by: 'key' | 'name'; entity: string } | null;

/** The rows of a batch as the space may have them. */
async function readRows(tx: Tx, cx: Context, rows: readonly string[][]): Promise<ParsedRow[]> {
  const parsed = rows.map((r) => readRow(cx, r));
  // What a person keeps for themselves is their own; the Team's space follows the graph's removals.
  return cx.s.id === 'team' ? withoutRemoved(tx, cx, parsed) : parsed;
}

/** Rows, or what they link to, that were taken off this graph on request: such a row is left out, such a link too. */
export async function withoutRemoved(tx: Tx, { spec: sp, vocab }: RowContext, rows: readonly ParsedRow[]): Promise<ParsedRow[]> {
  const links = rows.flatMap((r) => r.links);
  const gone = await removedIdentities(tx, vocab, [...rows.map((r) => ({ kind: sp.kind, name: r.name, keys: r.keys })), ...links]);
  const goneLinks = new Set(links.filter((_, i) => gone[rows.length + i]));
  return withoutNamesakes(
    tx,
    sp,
    rows.map((r, i) => (gone[i] ? { ...r, name: null, keys: [], problems: ['This was removed from the graph on request'] } : { ...r, links: r.links.filter((l) => !goneLinks.has(l)) })),
  );
}

/** New entries with only the name of something taken down may be somebody else, so the person decides (`options.taken_down`). */
async function withoutNamesakes(tx: Tx, sp: Spec, rows: readonly ParsedRow[]): Promise<ParsedRow[]> {
  const entries = rows.flatMap((r) => [{ of: r, kind: sp.kind, name: r.name, keys: r.keys }, ...r.links.map((l) => ({ of: l, kind: l.kind, name: l.name, keys: l.keys }))]);
  const same = await namesakes(tx, entries);
  if (!same.includes(true)) return [...rows];
  const found = new Map<ParsedRow | LinkCell, { kind: string; name: string }>(entries.flatMap(({ of, kind, name }, i) => (same[i] ? [[of, { kind, name: name! }]] : [])));
  return rows.map((r) => {
    const own = found.get(r);
    const marked = { ...r, taken_down: [own, ...r.links.map((l) => found.get(l))].filter((x) => x !== undefined) };
    if (sp.options.taken_down) return marked;
    return own ? { ...marked, name: null, keys: [] } : { ...marked, links: r.links.filter((l) => !found.has(l)) };
  });
}

interface Resolved {
  conflict?: boolean;
  match: Match;
  /** Entries that could be meant instead: the same name, or found by another of the row's keys. */
  others: string[];
}

async function resolveRows(tx: Tx, sp: Spec, rows: readonly ParsedRow[]): Promise<Resolved[]> {
  const byKey = await inspectKeys(tx, rows.map((r) => ({ kind: sp.kind, name: r.name, keys: r.keys })));
  const byName = await findByName(tx, rows.map((r) => ({ kind: sp.kind, name: r.name ?? '' })));
  return rows.map((r, i) => {
    const check = byKey[i]!;
    if (check.review) return { match: null, conflict: true, others: check.candidates.map((c) => c.id) };
    if (check.id) return { match: { by: 'key', entity: check.id }, others: [] };
    const named = r.name ? byName[i]! : [];
    // A name alone is only trusted when asked to, when it is the only one, and when no key says otherwise.
    if (sp.options.match_names && named.length === 1 && r.keys.length === 0) return { match: { by: 'name', entity: named[0]! }, others: [] };
    return { match: null, others: named.slice(0, 5) };
  });
}

const usable = (r: ParsedRow) => r.name !== null || r.keys.length > 0;

const nameSeed = (kind: string, name: string | null) => `${kind}|name|${name?.toLowerCase()}`;

/** Makes the id of a row that no entry matches, so rows of one file that mean the same new entry share it. */
const rowSeed = (sp: Spec, r: ParsedRow, importId: string, row: number) =>
  r.name && sp.options.match_names ? nameSeed(sp.kind, r.name) : `import|${importId}|${row}`;

async function context(tx: Tx, s: Space, vocab: Vocab, sp: Spec): Promise<Context> {
  const pipeline = sp.pipeline_id ? await getPipeline(tx, s, sp.pipeline_id) : null;
  const { fields, currency } = await loadSettings(tx, s);
  checkSpec(vocab, sp, pipeline, fields);
  return { s, vocab, spec: sp, pipeline, fields, currency, people: peopleIndex(await spacePeople(tx, s)) };
}

export interface PreviewRow {
  /** Rows with the same key become one entry. */
  key: string;
  name: string | null;
  action: 'create' | 'update' | 'skip';
  match: { by: 'key' | 'name'; entity: EntityRef } | null;
  others: EntityRef[];
  conflict?: boolean;
  /** What the row links to that is not there yet, and comes with it. */
  adds: { kind: string; name: string }[];
  /** New entries in the row with the name of one that was taken down; left out unless `options.taken_down`. */
  taken_down: { kind: string; name: string }[];
  problems: string[];
}

export async function preview(tx: Tx, s: Space, vocab: Vocab, body: unknown): Promise<{ rows: PreviewRow[] }> {
  const { rows, ...sp } = parse(previewInput, body);
  const cx = await context(tx, s, vocab, sp);
  const parsed = await readRows(tx, cx, rows);
  const entries = await entriesByName(tx, cx, parsed);
  parsed.forEach((r) => {
    for (const v of r.values) {
      const m = sp.mapping[v.target]!;
      const f = m.to === 'field' ? cx.fields.find((x) => x.id === m.field)! : m.to === 'new_field' ? { id: '', kind: sp.kind, pipeline_id: null, options: [], target_kind: null, inverse_name: null, position: 0, name: m.name, type: m.type } : null;
      const read = parseValue(f!, v.raw, { people: cx.people, entries, dateOrder: sp.options.date_order, currency: cx.currency, addOption: () => 'new' });
      if (!read.ok) r.problems.push(read.error);
    }
  });
  return { rows: await previewRows(tx, placeOf(s), sp, parsed) };
}

/** The entries that cells of entry fields name, where a field is limited to a kind and the name is of one entry. */
async function entriesByName(tx: Tx, cx: Context, rows: readonly ParsedRow[]): Promise<Map<string, string>> {
  const wanted = new Map<string, { kind: string; name: string }>();
  for (const v of rows.flatMap((r) => r.values)) {
    const m = cx.spec.mapping[v.target]!;
    const field = m.to === 'field' ? cx.fields.find((f) => f.id === m.field) : undefined;
    if (!field?.target_kind || !holdsEntries(field.type)) continue;
    for (const name of [v.raw, ...v.raw.split(';')].map(oneLine).filter(Boolean)) wanted.set(entryKey(field.target_kind, name), { kind: field.target_kind, name });
  }
  const found = await findByName(tx, [...wanted.values()]);
  return new Map([...wanted.keys()].flatMap((key, i) => (found[i]!.length === 1 ? [[key, found[i]![0]!]] : [])));
}

export async function previewRows(tx: Tx, place: Place, sp: Spec, parsed: readonly ParsedRow[]): Promise<PreviewRow[]> {
  const resolved = await resolveRows(tx, sp, parsed);
  const links = parsed.flatMap((r, row) => (usable(r) ? r.links.map((l) => ({ row, ...l })) : []));
  const [refs, keys, linked] = await Promise.all([
    entityRefs(tx, resolved.flatMap((r) => [...(r.match ? [r.match.entity] : []), ...r.others])),
    place.newIds(tx, parsed.map((r, i) => ({ entry: { kind: sp.kind, name: r.name, keys: r.keys }, seed: rowSeed(sp, r, 'preview', i) }))),
    findLinked(tx, links),
  ]);
  const adds = parsed.map((): PreviewRow['adds'] => []);
  links.forEach((l, i) => {
    if (!linked[i]) adds[l.row]!.push({ kind: l.kind, name: l.name ?? l.keys[0]!.value });
  });
  return parsed.map((r, i) => {
    const { match, others, conflict } = resolved[i]!;
    if (!usable(r)) return { key: `row-${i}`, name: null, action: 'skip', match: null, others: [], adds: [], taken_down: r.taken_down, problems: r.problems.length || r.taken_down.length ? r.problems : ['Nothing here says which entry this is'] };
    return {
      key: match?.entity ?? keys[i]!,
      name: r.name,
      action: conflict ? 'skip' : match ? 'update' : 'create',
      ...(conflict && { conflict }),
      match: match && { by: match.by, entity: refs.get(match.entity)! },
      others: others.flatMap((id) => refs.get(id) ?? []),
      adds: adds[i]!,
      taken_down: r.taken_down,
      problems: r.problems,
    };
  });
}

export interface ImportInfo {
  id: string;
  kind: string;
  pipeline_id: string | null;
  filename: string | null;
  status: 'open' | 'done' | 'undone';
  counts: Record<string, number>;
  created_by: string;
  created_at: string;
}

interface ImportRow extends Omit<ImportInfo, 'created_at'> {
  spec: Spec;
  created_at: Date;
}

const present = ({ spec: _spec, ...r }: ImportRow): ImportInfo => ({ ...r, created_at: r.created_at.toISOString() });

async function loadImport(tx: Tx, s: Space, id: string, lock = false): Promise<ImportRow> {
  const [row] = await tx<ImportRow[]>`
    select id, kind, pipeline_id, filename, status, counts, created_by, created_at, spec from crm_import
    where layer_id = ${s.layer} and id = ${id} ${lock ? tx`for update` : tx``}`;
  if (!row) throw notFound('no such import');
  return row;
}

export async function listImports(tx: Tx, s: Space): Promise<{ imports: ImportInfo[] }> {
  const rows = await tx<ImportRow[]>`
    select id, kind, pipeline_id, filename, status, counts, created_by, created_at, spec from crm_import
    where layer_id = ${s.layer} order by created_at desc limit 100`;
  return { imports: rows.map(present) };
}

export async function startImport(tx: Tx, s: Space, vocab: Vocab, body: unknown): Promise<ImportInfo> {
  const { filename, ...sp } = parse(startInput, body);
  await context(tx, s, vocab, sp);
  await ensureSpace(tx, s);
  const id = newId();
  // New fields exist from here on, so every batch can point at them by id.
  const mapping: Spec['mapping'] = [];
  for (const m of sp.mapping) {
    if (m?.to !== 'new_field') mapping.push(m);
    else mapping.push({ to: 'field', field: (await createField(tx, s, vocab, { kind: sp.kind, name: m.name, type: m.type }, id)).id });
  }
  await tx`
    insert into crm_import (id, layer_id, kind, pipeline_id, filename, spec, created_by)
    values (${id}, ${s.layer}, ${sp.kind}, ${sp.pipeline_id ?? null}, ${filename ?? null}, ${tx.json({ ...sp, mapping } as never)}, ${s.account})`;
  return present(await loadImport(tx, s, id));
}

export interface BatchResult {
  created: number;
  updated: number;
  skipped: number;
  /** Cells that were left out, by row number in the file. */
  problems: { row: number; message: string }[];
}

export async function importRows(db: Db, writer: Writer, s: Space, vocab: Vocab, id: string, body: unknown): Promise<BatchResult> {
  const { offset, rows, decisions } = parse(rowsInput, body);
  const problems: BatchResult['problems'] = [];

  const { cx, items } = await db.withView(s.view, async (tx) => {
    const imp = await loadImport(tx, s, id);
    if (imp.status !== 'open') throw conflict('this import is already finished');
    const cx = await context(tx, s, vocab, imp.spec);
    return { cx, items: await planRows(tx, imp.spec, await readRows(tx, cx, rows), { id, offset, decisions }, problems) };
  });
  const made = await writeRows(db, writer, placeOf(s), cx.spec, items, async (linked) => {
    // A company created only because a person works there is in the space too, or nobody would find it again.
    await db.withView(s.view, (tx) => addRecords(tx, s, linked));
  });

  return db.withView(s.view, async (tx) => {
    const imp = await loadImport(tx, s, id, true);
    if (imp.status !== 'open') throw conflict('this import is already finished');
    const refs = await entityRefs(tx, made.map((m) => m.id));
    const added = await addRecords(
      tx,
      s,
      items.map(({ r }, i) => ({ id: made[i]!.id, kind: cx.spec.kind, label: refs.get(made[i]!.id)?.name ?? r.name, owner: cx.pipeline ? null : r.owner })),
      id,
    );
    await logEvents(tx, s, [...added].map((entity) => ({ entity, verb: 'imported', data: { import: id } })));
    if (!cx.pipeline) await importOwners(tx, cx, id, items.map(({ r }, i) => ({ id: made[i]!.id, owner: r.owner })));
    const cards = cx.pipeline ? await importCards(tx, cx, id, items.map(({ row, r }, i) => ({ row, entity: made[i]!.id, r }))) : new Map<number, string>();
    await importValues(tx, cx, id, items.map(({ row, r }, i) => ({ row, entity: made[i]!.id, card: cards.get(row) ?? null, r })), problems);
    await importNotes(tx, s, id, items.flatMap(({ row, r }, i) => (r.note ? [{ row, entity: made[i]!.id, body: r.note }] : [])));
    const result = { created: made.filter((m, i) => m.created && made.findIndex((o) => o.id === m.id) === i).length, updated: 0, skipped: rows.length - items.length };
    result.updated = items.length - result.created;
    const counts = { ...imp.counts };
    for (const [k, n] of Object.entries(result)) counts[k] = (counts[k] ?? 0) + n;
    counts.rows = (counts.rows ?? 0) + rows.length;
    await tx`update crm_import set counts = ${tx.json(counts)} where id = ${id}`;
    return { ...result, problems: problems.sort((a, b) => a.row - b.row) };
  });
}

export interface Item {
  row: number;
  r: ParsedRow;
  /** The entry the row is about, when it is there already. */
  entity: string | null;
  seed: string;
}

/** What each usable row of a batch is about, with what the person decided about the doubtful ones. */
export async function planRows(
  tx: Tx,
  sp: Spec,
  parsed: readonly ParsedRow[],
  batch: { id: string; offset: number; decisions: Record<string, string> },
  problems: BatchResult['problems'],
): Promise<Item[]> {
  const resolved = await resolveRows(tx, sp, parsed);
  const chosen = Object.values(batch.decisions).filter((d) => d !== 'new' && d !== 'skip');
  const visible = new Set((await tx<{ id: string }[]>`select id from entity where id = any(${chosen}::text[])`).map((r) => r.id));
  return parsed.flatMap((r, i) => {
    const row = batch.offset + i;
    const decision = batch.decisions[String(row)];
    r.problems.forEach((message) => problems.push({ row, message }));
    if (decision === 'skip' || !usable(r)) return [];
    if (resolved[i]!.conflict && (!decision || decision === 'new')) {
      problems.push({ row, message: 'Identifiers disagree. Choose an existing entry or correct the row.' });
      return [];
    }
    if (decision && decision !== 'new' && !visible.has(decision)) throw badRequest(`decisions.${row}: no such entry`);
    const entity = decision === 'new' ? null : (decision ?? resolved[i]!.match?.entity ?? null);
    return [{ row, r, entity, seed: decision === 'new' ? `import|${batch.id}|${row}` : rowSeed(sp, r, batch.id, row) }];
  });
}

/** Writes the entries of a batch, their facts, and what they link to. `onLinked` gets the linked entries it made. */
export async function writeRows(
  db: Db,
  writer: Writer,
  place: Place,
  sp: Spec,
  items: readonly Item[],
  onLinked: (made: { id: string; kind: string; label: string | null }[]) => Promise<void> = async () => {},
  replace = false,
): Promise<MadeEntry[]> {
  const made = await makeEntries(db, writer, place, items.map(({ r, entity, seed }) => ({ kind: sp.kind, name: r.name, keys: r.keys, facts: r.facts, entity, seed })), replace);
  const links = items.flatMap(({ r }, i) => r.links.map((l) => ({ row: made[i]!.id, ...l })));
  if (links.length === 0) return made;
  const linked = await db.withView(place.view, (tx) => findLinked(tx, links));
  const ends = await makeEntries(db, writer, place, links.map((l, i) => ({ kind: l.kind, name: l.name, keys: l.keys, entity: linked[i]!, seed: nameSeed(l.kind, l.name) })));
  await onLinked(links.flatMap((l, i) => (ends[i]!.created ? [{ id: ends[i]!.id, kind: l.kind, label: l.name }] : [])));
  const stated = links.map((l, i) => {
    const [subject, object] = l.from ? [ends[i]!.id, l.row] : [l.row, ends[i]!.id];
    return { subject: { id: subject }, predicate: l.predicate, object: { id: object }, value: Object.keys(l.props).length ? l.props : null, source_ref: place.linkRef };
  });
  const known = await db.withView(place.view, async (tx) => {
    const facts = await foldFacts(tx, { roots: [...new Set(stated.map((c) => c.subject.id))], dir: 'out', edgesOnly: true, predicates: [...new Set(stated.map((c) => c.predicate))] });
    return new Set(facts.map((f) => `${f.root} ${f.predicate} ${f.other}`));
  });
  const claims = stated.filter((c) => !known.has(`${c.subject.id} ${c.predicate} ${c.object.id}`));
  for (let i = 0; i < claims.length; i += 1000) await writer.write({ layer: place.layer, claims: claims.slice(i, i + 1000) }, place.actor);
  return made;
}

/** The entry each link points at. A company in a person's row has no key as often as not, so an exact and only name will do. */
async function findLinked(tx: Tx, links: readonly LinkCell[]): Promise<(string | null)[]> {
  const byKey = await inspectKeys(tx, links);
  const byName = await findByName(tx, links.map((l) => ({ kind: l.kind, name: l.keys.length ? '' : l.name! })));
  return links.map((_, i) => byKey[i]!.id ?? (byName[i]!.length === 1 ? byName[i]![0]! : null));
}

/** Notes what an import changed on something that was there before it. Sending a batch twice keeps the first `before`. */
async function logChanges(tx: Tx, s: Space, importId: string, changes: { subject: string; before: unknown; after: unknown }[]) {
  await tx`
    insert into crm_import_change (layer_id, import_id, subject, before, after)
    select ${s.layer}, ${importId}, x.subject, x.before, x.after
    from jsonb_to_recordset(${tx.json(changes as never)}::jsonb) as x(subject text, before jsonb, after jsonb)
    on conflict (import_id, subject) do update set after = excluded.after`;
}

/** What a cell leaves behind: the file's when overwriting, else only where there was nothing. */
const fill = <T>(cx: Context, was: T | null, cell: T | null) => (cx.spec.options.overwrite ? (cell ?? was) : (was ?? cell));

async function importOwners(tx: Tx, cx: Context, importId: string, rows: { id: string; owner: string | null }[]) {
  const { s } = cx;
  const had = await tx<{ entity_id: string; owner: string | null }[]>`
    select entity_id, owner from crm_record where layer_id = ${s.layer} and entity_id = any(${rows.map((r) => r.id)}::text[])`;
  const now = new Map(had.map((r) => [r.entity_id, r.owner]));
  for (const r of rows) now.set(r.id, fill(cx, now.get(r.id) ?? null, r.owner));
  const changes = had.filter((r) => now.get(r.entity_id) !== r.owner).map((r) => ({ subject: r.entity_id, before: { owner: r.owner }, after: { owner: now.get(r.entity_id) } }));
  if (changes.length === 0) return;
  await tx`
    update crm_record r set owner = x.after->>'owner' from jsonb_to_recordset(${tx.json(changes as never)}::jsonb) as x(subject text, after jsonb)
    where r.layer_id = ${s.layer} and r.entity_id = x.subject`;
  await logChanges(tx, s, importId, changes);
}

interface CardState {
  stage_id: string | null;
  value: number | null;
  owner: string | null;
}

/** One card per entry and pipeline: an entry already on the pipeline keeps its card. Returns row → card. */
async function importCards(tx: Tx, cx: Context, importId: string, rows: { row: number; entity: string; r: ParsedRow }[]): Promise<Map<number, string>> {
  const { s, pipeline } = cx;
  const existing = await tx<{ id: string; entity_id: string; stage_id: string; stage_since: Date; value: string | null; owner: string | null }[]>`
    select distinct on (entity_id) id, entity_id, stage_id, stage_since, value, owner from crm_card
    where layer_id = ${s.layer} and pipeline_id = ${pipeline!.id} and entity_id = any(${rows.map((r) => r.entity)}::text[]) order by entity_id, created_at desc`;
  const [edge] = await tx<{ hi: number }[]>`select coalesce(max(position), 0) as hi from crm_card where pipeline_id = ${pipeline!.id}`;
  const before = new Map(existing.map((c) => [c.id, { stage_id: c.stage_id, value: c.value === null ? null : Number(c.value), owner: c.owner }]));
  const cardOf = new Map(existing.map((c) => [c.entity_id, { id: c.id, entity_id: c.entity_id, ...(before.get(c.id)! as CardState) }]));
  const out = new Map<number, string>();
  for (const { row, entity, r } of rows) {
    const card = cardOf.get(entity) ?? { id: newId(), entity_id: entity, stage_id: null, value: null, owner: null };
    cardOf.set(entity, { ...card, stage_id: fill(cx, card.stage_id, r.stage), value: fill(cx, card.value, r.value), owner: fill(cx, card.owner, r.owner) });
    out.set(row, card.id);
  }
  const fresh = [...cardOf.values()].filter((c) => !before.has(c.id)).map((c, i) => ({ ...c, stage_id: c.stage_id ?? pipeline!.stages[0]!.id, position: edge!.hi + i + 1 }));
  if (fresh.length) {
    await tx`
      insert into crm_card (id, layer_id, pipeline_id, stage_id, entity_id, value, owner, position, import_id, created_by)
      select x.id, ${s.layer}, ${pipeline!.id}, x.stage_id, x.entity_id, x.value, x.owner, x.position, ${importId}, ${s.account}
      from jsonb_to_recordset(${tx.json(fresh as never)}::jsonb) as x(id text, stage_id text, entity_id text, value numeric, owner text, position double precision)`;
  }
  const changes = existing.flatMap((c) => {
    const [was, { stage_id, value, owner }] = [before.get(c.id)!, cardOf.get(c.entity_id)!];
    if (was.stage_id === stage_id && was.value === value && was.owner === owner) return [];
    return [{ subject: c.id, before: { ...was, stage_since: c.stage_since }, after: { stage_id, value, owner } }];
  });
  if (changes.length) {
    await tx`
      update crm_card c set stage_id = x.after->>'stage_id', value = (x.after->>'value')::numeric, owner = x.after->>'owner',
        stage_since = case when c.stage_id = x.after->>'stage_id' then c.stage_since else now() end
      from jsonb_to_recordset(${tx.json(changes as never)}::jsonb) as x(subject text, after jsonb)
      where c.layer_id = ${s.layer} and c.id = x.subject`;
    await logChanges(tx, s, importId, changes);
  }
  return out;
}

/** Puts back what the import changed on cards and entries, except what someone has changed since. */
async function putBack(tx: Tx, s: Space, importId: string) {
  await tx`
    update crm_card c set
      stage_id = case when moved then x.before->>'stage_id' else c.stage_id end,
      stage_since = case when moved then (x.before->>'stage_since')::timestamptz else c.stage_since end,
      value = case when c.value is not distinct from (x.after->>'value')::numeric then (x.before->>'value')::numeric else c.value end,
      owner = case when c.owner is not distinct from x.after->>'owner' then x.before->>'owner' else c.owner end
    from (
      select i.*, i.before->>'stage_id' <> i.after->>'stage_id' and k.stage_id = i.after->>'stage_id'
        and exists (select 1 from crm_stage st where st.id = i.before->>'stage_id') as moved
      from crm_import_change i join crm_card k on k.id = i.subject
      where i.layer_id = ${s.layer} and i.import_id = ${importId}
    ) x where c.layer_id = ${s.layer} and c.id = x.subject`;
  await tx`
    update crm_record r set owner = x.before->>'owner' from crm_import_change x
    where x.layer_id = ${s.layer} and x.import_id = ${importId} and r.layer_id = ${s.layer} and r.entity_id = x.subject and r.owner is not distinct from x.after->>'owner'`;
  await tx`delete from crm_import_change where layer_id = ${s.layer} and import_id = ${importId}`;
}

async function importValues(
  tx: Tx,
  cx: Context,
  importId: string,
  rows: { row: number; entity: string; card: string | null; r: ParsedRow }[],
  problems: BatchResult['problems'],
): Promise<void> {
  const { s, spec: sp } = cx;
  // Two batches may add the same new option at once: lock the fields, then read their options again.
  const used = [...new Set(sp.mapping.flatMap((m) => (m?.to === 'field' ? [m.field] : [])))];
  if (used.length === 0) return;
  await tx`select 1 from crm_field where id = any(${used}::text[]) order by id for update`;
  const fields = new Map((await loadFields(tx, s)).map((f) => [f.id, f]));
  const grown = new Set<Field>();
  const addOption = (f: Field, text: string) => {
    const option = { id: newId(), label: text.slice(0, 100), color: 'slate' };
    f.options.push(option);
    grown.add(f);
    return option.id;
  };
  const entries = await entriesByName(tx, cx, rows.map((x) => x.r));
  const changes = new Map<string, ValueChange>();
  for (const { row, entity, card, r } of rows) {
    for (const v of r.values) {
      const m = sp.mapping[v.target]!;
      if (m.to !== 'field') continue;
      const field = fields.get(m.field)!;
      if (field.options.length >= 500 && (field.type === 'select' || field.type === 'multi_select')) {
        problems.push({ row, message: `${field.name}: has too many different options` });
        continue;
      }
      const read = parseValue(field, v.raw, { people: cx.people, entries, dateOrder: sp.options.date_order, currency: cx.currency, addOption });
      if (!read.ok) problems.push({ row, message: read.error });
      else if (read.value !== null) {
        const subject = field.pipeline_id ? card! : entity;
        changes.set(`${field.id} ${subject}`, { field, subject, value: read.value });
      }
    }
  }
  for (const f of grown) await tx`update crm_field set options = ${tx.json(f.options as never)} where id = ${f.id}`;
  let list = [...changes.values()];
  if (!sp.options.overwrite && list.length) {
    const keys = list.map((c) => ({ f: c.field.id, s: c.subject }));
    const have = await tx<{ k: string }[]>`
      select v.field_id || ' ' || v.subject as k from jsonb_to_recordset(${tx.json(keys)}::jsonb) as x(f text, s text)
      join crm_value v on v.field_id = x.f and v.subject = x.s`;
    const taken = new Set(have.map((h) => h.k));
    list = list.filter((c) => !taken.has(`${c.field.id} ${c.subject}`));
  }
  await saveValues(tx, s, list, importId);
}

async function importNotes(tx: Tx, s: Space, importId: string, notes: { row: number; entity: string; body: string }[]): Promise<void> {
  if (notes.length === 0) return;
  // The id comes from the import and the row, so sending a batch twice adds each note once.
  const rows = notes.map((n) => ({ id: noteId(importId, n.row), entity_id: n.entity, body: n.body }));
  await tx`
    insert into crm_note (id, layer_id, body, author, import_id, happened_at)
    select x.id, ${s.layer}, x.body, ${s.account}, ${importId}, date_trunc('milliseconds', now())
    from jsonb_to_recordset(${tx.json(rows)}::jsonb) as x(id text, body text) on conflict (id) do nothing`;
  await tx`
    insert into crm_note_entry (layer_id, note_id, entity_id)
    select ${s.layer}, x.id, x.entity_id from jsonb_to_recordset(${tx.json(rows)}::jsonb) as x(id text, entity_id text) on conflict do nothing`;
}

const noteId = (importId: string, row: number) => `${importId.slice(0, 11)}${row.toString(32).padStart(5, '0').replace(/[01]/g, (d) => (d === '0' ? 'y' : 'z')).replace(/[89]/g, (d) => (d === '8' ? 'w' : 'x'))}`;

export async function finishImport(tx: Tx, s: Space, id: string): Promise<ImportInfo> {
  const imp = await loadImport(tx, s, id, true);
  if (imp.status === 'open') await tx`update crm_import set status = 'done', finished_at = now() where id = ${id}`;
  return present(await loadImport(tx, s, id));
}

/**
 * Takes back what the import did: entries it added (and created), cards, notes and fields it made,
 * and values it set that nobody has changed since. An entry someone has since written a note, task or
 * card about stays, without the imported values.
 */
export async function undoImport(tx: Tx, s: Space, id: string): Promise<ImportInfo & { kept: number }> {
  const imp = await loadImport(tx, s, id, true);
  if (imp.created_by !== s.account && !s.canManage) throw forbidden('only the person who ran an import, or a steward, may undo it');
  if (imp.status === 'undone') throw conflict('this import is already undone');
  await putBack(tx, s, id);
  await tx`delete from crm_note where layer_id = ${s.layer} and import_id = ${id}`;
  await tx`delete from crm_value where layer_id = ${s.layer} and import_id = ${id} and prev is null`;
  await tx`update crm_value set value = prev, prev = null, import_id = null where layer_id = ${s.layer} and import_id = ${id}`;
  const cards = await tx<{ id: string }[]>`
    delete from crm_card c where c.layer_id = ${s.layer} and c.import_id = ${id}
      and not exists (select 1 from crm_value v where v.layer_id = c.layer_id and v.subject = c.id) returning c.id`;
  await tx`delete from crm_event where layer_id = ${s.layer} and card_id = any(${cards.map((c) => c.id)}::text[])`;
  const busy = tx`
    exists (select 1 from crm_card c where c.layer_id = r.layer_id and c.entity_id = r.entity_id)
    or exists (select 1 from crm_note_entry x where x.layer_id = r.layer_id and x.entity_id = r.entity_id)
    or exists (select 1 from crm_task_entry x where x.layer_id = r.layer_id and x.entity_id = r.entity_id)
    or exists (select 1 from crm_tie t where t.layer_id = r.layer_id and t.entity_id = r.entity_id)
    or exists (select 1 from crm_value v where v.layer_id = r.layer_id and v.subject = r.entity_id)
    or exists (select 1 from crm_link l where l.layer_id = r.layer_id and l.entity_id = r.entity_id)`;
  const drop = await tx<{ entity_id: string }[]>`
    select r.entity_id from crm_record r where r.layer_id = ${s.layer} and r.import_id = ${id} and not (${busy})`;
  const [stay] = await tx<{ n: number }[]>`select count(*)::int as n from crm_record r where r.layer_id = ${s.layer} and r.import_id = ${id} and (${busy})`;
  await removeEntries(tx, s, drop.map((d) => d.entity_id));
  await tx`update crm_record set import_id = null where layer_id = ${s.layer} and import_id = ${id}`;
  await tx`delete from crm_field f where f.layer_id = ${s.layer} and f.import_id = ${id} and not exists (select 1 from crm_value v where v.field_id = f.id)`;
  await tx`update crm_import set status = 'undone', finished_at = now() where id = ${id}`;
  await logEvents(tx, s, [{ verb: 'import_undone', data: { import: id, filename: imp.filename } }]);
  return { ...present(await loadImport(tx, s, id)), kept: stay!.n };
}
