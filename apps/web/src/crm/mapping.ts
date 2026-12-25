/** What a spreadsheet's columns can become, and a first guess from their names and contents. */
import type { Predicate } from '../api';
import { kindLabel, titled } from '../lib/format';
import { OWN_KINDS } from '../lib/kinds';
import type { Field, FieldType, ImportTarget, Pipeline } from './client';

export interface Column {
  name: string;
  /** The cells of this column that are not empty. */
  cells: string[];
}

export interface Choice {
  group: string;
  label: string;
  target: ImportTarget;
  /** Several columns may go here: two email addresses. */
  many?: boolean;
  /** The kind it links to, by name: a column called after the kind is probably this. */
  links?: string;
}

export const targetKey = (t: ImportTarget | null) => (t ? JSON.stringify(Object.entries(t).sort(([a], [b]) => a.localeCompare(b))) : '');

const labelOf = (p: Predicate) => p.meta.label ?? p.id.replace(/_/g, ' ');

/** Links worth offering, the usual one first: where someone works, before where they studied. */
const LINK_ORDER = ['works_at', 'worked_at', 'founded'];
const linkRank = (p: Predicate) => (LINK_ORDER.includes(p.id) ? LINK_ORDER.indexOf(p.id) : LINK_ORDER.length);

export function choicesFor(kind: string, pipeline: Pipeline | null, fields: readonly Field[], predicates: readonly Predicate[], publishes = false): Choice[] {
  const shown = predicates.filter((p) => !p.meta.hidden && !(publishes && p.meta.private));
  const about = shown.filter((p) => p.subject_kinds.includes(kind));
  const facts = about.filter((p) => p.object_kind === null && p.id !== 'name' && (p.meta.value_type as string) !== 'json');
  const links = about.filter((p) => p.object_kind !== null && p.object_kind !== '*' && p.id !== 'includes').sort((a, b) => linkRank(a) - linkRank(b));
  const back = shown
    .filter((p) => p.object_kind === kind)
    .sort((a, b) => linkRank(a) - linkRank(b))
    .flatMap((p) => p.subject_kinds.filter((from) => !OWN_KINDS.has(from)).map((from) => ({ p, from, label: `${titled(kindLabel(from, 1))} (${labelOf(p).toLowerCase()})` })));
  const keys = (of: string) => shown.filter((p) => p.meta.identity && p.subject_kinds.includes(of) && ['domain', 'linkedin', 'email'].includes(p.id));
  const of = (f: Field): Choice => ({ group: f.pipeline_id ? pipeline!.name : 'Your fields', label: f.name, target: { to: 'field', field: f.id } });
  return [
    { group: 'Name', label: 'Name', target: { to: 'name' } },
    ...(kind === 'person'
      ? ([
          { group: 'Name', label: 'First name', target: { to: 'first_name' } },
          { group: 'Name', label: 'Last name', target: { to: 'last_name' } },
        ] as Choice[])
      : []),
    ...(pipeline
      ? ([
          { group: pipeline.name, label: 'Stage', target: { to: 'stage' } },
          { group: pipeline.name, label: 'Value', target: { to: 'value' } },
          ...fields.filter((f) => f.pipeline_id === pipeline.id).map(of),
        ] as Choice[])
      : []),
    ...(publishes
      ? []
      : ([
          { group: 'Your fields', label: 'Owner', target: { to: 'owner' } },
          { group: 'Your fields', label: 'Note', target: { to: 'note' } },
        ] as Choice[])),
    ...fields.filter((f) => f.kind === kind).map(of),
    ...facts.map((p): Choice => ({ group: 'Facts', label: labelOf(p), target: { to: 'fact', predicate: p.id }, many: p.cardinality === 'many' })),
    ...links.flatMap((p): Choice[] => [
      { group: 'Links', label: `${labelOf(p)}: name`, target: { to: 'link', predicate: p.id, by: 'name' }, links: p.object_kind! },
      ...keys(p.object_kind!).map((k): Choice => ({ group: 'Links', label: `${labelOf(p)}: ${labelOf(k).toLowerCase()}`, target: { to: 'link', predicate: p.id, by: k.id } })),
      ...Object.keys(p.meta.props ?? {}).map((prop): Choice => ({ group: 'Links', label: `${labelOf(p)}: ${prop}`, target: { to: 'link_prop', predicate: p.id, prop } })),
    ]),
    ...back.flatMap(({ p, from, label }): Choice[] => [
      { group: 'Links', label: `${label}: name`, target: { to: 'link_from', predicate: p.id, kind: from, by: 'name' }, links: from },
      ...keys(from).map((k): Choice => ({ group: 'Links', label: `${label}: ${labelOf(k).toLowerCase()}`, target: { to: 'link_from', predicate: p.id, kind: from, by: k.id } })),
    ]),
  ];
}

