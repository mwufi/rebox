/** Custom field values: reading what a person typed (or a CSV cell holds) into the stored form. */
import type { Tx } from '../db.js';
import { canonicalIds } from '../entities.js';
import { badRequest } from '../errors.js';
import type { PredicateMeta } from '../vocab.js';
import type { Space } from './access.js';
import { oneLine } from './util.js';

export const FIELD_TYPES = [
  'text', 'number', 'currency', 'percent', 'rating', 'date', 'checkbox', 'select', 'multi_select', 'member', 'entry', 'entries', 'url', 'email', 'phone',
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export const isNumeric = (t: FieldType) => t === 'number' || t === 'currency' || t === 'percent' || t === 'rating';
export const holdsEntries = (t: FieldType) => t === 'entry' || t === 'entries';
export const MAX_RATING = 5;
const MAX_ENTRIES = 500;
export const COLORS = ['slate', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'violet', 'pink'] as const;

export interface Option {
  id: string;
  label: string;
  color: string;
}

export interface Field {
  id: string;
  kind: string | null;
  pipeline_id: string | null;
  name: string;
  type: FieldType;
  options: Option[];
  /** `entry` and `entries` only: the kind they are limited to, and what the field is called on their side. */
  target_kind: string | null;
  inverse_name: string | null;
  position: number;
}

/** The entries a value holds, whichever of the two types it has. */
export const entriesIn = (value: unknown): string[] => (Array.isArray(value) ? (value as string[]) : typeof value === 'string' ? [value] : []);

export type DateOrder = 'mdy' | 'dmy';
export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };
const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const bad = (error: string): Parsed<never> => ({ ok: false, error });

const MAGNITUDE: Record<string, number> = { k: 1e3, m: 1e6, mm: 1e6, b: 1e9, bn: 1e9 };

/** "$1,250.50", "1.2M", "(300)", "12%" as numbers. */
export function parseNumber(raw: string): number | null {
  const s = raw.trim().replace(/^\((.*)\)$/, '-$1').replace(/^(-?)\s*(?:[A-Z]{2,3}\s*)?[$€£¥₹]?\s*(-?)/i, '$1$2').replace(/\s*(?:[A-Z]{3}|%|[$€£¥₹])$/, '');
  const m = /^(-?)(\d{1,3}(?:[, ]\d{3})+|\d+)?(\.\d+)?\s*(k|mm?|bn?)?$/i.exec(s);
  if (!m || (m[2] === undefined && m[3] === undefined)) return null;
  const n = Number(`${m[2]?.replace(/[, ]/g, '') ?? '0'}${m[3] ?? ''}`) * (m[4] ? MAGNITUDE[m[4].toLowerCase()]! : 1);
  if (!Number.isFinite(n)) return null;
  const rounded = Number(n.toPrecision(15));
  return m[1] ? -rounded : rounded;
}

const symbolOf = (currency: string) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).formatToParts(0).find((p) => p.type === 'currency')!.value;

/** Whether an amount says it is in another currency: "€3M", "3M EUR" or "CA$3M" where USD is kept. */
export function inOtherCurrency(raw: string, currency: string): boolean {
  const sign = /[$€£¥₹]/.exec(raw)?.[0];
  const code = (/^[\s(-]*([A-Z]{3}(?![A-Z])|[A-Z]{2}(?=\$))/i.exec(raw) ?? /([A-Z]{3})[\s)]*$/i.exec(raw))?.[1]?.toUpperCase();
  return (sign !== undefined && !symbolOf(currency).includes(sign)) || (code !== undefined && !currency.startsWith(code));
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function isoDay(y: number, m: number, d: number): string | null {
  const year = y < 100 ? y + (y < 70 ? 2000 : 1900) : y;
  const at = new Date(Date.UTC(year, m - 1, d));
  if (year < 1000 || year > 9999 || at.getUTCMonth() !== m - 1 || at.getUTCDate() !== d) return null;
  return at.toISOString().slice(0, 10);
}

/** ISO dates and timestamps, 3/14/2026 (in `order`), "Mar 14, 2026" and "14 March 2026" as YYYY-MM-DD. */
export function parseDate(raw: string, order: DateOrder = 'mdy'): string | null {
  const s = raw.trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/.exec(s);
  if (m) return isoDay(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:[ ,].*)?$/.exec(s);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return order === 'mdy' ? isoDay(Number(m[3]), a, b) : isoDay(Number(m[3]), b, a);
  }
  m = /^([a-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})/i.exec(s);
  if (m) return monthDay(m[1]!, m[2]!, m[3]!);
  m = /^(\d{1,2})(?:st|nd|rd|th)?[ -]([a-z]{3,9})\.?,?[ -](\d{4})/i.exec(s);
  if (m) return monthDay(m[2]!, m[1]!, m[3]!);
  return null;
}

