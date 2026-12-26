import type { Db, Tx } from './db.js';
import { NO_VIEW } from './db.js';
import type { NormalizerName } from './normalize.js';

export type ValueType = 'text' | 'url' | 'date' | 'int' | 'number' | 'bool' | 'json';

/** How a value reads, beyond its type. The first three are numbers, the others text. */
export const FORMATS = ['percent', 'rating', 'currency', 'email', 'phone'] as const;
export type Format = (typeof FORMATS)[number];

export interface PredicateMeta {
  label?: string;
  /** A link's label on the entry it points at: "Cited by". */
  inverse?: string;
  value_type?: ValueType;
  identity?: boolean;
  normalize?: NormalizerName;
  filterable?: boolean;
  private?: boolean;
  props?: Record<string, string>;
  format?: Format;
  /** With `format: currency`: the one every amount is in. */
  currency?: string;
  /** The values it can have, when it is one of a list. */
  options?: string[];
  /** Kept, and no longer shown or offered. */
  hidden?: boolean;
  /** Shown on an entry's timeline when it has a date. */
  timeline?: boolean;
}

export interface KindName {
  one: string;
  many: string;
  hidden?: true;
}

export interface Predicate {
  id: string;
  subject_kinds: string[];
  object_kind: string | null;
  cardinality: 'one' | 'many';
  meta: PredicateMeta;
}

export interface Vocab {
  predicates: ReadonlyMap<string, Predicate>;
  /** Every entity kind the vocabulary mentions, in the order they were added. */
  kinds: ReadonlySet<string>;
  /** What a kind is called where that is not its id. */
  names: ReadonlyMap<string, KindName>;
}

export const isEdge = (p: Predicate): boolean => p.object_kind !== null;

/** A list (CONTRACTS §16) can be named and described whatever vocabulary the server defines. */
const LIST_PREDICATES = ['name', 'description'];

const TTL_MS = 30_000;

export interface VocabCache {
  get(): Promise<Vocab>;
  invalidate(): void;
}

/** The vocabulary as this transaction sees it, and the predicates as they are stored. */
export async function readVocab(tx: Tx): Promise<{ vocab: Vocab; rows: Predicate[] }> {
  const rows = await tx<Predicate[]>`select id, subject_kinds, object_kind, cardinality, meta from predicate order by id`;
  const named = await tx<{ id: string; one: string; many: string; hidden: boolean }[]>`select id, one, many, hidden from kind order by id`;
  const predicates = new Map<string, Predicate>();
  const kinds = new Set<string>(rows.find((r) => r.id === 'name')?.subject_kinds);
  for (const r of rows) {
    const p: Predicate = { ...r, meta: r.meta ?? {} };
    if (LIST_PREDICATES.includes(p.id) && !p.subject_kinds.includes('list')) p.subject_kinds = [...p.subject_kinds, 'list'];
    predicates.set(p.id, p);
    p.subject_kinds.forEach((k) => kinds.add(k));
    if (p.object_kind) kinds.add(p.object_kind);
  }
  const names = new Map(named.map(({ id, one, many, hidden }) => [id, { one, many, ...(hidden ? { hidden } : {}) } as KindName]));
  return { vocab: { predicates, kinds, names }, rows };
}

export function createVocabCache(db: Db): VocabCache {
  let cache: { at: number; vocab: Promise<Vocab> } | null = null;

  const load = async (): Promise<Vocab> => (await db.withView(NO_VIEW, readVocab)).vocab;

  return {
    get() {
      if (cache && Date.now() - cache.at < TTL_MS) return cache.vocab;
      const entry = { at: Date.now(), vocab: load() };
      cache = entry;
      entry.vocab.catch(() => {
        if (cache === entry) cache = null;
      });
      return entry.vocab;
    },
    invalidate() {
      cache = null;
    },
  };
}