const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Other names exports use, by target. Cards and people first: "status" is a stage before it is anything else. */
const ALSO: [names: string[], target: ImportTarget, kind?: string][] = [
  [['full name', 'person', 'contact', 'contact name', 'person name', 'record'], { to: 'name' }, 'person'],
  [['company', 'company name', 'organization', 'organization name', 'organisation', 'account name', 'startup', 'deal name', 'record'], { to: 'name' }, 'company'],
  [['first', 'given name'], { to: 'first_name' }],
  [['last', 'surname', 'family name'], { to: 'last_name' }],
  [['status', 'deal stage', 'pipeline stage'], { to: 'stage' }],
  [['amount', 'deal value', 'deal size', 'check size', 'investment amount'], { to: 'value' }],
  [['deal owner', 'account owner', 'record owner', 'contact owner', 'lead', 'relationship owner'], { to: 'owner' }],
  [['notes', 'comments', 'comment'], { to: 'note' }],
  [['domains', 'website', 'url', 'web site', 'company domain', 'company website', 'homepage'], { to: 'fact', predicate: 'domain' }],
  [['website', 'url', 'homepage'], { to: 'fact', predicate: 'website' }],
  [['linkedin', 'linkedin url', 'linkedin profile', 'person linkedin url', 'company linkedin url'], { to: 'fact', predicate: 'linkedin' }],
  [['twitter', 'x', 'twitter handle', 'twitter url', 'x handle', 'twitter x'], { to: 'fact', predicate: 'x_handle' }],
  [['github', 'github url'], { to: 'fact', predicate: 'github' }],
  [['year', 'year published', 'publication year'], { to: 'fact', predicate: 'published' }],
  [['author', 'authors', 'author name', 'writer'], { to: 'link_from', predicate: 'wrote', kind: 'author', by: 'name' }],
  [['emails', 'email address', 'email addresses', 'primary email', 'e mail', 'work email'], { to: 'fact', predicate: 'email' }],
  ...['works_at', 'worked_at'].flatMap((predicate): [string[], ImportTarget, string][] => [
    [['company', 'company name', 'current company', 'organization', 'organization name', 'employer', 'account name'], { to: 'link', predicate, by: 'name' }, 'person'],
    [['company domain', 'company website', 'organization domain'], { to: 'link', predicate, by: 'domain' }, 'person'],
    [['title', 'job title', 'position', 'role', 'current title'], { to: 'link_prop', predicate, prop: 'title' }, 'person'],
  ]),
];

const most = (cells: string[], test: (c: string) => boolean) => cells.length > 0 && cells.filter(test).length >= cells.length * 0.8;

