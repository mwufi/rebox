/** Turning what an owner types about a kind or a field into the vocabulary the server keeps. Pure. */
import type { Format, Predicate } from '../api';
import { labelOf } from './facts';

export type FieldType = 'text' | 'options' | 'many' | 'number' | Format | 'date' | 'bool' | 'url' | 'link';

export const FIELD_TYPES: { value: FieldType; label: string }[] = [
  { value: 'text', label: 'Text' },
  { value: 'options', label: 'One of a list' },
  { value: 'many', label: 'Several of a list' },
  { value: 'number', label: 'Number' },
  { value: 'currency', label: 'Money' },
  { value: 'percent', label: 'Percentage' },
  { value: 'rating', label: 'Rating, one to five stars' },
  { value: 'date', label: 'Date' },
  { value: 'bool', label: 'Yes or no' },
  { value: 'url', label: 'Web address' },
  { value: 'email', label: 'Email address' },
  { value: 'phone', label: 'Phone number' },
  { value: 'link', label: 'Link to another entry' },
];

const FORMATS: Record<Format, 'number' | 'text'> = { currency: 'number', percent: 'number', rating: 'number', email: 'text', phone: 'text' };
const isFormat = (t: FieldType): t is Format => t in FORMATS;
export const hasOptions = (t: FieldType) => t === 'options' || t === 'many';

/** What a new field can hold on a server that knows these formats. */
export const fieldTypes = (formats: readonly Format[] = []) => FIELD_TYPES.filter(({ value }) => !isFormat(value) || formats.includes(value));

export function fieldType(p: Predicate): FieldType {
  if (p.object_kind) return 'link';
  if (p.meta.options) return p.cardinality === 'many' ? 'many' : 'options';
  if (p.meta.format) return p.meta.format;
  const t = p.meta.value_type;
  return t === 'int' || t === 'number' ? 'number' : t === 'date' || t === 'bool' || t === 'url' ? t : 'text';
}

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** `sci_fi_2`: lower case, starting with a letter, and not taken. */
export function idFor(label: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const words = plain(label).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  const id = /^[a-z]/.test(words) ? words : `field${words && `_${words}`}`;
  let n = 1;
  while (used.has(n === 1 ? id : `${id}_${n}`)) n++;
  return n === 1 ? id : `${id}_${n}`;
}

/** A kind's id is letters only, because entry ids are built from it. */
export function kindIdFor(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const id = plain(name).replace(/[^a-z]/g, '').slice(0, 30) || 'kind';
  let out = id;
  for (let n = 1; used.has(out); n++) out = id + n.toString(26).replace(/./g, (d) => String.fromCharCode(97 + parseInt(d, 26)));
  return out;
}

function holding(type: FieldType, options: string[], currency = 'USD'): Predicate['meta'] {
  if (type === 'link') return {};
  if (type === 'options' || type === 'many') return { value_type: 'text', options };
  if (isFormat(type)) return { value_type: FORMATS[type], format: type, ...(type === 'currency' ? { currency } : {}) };
  return { value_type: type };
}

/** A field that is already on another kind, under the same name and holding the same thing, is shared with it. */
export function newField({ kind, label, type, options, to, currency, inverse }: { kind: string; label: string; type: FieldType; options: string[]; to: string; currency?: string; inverse?: string }, preds: Predicate[]): Predicate {
  const byId = new Map(preds.map((p) => [p.id, p]));
  const object = type === 'link' ? to : null;
  const twin = preds.find(
    (p) =>
      labelOf(p.id, byId).toLowerCase() === label.toLowerCase() &&
      !p.meta.hidden &&
      !p.meta.private &&
      fieldType(p) === type &&
      p.object_kind === object &&
      (!hasOptions(type) || p.meta.options!.join('\n') === options.join('\n')) &&
      (type !== 'currency' || p.meta.currency === currency),
  );
  if (twin) return { ...twin, subject_kinds: [...new Set([...twin.subject_kinds, kind])] };
  return {
    id: idFor(label, byId.keys()),
    subject_kinds: [kind],
    object_kind: object,
    cardinality: type === 'link' || type === 'many' ? 'many' : 'one',
    meta: { label, filterable: true, ...holding(type, options, currency), ...(type === 'link' && inverse ? { inverse } : {}) },
  };
}
