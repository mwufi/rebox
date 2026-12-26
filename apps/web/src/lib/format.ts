import type { Predicate, ServerCard } from '../api';

/** Year (or year-month when it is not January 1st) of an ISO timestamp. */
export function shortDate(iso: string | null): string | null {
  if (!iso) return null;
  const y = iso.slice(0, 4);
  const md = iso.slice(5, 10);
  if (!md || md === '01-01') return y;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const m = months[Number(iso.slice(5, 7)) - 1];
  return m ? `${m} ${y}` : y;
}

/**
 * Predicates that happen at one moment (a launch, a post, an acquisition, a milestone): they show
 * one date, never a range running on to "now".
 */
export const POINT_IN_TIME: ReadonlySet<string> = new Set(['launched', 'posted', 'attended', 'milestone', 'acquired', 'led', 'took_part_in', 'raised', 'invested_in', 'founded']);

/** The date text for a fact row, and whether it is an open (current) range. */
export function factWhen(f: { predicate: string; valid_from: string | null; valid_to: string | null; value?: unknown }): { text: string; current: boolean } {
  if (POINT_IN_TIME.has(f.predicate)) return { text: shortDate(f.valid_from ?? f.valid_to) ?? '', current: false };
  if (!f.valid_to && (f.value as { status?: string } | null)?.status === 'past') {
    return { text: f.valid_from ? `${shortDate(f.valid_from)} – end unknown` : 'Former', current: false };
  }
  return { text: dateRange(f.valid_from, f.valid_to), current: Boolean(f.valid_from && !f.valid_to) };
}

/** "2019 – 2021", "2019 –", "– 2021", or "" when the fact has no validity. */
export function dateRange(from: string | null, to: string | null): string {
  const a = shortDate(from);
  const b = shortDate(to);
  if (!a && !b) return '';
  if (a && b) return a === b ? a : `${a} – ${b}`;
  return a ? `${a} –` : `– ${b}`;
}

const day = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });

/** "Dec 25, 2026". */
export function dayText(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : day.format(t);
}

/** "techcrunch.com" for a link's label. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Fields whose number is a year, which takes no thousands separator. */
export const YEARLIKE = /year|date|publish|born|died/;

/** A time to the minute or finer, with its zone. It is shown in the reader's own. */
const MOMENT = /^\d{4}-\d\d-\d\dT\d\d:\d\d[\d:.]*(Z|[+-]\d\d:?\d\d)$/;
const moment = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });

export function valueText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map(valueText).join(', ');
  if (typeof v === 'string') return MOMENT.test(v) && !Number.isNaN(Date.parse(v)) ? moment.format(new Date(v)) : v;
  if (typeof v === 'number') return Number.isInteger(v) ? v.toLocaleString('en-US', { useGrouping: v >= 10000 }) : String(v);
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return JSON.stringify(v);
}

/** Edge props ({"title": "CTO"}) as short text. */
export function money(n: number, currency = 'USD'): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n);
  } catch {
    return `${n.toLocaleString('en-US')} ${currency}`;
  }
}

/** Where a contact detail leads. */
export const contactHref = (type: 'email' | 'phone', value: string) => (type === 'email' ? `mailto:${value}` : `tel:${value.replace(/[^+\d]/g, '')}`);

/** A value the way its field says it reads; null when the field says nothing about it. */
export function formatText(meta: Predicate['meta'] | undefined, value: unknown): string | null {
  if (typeof value !== 'number') return null;
  switch (meta?.format) {
    case 'percent':
      return `${value.toLocaleString('en-US', { maximumFractionDigits: 20 })}%`;
    case 'rating':
      return `${value} of 5`;
    case 'currency':
      return money(value, meta.currency);
    default:
      return null;
  }
}

export function edgeProps(v: unknown): string {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return '';
  return Object.entries(v as Record<string, unknown>)
    .filter(([k, x]) => k !== 'episode' && !(k === 'status' && x === 'past') && x !== null && x !== undefined && x !== '')
    .map(([k, x]) => (k === 'title' || k === 'role' || k === 'note' ? valueText(x) : `${k} ${valueText(x)}`))
    .join(' · ');
}

const SOURCE_NAMES: Record<string, string> = {
  wikidata: 'Wikidata',
  hn: 'Hacker News',
  github: 'GitHub',
  x: 'X',
  manual: 'By hand',
  yc: 'Y Combinator',
  producthunt: 'Product Hunt',
  openlibrary: 'Open Library',
  linkedin: 'LinkedIn',
  crm: 'CRM',
};

/** A source as a person would name it. */
export const sourceName = (source: string) => SOURCE_NAMES[source] ?? (source.charAt(0).toUpperCase() + source.slice(1)).replace(/[_-]/g, ' ');

