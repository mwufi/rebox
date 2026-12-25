/** Turning what an owner types about a kind or a field into the vocabulary the server keeps. Pure. */
import type { Predicate } from '../api';
import { labelOf } from './facts';

export type FieldType = 'text' | 'options' | 'number' | 'date' | 'bool' | 'url' | 'link';

export const FIELD_TYPES: { value: FieldType; label: string }[] = [
  { value: 'text', label: 'Text' },
  { value: 'options', label: 'One of a list' },
  { value: 'number', label: 'Number' },
  { value: 'date', label: 'Date' },
  { value: 'bool', label: 'Yes or no' },
  { value: 'url', label: 'Web address' },
  { value: 'link', label: 'Link to another entry' },
];

export function fieldType(p: Predicate): FieldType {
  if (p.object_kind) return 'link';
  if (p.meta.options) return 'options';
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

/** A field that is already on another kind, under the same name and holding the same thing, is shared with it. */
export function newField({ kind, label, type, options, to }: { kind: string; label: string; type: FieldType; options: string[]; to: string }, preds: Predicate[]): Predicate {
  const byId = new Map(preds.map((p) => [p.id, p]));
  const object = type === 'link' ? to : null;
  const twin = preds.find(
    (p) =>
      labelOf(p.id, byId).toLowerCase() === label.toLowerCase() &&
      !p.meta.hidden &&
      !p.meta.private &&
      fieldType(p) === type &&
      p.object_kind === object &&
      (type !== 'options' || p.meta.options!.join('\n') === options.join('\n')),
  );
  if (twin) return { ...twin, subject_kinds: [...new Set([...twin.subject_kinds, kind])] };
  return {
    id: idFor(label, byId.keys()),
    subject_kinds: [kind],
    object_kind: object,
    cardinality: type === 'link' ? 'many' : 'one',
    meta: { label, filterable: true, ...(type === 'link' ? {} : { value_type: type === 'options' ? 'text' : type }), ...(type === 'options' ? { options } : {}) },
  };
}