function monthDay(month: string, day: string, year: string): string | null {
  const i = MONTHS.indexOf(month.slice(0, 3).toLowerCase());
  return i < 0 ? null : isoDay(Number(year), i + 1, Number(day));
}

const TRUE = new Set(['true', 'yes', 'y', '1', 'x', '✓', 'checked']);
const FALSE = new Set(['false', 'no', 'n', '0', '', 'unchecked']);

export interface ParseContext {
  /** Accounts that may own things in this space, by lowercase id and name. */
  people?: ReadonlyMap<string, string>;
  dateOrder?: DateOrder;
  /** The space's currency: an amount in another one is an error, since nothing here converts it. */
  currency?: string;
  /** Entries that can be meant by name, as `entryKey(kind, name)` → id. */
  entries?: ReadonlyMap<string, string>;
  /** Called for a select label that is not an option yet; without it an unknown label is an error. */
  addOption?: (field: Field, label: string) => string;
}

export const entryKey = (kind: string, name: string) => `${kind} ${oneLine(name).toLowerCase()}`;

const findOption = (f: Field, v: string) => f.options.find((o) => o.id === v) ?? f.options.find((o) => o.label.toLowerCase() === oneLine(v).toLowerCase());

/** A value for `field` from JSON or text; null means "clear it". */
export function parseValue(field: Field, raw: unknown, ctx: ParseContext = {}): Parsed<unknown> {
  if (raw === null || raw === undefined || raw === '') return ok(null);
  if (typeof raw === 'string' && oneLine(raw) === '') return ok(null);
  switch (field.type) {
    case 'number':
    case 'percent':
    case 'currency': {
      if (field.type === 'currency' && ctx.currency && typeof raw === 'string' && inOtherCurrency(raw, ctx.currency)) return bad(`${field.name}: ${show(raw)} is not in ${ctx.currency}`);
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? parseNumber(raw) : null;
      return n !== null && Number.isFinite(n) ? ok(n) : bad(`${field.name}: ${show(raw)} is not a number`);
    }
    case 'rating': {
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? readRating(raw) : null;
      return n !== null && Number.isInteger(n) && n >= 1 && n <= MAX_RATING ? ok(n) : bad(`${field.name}: ${show(raw)} is not a rating from 1 to ${MAX_RATING}`);
    }
    case 'checkbox': {
      if (typeof raw === 'boolean') return ok(raw);
      const s = String(raw).trim().toLowerCase();
      return TRUE.has(s) ? ok(true) : FALSE.has(s) ? ok(false) : bad(`${field.name}: ${show(raw)} is not yes or no`);
    }
    case 'date': {
      const d = typeof raw === 'string' ? parseDate(raw, ctx.dateOrder) : null;
      return d ? ok(d) : bad(`${field.name}: ${show(raw)} is not a date`);
    }
    case 'select': {
      if (typeof raw !== 'string') return bad(`${field.name}: must be one option`);
      const o = findOption(field, raw);
      if (o) return ok(o.id);
      return ctx.addOption ? ok(ctx.addOption(field, oneLine(raw))) : bad(`${field.name}: ${show(raw)} is not an option`);
    }
    case 'multi_select': {
      const parts = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[;,|]/) : [];
      const ids: string[] = [];
      for (const part of parts) {
        if (typeof part !== 'string') return bad(`${field.name}: must be a list of options`);
        if (!oneLine(part)) continue;
        const o = findOption(field, part);
        if (o) ids.push(o.id);
        else if (ctx.addOption) ids.push(ctx.addOption(field, oneLine(part)));
        else return bad(`${field.name}: ${show(part)} is not an option`);
      }
      return ok(ids.length ? [...new Set(ids)] : null);
    }
    case 'member': {
      const id = typeof raw === 'string' ? ctx.people?.get(raw.trim().toLowerCase()) : undefined;
      return id ? ok(id) : bad(`${field.name}: ${show(raw)} is not someone in this space`);
    }
    case 'entry':
      return typeof raw === 'string' ? parseEntry(field, raw, ctx) : bad(`${field.name}: must be an entry`);
    case 'entries': {
      const parts = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(';') : null;
      if (!parts || parts.length > MAX_ENTRIES) return bad(`${field.name}: must be a list of up to ${MAX_ENTRIES} entries`);
      const ids: string[] = [];
      for (const part of parts) {
        if (typeof part !== 'string') return bad(`${field.name}: must be a list of entries`);
        if (!part.trim()) continue;
        const entry = parseEntry(field, part, ctx);
        if (!entry.ok) return entry;
        ids.push(entry.value);
      }
      return ok(ids.length ? [...new Set(ids)] : null);
    }
    case 'email': {
      const s = typeof raw === 'string' ? raw.trim().replace(/^mailto:/i, '').toLowerCase() : '';
      return s.length <= 254 && /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;.]+$/.test(s) ? ok(s) : bad(`${field.name}: ${show(raw)} is not an email address`);
    }
    case 'phone': {
      const s = typeof raw === 'string' ? oneLine(raw).replace(/^tel:/i, '') : typeof raw === 'number' ? String(raw) : '';
      const digits = s.replace(/\D/g, '').length;
      return digits >= 5 && digits <= 20 && /^\+?[\d\s().\-/]+(?:(?:,|;|x|ext\.?|extension)\s*\d+)?$/i.test(s) ? ok(s) : bad(`${field.name}: ${show(raw)} is not a phone number`);
    }
    case 'url': {
      const s = typeof raw === 'string' ? raw.trim() : '';
      const url = /^https?:\/\//i.test(s) ? s : `https://${s}`;
      return s && s.length <= 2000 && !/\s/.test(s) && s.includes('.') && URL.canParse(url) ? ok(url) : bad(`${field.name}: ${show(raw)} is not a web address`);
    }
    case 'text': {
      const s = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : null;
      if (s === null) return bad(`${field.name}: must be text`);
      return s.length <= 10_000 ? ok(s) : bad(`${field.name}: is longer than 10,000 characters`);
    }
  }
}