/** The bot behind an id such as `yc-connector-000001`, as a person would name it. */
export function botName(id: string): string {
  const [, source, kind] = /^(.+)-([a-z]+)-\d+$/.exec(id) ?? [];
  return !source ? sourceName(id) : kind === 'external' ? sourceName(source) : `${sourceName(source)} ${kind}`;
}

export const scopeOf = (layer: string) => layer.split('/')[0] ?? 'public';

export function isUrlLike(s: string): boolean {
  return /^https?:\/\//i.test(s);
}

export function hrefFor(predicate: string, value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (isUrlLike(value)) return value;
  switch (predicate) {
    case 'domain':
      return `https://${value}`;
    case 'github':
      return `https://github.com/${value}`;
    case 'x_handle':
      return `https://x.com/${value}`;
    case 'hn_user':
      return `https://news.ycombinator.com/user?id=${encodeURIComponent(value)}`;
    case 'hn_story':
      return /^\d+$/.test(value) ? `https://news.ycombinator.com/item?id=${value}` : null;
    case 'wikidata':
      return /^Q\d+$/.test(value) ? `https://www.wikidata.org/wiki/${value}` : null;
    default:
      return null;
  }
}

export function relativeTime(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export const KINDS = ['person', 'company', 'launch', 'event', 'place'] as const;

const PLURALS: Record<string, string> = { person: 'people', series: 'series' };
export function pluralOf(word: string): string {
  const known = PLURALS[word.toLowerCase()];
  if (known) return /^[A-Z]/.test(word) ? titled(known) : known;
  if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`;
  return word && `${word}${/(s|x|z|ch|sh)$/i.test(word) ? 'es' : 's'}`;
}
/** Lower case inside a sentence, unless the word is an abbreviation. */
const inSentence = (s: string) => (/^.[A-Z]/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));

let kindNames: ServerCard['kind_names'] = {};
/** What the graph on the page calls its kinds. A page shows one graph for as long as it is open. */
export const nameKinds = (names: ServerCard['kind_names']) => void (kindNames = names);

export const kindLabel = (k: string, n = 2): string => {
  const named = kindNames?.[k];
  return named ? inSentence(n === 1 ? named.one : named.many) : n === 1 ? k : pluralOf(k);
};

export const titled = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "a company", "an author" */
export function oneKind(k: string): string {
  const name = kindLabel(k, 1);
  return `${/^[aeiou]/i.test(name) ? 'an' : 'a'} ${name}`;
}

/** "a person, company or launch" / "people, companies and launches" from the first three kinds. */
export function kindPhrase(kinds: readonly string[], join: 'or' | 'and'): string {
  const words = kinds.slice(0, 3).map((k) => kindLabel(k, join === 'or' ? 1 : 2));
  if (words.length === 0) return join === 'or' ? 'an entity' : 'entities';
  const list = words.length > 1 ? `${words.slice(0, -1).join(', ')} ${join} ${words[words.length - 1]}` : words[0]!;
  return join === 'or' ? `${/^[aeiou]/.test(list) ? 'an' : 'a'} ${list}` : list;
}

/** Fallback when an entity has no name. */
export const displayName = (ref: { id: string; name: string | null }) => ref.name ?? ref.id.split(':').slice(2).join(':');

export type HandleKind = 'hn' | 'x';

/**
 * Whether an entity's only name is a handle (its name equals its HN user or X handle). Uses the
 * API's `handle` hint on refs, or the view's own identity facts.
 */
export function handleOf(e: {
  name: string | null;
  handle?: HandleKind | null;
  facts?: { predicate: string; value: unknown }[];
}): HandleKind | null {
  if (e.handle === 'hn' || e.handle === 'x') return e.handle;
  if (!e.name || !e.facts) return null;
  const n = e.name.replace(/^@/, '').toLowerCase();
  const has = (p: string) => e.facts!.some((f) => f.predicate === p && typeof f.value === 'string' && f.value.toLowerCase() === n);
  if (has('hn_user')) return 'hn';
  if (has('x_handle')) return 'x';
  return null;
}

export const HANDLE_LABEL: Record<HandleKind, string> = { hn: 'HN handle', x: 'X handle' };

/** A safe http(s) avatar URL from a ref (`avatar`) or a view's `avatar` fact; else null. */
export function avatarOf(e: { avatar?: string | null; facts?: { predicate: string; value: unknown }[] }): string | null {
  const v = e.avatar ?? e.facts?.find((f) => f.predicate === 'avatar')?.value;
  return typeof v === 'string' && /^https?:\/\/\S+$/i.test(v) ? v : null;
}

/** One or two initials for an avatar placeholder. */
export function initials(name: string): string {
  const words = name.replace(/^@/, '').split(/[\s._-]+/).filter(Boolean);
  const a = words[0]?.[0] ?? '?';
  const b = words.length > 1 ? words[words.length - 1]![0] : '';
  return (a + (b ?? '')).toUpperCase();
}