export function guessMapping(columns: readonly Column[], kind: string, choices: readonly Choice[]): (ImportTarget | null)[] {
  const offered = new Map(choices.map((c) => [targetKey(c.target), c]));
  const used = new Set<string>();
  const take = (t: ImportTarget | undefined) => {
    const key = t ? targetKey(t) : '';
    if (!t || !offered.has(key) || used.has(key)) return null;
    used.add(key);
    return t;
  };
  const own = clean(kindLabel(kind, 1));
  const names = [own, `${own} name`, `${own} title`, ...(kind === 'person' ? [] : ['title'])];
  const mapping = columns.map((col) => {
    const name = clean(col.name);
    const exact = choices.filter((c) => clean(c.label) === name).sort((a, b) => Number(b.target.to === 'field') - Number(a.target.to === 'field'));
    const also = ALSO.filter(([names, , of]) => names.includes(name) && (!of || of === kind)).map(([, t]) => t);
    // "Genre" or "Genres" is a link to one, unless it could be one of several, or has a usual meaning the graph lacks.
    const linked = choices.filter((c) => c.links && [kindLabel(c.links, 1), kindLabel(c.links), c.label.replace(/: name$/, '')].some((l) => clean(l) === name));
    for (const t of [...exact.map((c) => c.target), ...(names.includes(name) ? [{ to: 'name' } as const] : []), ...also, ...(linked.length === 1 && !also.length ? [linked[0]!.target] : [])]) {
      const got = take(t);
      if (got) return got;
    }
    if (most(col.cells, (c) => EMAIL.test(c))) return take({ to: 'fact', predicate: 'email' });
    if (most(col.cells, (c) => /linkedin\.com\/(in|company)\//i.test(c))) return take({ to: 'fact', predicate: 'linkedin' });
    return null;
  });
  // A job title says nothing without the company it was at.
  const hasLink = mapping.some((m) => m?.to === 'link');
  return mapping.map((m) => (m?.to === 'link_prop' && !hasLink ? null : m));
}

const EMAIL = /^\S+@\S+\.\S+$/;
const DATE = /^(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|[a-z]{3,9}\.? \d{1,2},? \d{4})/i;

/** The kind of field that fits a column's cells, of those the server has. */
export function guessType({ cells }: Column, known: readonly FieldType[]): FieldType {
  if (known.includes('percent') && most(cells, (c) => /^-?[\d,]*\.?\d+\s?%$/.test(c))) return 'percent';
  if (known.includes('email') && most(cells, (c) => EMAIL.test(c))) return 'email';
  if (known.includes('phone') && most(cells, (c) => /^\+?[\d\s().-]+$/.test(c) && /[^\d]/.test(c) && c.replace(/\D/g, '').length >= 10 && !DATE.test(c))) return 'phone';
  if (most(cells, (c) => /^-?[\d,]*\.?\d+%?$/.test(c))) return 'number';
  if (most(cells, (c) => /^-?[$€£¥₹]\s?[\d,.]+\s?[kmb]?n?$/i.test(c))) return 'currency';
  if (most(cells, (c) => DATE.test(c))) return 'date';
  if (most(cells, (c) => /^https?:\/\/\S+$/.test(c))) return 'url';
  if (most(cells, (c) => /^(yes|no|true|false)$/i.test(c))) return 'checkbox';
  const different = new Set(cells).size;
  return different <= 20 && different <= cells.length / 3 && cells.every((c) => c.length <= 40) ? 'select' : 'text';
}

/** How a file writes 3/4: 'both' when nothing in it says. Null when it has no such dates. */
export function dateOrder(columns: readonly Column[]): 'mdy' | 'dmy' | 'both' | null {
  const dates = columns.flatMap((c) => c.cells.map((x) => /^(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}\b/.exec(x)).filter((m) => m !== null));
  if (!dates.length) return null;
  if (dates.some((m) => Number(m[1]) > 12)) return 'dmy';
  return dates.some((m) => Number(m[2]) > 12) ? 'mdy' : 'both';
}

/** Whether something here identifies an entry better than its name. */
export const hasKey = (mapping: readonly (ImportTarget | null)[], predicates: ReadonlyMap<string, Predicate>) =>
  mapping.some((m) => m?.to === 'fact' && predicates.get(m.predicate)?.meta.identity);
export const hasName = (mapping: readonly (ImportTarget | null)[]) => mapping.some((m) => m?.to === 'name' || m?.to === 'first_name' || m?.to === 'last_name');

/** The kind whose fields and links the most columns are named after; the first of them when none stands out. */
export function fittingKind(columns: Column[], kinds: readonly string[], predicates: readonly Predicate[]): string {
  let best = { kind: kinds[0] ?? 'company', fits: 0 };
  for (const kind of kinds) {
    const fits = guessMapping(columns, kind, choicesFor(kind, null, [], predicates)).filter(Boolean).length;
    if (fits > best.fits) best = { kind, fits };
  }
  return best.kind;
}

/** The pipeline that a stage column belongs to: one whose stages are what most of its cells say. */
export function fittingPipeline(columns: Column[], pipelines: readonly Pipeline[]): Pipeline | undefined {
  return pipelines.find((p) => {
    const at = guessMapping(columns, p.kind, choicesFor(p.kind, p, [], [])).findIndex((m) => m?.to === 'stage');
    const cells = (columns[at]?.cells ?? []).map(clean);
    const known = new Set(p.stages.map((s) => clean(s.name)));
    return cells.length > 0 && cells.filter((c) => known.has(c)).length > cells.length / 2;
  });
}