/** A public field's value in the stored form of its format. */
export const parseFormat = (meta: PredicateMeta, name: string, raw: unknown): Parsed<unknown> =>
  parseValue({ id: '', kind: null, pipeline_id: null, name, type: meta.format!, options: [], target_kind: null, inverse_name: null, position: 0 }, raw, { currency: meta.currency });

/** An entry by its id, or by name where `ctx.entries` knows it. */
function parseEntry(field: Field, raw: string, ctx: ParseContext): Parsed<string> {
  const s = raw.trim();
  const id = /^(rbx|local):[a-z]+:[a-z0-9-]+$/.test(s) ? s : field.target_kind && ctx.entries?.get(entryKey(field.target_kind, s));
  if (!id) return bad(ctx.entries ? `${field.name}: ${show(raw)} is not the name of exactly one entry` : `${field.name}: must be an entry`);
  if (field.target_kind && id.split(':')[1] !== field.target_kind) return bad(`${field.name}: takes a ${field.target_kind}`);
  return ok(id);
}

/** "4", "4/5" and "★★★★☆". */
function readRating(raw: string): number | null {
  const stars = /^(★+)☆*$/.exec(raw.trim())?.[1];
  const n = /^(\d+)(?:\s*\/\s*5)?$/.exec(raw.trim())?.[1];
  return stars ? stars.length : n ? Number(n) : null;
}

const show = (v: unknown) => JSON.stringify(typeof v === 'string' && v.length > 40 ? `${v.slice(0, 40)}…` : v);

export interface ValueChange {
  field: Field;
  subject: string;
  value: unknown;
}

/** Values hold the entry something was merged into, and only what this space can see or already held. */
async function withCanonicalEntries<T extends ValueChange & { before: unknown }>(tx: Tx, changes: T[]): Promise<T[]> {
  const held = changes.flatMap((c) => (holdsEntries(c.field.type) ? entriesIn(c.value) : []));
  if (held.length === 0) return changes;
  const canon = await canonicalIds(tx, held);
  return changes.map((c) => {
    if (c.value === null || !holdsEntries(c.field.type)) return c;
    const ids = entriesIn(c.value).map((id) => {
      const found = canon.get(id) ?? (entriesIn(c.before).includes(id) ? id : undefined);
      if (!found) throw badRequest(`no such entry ${id}`);
      return found;
    });
    return { ...c, value: c.field.type === 'entry' ? ids[0] : [...new Set(ids)] };
  });
}

/** Stores changed values (null deletes) and returns the ones that differ from what was there. */
export async function saveValues(tx: Tx, s: Space, changes: ValueChange[], importId: string | null = null): Promise<(ValueChange & { before: unknown })[]> {
  if (changes.length === 0) return [];
  const rows = changes.map((c, i) => ({ i, field_id: c.field.id, subject: c.subject, value: c.value }));
  const before = await tx<{ i: number; value: unknown }[]>`
    select x.i, v.value from jsonb_to_recordset(${tx.json(rows as never)}::jsonb) as x(i int, field_id text, subject text)
    join crm_value v on v.field_id = x.field_id and v.subject = x.subject and v.layer_id = ${s.layer}`;
  const was = new Map(before.map((r) => [r.i, r.value]));
  const next = await withCanonicalEntries(tx, changes.map((c, i) => ({ ...c, before: was.get(i) ?? null })));
  const changed = next.filter((c) => JSON.stringify(c.before) !== JSON.stringify(c.value));
  const set = changed.filter((c) => c.value !== null).map((c) => ({ field_id: c.field.id, subject: c.subject, value: c.value, prev: importId ? c.before : null }));
  const cleared = changed.filter((c) => c.value === null).map((c) => ({ field_id: c.field.id, subject: c.subject }));
  if (set.length) {
    await tx`
      insert into crm_value (layer_id, field_id, subject, value, import_id, prev, updated_by)
      select ${s.layer}, x.field_id, x.subject, x.value, ${importId}, nullif(x.prev, 'null'::jsonb), ${s.account}
      from jsonb_to_recordset(${tx.json(set as never)}::jsonb) as x(field_id text, subject text, value jsonb, prev jsonb)
      on conflict (field_id, subject) do update
      set value = excluded.value, import_id = excluded.import_id, prev = excluded.prev, updated_by = excluded.updated_by, updated_at = now()`;
  }
  if (cleared.length) {
    await tx`
      delete from crm_value v using jsonb_to_recordset(${tx.json(cleared as never)}::jsonb) as x(field_id text, subject text)
      where v.layer_id = ${s.layer} and v.field_id = x.field_id and v.subject = x.subject`;
  }
  return changed;
}

export async function loadValues(tx: Tx, s: Space, subjects: string[]): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>(subjects.map((id) => [id, {}]));
  if (subjects.length === 0) return out;
  const rows = await tx<{ subject: string; field_id: string; value: unknown }[]>`
    select subject, field_id, value from crm_value where layer_id = ${s.layer} and subject = any(${subjects}::text[])`;
  for (const r of rows) out.get(r.subject)![r.field_id] = r.value;
  return out;
}

/** Parses `{fieldId: raw}` against the fields that apply; 400 names the first problem. */
export function parseValues(fields: readonly Field[], raw: Record<string, unknown>, subject: string, ctx: ParseContext): ValueChange[] {
  return Object.entries(raw).map(([id, v]) => {
    const field = fields.find((f) => f.id === id);
    if (!field) throw badRequest(`values: no such field ${id}`);
    const r = parseValue(field, v, ctx);
    if (!r.ok) throw badRequest(r.error);
    return { field, subject, value: r.value };
  });
}
