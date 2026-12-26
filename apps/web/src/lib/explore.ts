import type { Filter, GraphQuestion, GraphStep, Predicate } from '../api';
import { kindLabel, titled } from './format';

export const operations = [
  { id: 'discover', label: 'Discover' },
  { id: 'shared', label: 'In common' },
  { id: 'overlap', label: 'Overlap' },
  { id: 'path', label: 'Path' },
  { id: 'similar', label: 'Similar' },
  { id: 'monitor', label: 'Monitor' },
] as const;

type Op = GraphQuestion['op'];
export type Values = Record<string, string | undefined>;
export const graphLink = (op: Op, values: Record<string, string>) => `/explore?${new URLSearchParams({ op, ...values })}`;
const background = ['worked_at', 'founded', 'ceo_of', 'studied_at', 'invested_in', 'managed_by', 'led', 'took_part_in', 'raised'];
const works = ['book', 'poem'];
const opOf = (value?: string) => operations.find((o) => o.id === value)?.id;
const kindOf = (id?: string) => id?.split(':')[1] ?? '';

/** The editor only accepts graph reads. The API validates the full shape, limits and vocabulary. */
export function readQuestion(text: string): GraphQuestion {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('Enter a complete JSON object.');
  }
  if (!opOf(json?.op)) throw new Error('Choose one of the six graph operations in “op”.');
  if (JSON.stringify(json).length > 8000) throw new Error('Keep this saved query under 8,000 characters.');
  return json as GraphQuestion;
}

export function choices(predicates: Predicate[], kinds: string[]) {
  const edges = predicates.filter((p) => p.object_kind && !p.meta.hidden && p.id !== 'includes');
  const has = (id: string) => edges.some((p) => p.id === id);
  const fields = predicates.filter((p) => !p.object_kind && !p.meta.hidden);
  const visibleKinds = kinds.filter((k) => !['view', 'list', 'graph'].includes(k));
  const books = works.filter((k) => visibleKinds.includes(k));
  const jobs = background.filter(has);
  const rounds = ['led', 'took_part_in'].filter(has);
  const writing = ['wrote', 'composed'].filter(has);
  const stages = fields.find((p) => p.id === 'stage')?.meta.options ?? [];
  const presets = [
    ...(has('worked_at') && has('founded') ? [{ value: 'founders', label: 'Founders' }] : []),
    ...(has('invested_in') || rounds.length ? [{ value: 'investors', label: 'Investors' }] : []),
    ...(has('explores') && books.length ? [{ value: 'themes', label: 'Works by theme' }] : []),
    ...(writing.length && books.length ? [{ value: 'authors', label: 'Works by author' }] : []),
    { value: 'entries', label: 'All entries' },
  ];
  const relations = [
    { value: 'all', label: 'All relationships' },
    ...(jobs.length && has('knows') ? [{ value: 'network', label: 'People and work' }] : []),
    ...(jobs.length > 1 ? [{ value: 'work', label: 'Work and investment' }] : []),
    ...edges.map((p) => ({ value: p.id, label: p.meta.label ?? p.id })).sort((a, b) => a.label.localeCompare(b.label)),
  ];
  return { edges, fields, has, kinds: visibleKinds, books, jobs, rounds, writing, stages, presets, relations };
}
export type Choices = ReturnType<typeof choices>;

export function selection(p: Values, v: Choices) {
  const op = opOf(p.op) ?? 'discover';
  const preset = v.presets.find((item) => item.value === p.preset)?.value ?? v.presets[0]!.value;
  const stage = p.stage ?? (v.rounds.length ? (v.stages.includes('Seed') ? 'Seed' : 'any') : 'direct');
  const source = kindOf(p.from);
  const byTheme = v.books.includes(source) && v.has('explores');
  const professional = source === 'person' && v.jobs.length > 1;
  const personal = professional && (op === 'path' || op === 'monitor') && v.has('knows');
  const rel =
    p.rel ??
    (personal ? 'network' : op === 'similar' && byTheme ? 'explores' : professional && ['similar', 'path', 'monitor'].includes(op) ? 'work' : 'all');
  const predicate = p.predicate ?? (v.has('worked_at') ? 'worked_at' : (v.edges[0]?.id ?? ''));
  const find = p.kind ?? v.kinds[0] ?? '';
  const edges = v.edges.filter((e) => e.subject_kinds.includes(find) && e.meta.filterable);
  const target = v.edges.find((e) => e.id === predicate);
  return { op, preset, stage, rel, predicate, find, edges, byTheme, target };
}

type Plan = { question: GraphQuestion; hint?: never } | { question?: never; hint: string };
const inbound = (...predicates: string[]): GraphStep => ({ dir: 'in', predicates });
const outbound = (...predicates: string[]): GraphStep => ({ dir: 'out', predicates });
const validYear = (s: string) => /^[1-9]\d{3}$/.test(s);

/** These are ordinary graph questions. The same JSON runs outside the browser. */
export function makeQuestion(p: Values, v: Choices, now = new Date()): Plan {
  if (p.code) {
    try {
      return { question: readQuestion(p.code) };
    } catch (e) {
      return { hint: (e as Error).message };
    }
  }
  const { op, preset, stage, rel, predicate, find, byTheme } = selection(p, v);
  const { from, to, via, year } = p;
  const predicates = rel === 'all' ? undefined : rel === 'work' ? v.jobs : rel === 'network' ? ['knows', ...v.jobs] : [rel];
  const limit = 100;
  if (year && !validYear(year)) return { hint: 'Enter a four-digit year.' };
  if (op === 'discover') {
    if (preset === 'founders') {
      const title = p.role?.trim();
      const fallback = v.fields.some((f) => f.id === 'founded_year') ? 'founded_year' : undefined;
      const where: Filter[] = [
        { edge: { predicate: 'worked_at', past: true, to: via, property: title ? { name: 'title', contains: title } : undefined } },
        { edge: { predicate: 'founded', start_year: year ? { from: Number(year), to: now.getUTCFullYear(), fallback } : undefined } },
      ];
      if (year && Number(year) > now.getUTCFullYear()) return { hint: 'Choose this year or an earlier year.' };
      return { question: { op, find: 'person', where, limit } };
    }
    if (preset === 'investors') {
      const direct = stage === 'direct';
      const round = !direct && (stage !== 'any' || !via);
      const where: Filter[] = [];
      if (round && stage !== 'any') where.push({ attr: { predicate: 'stage', eq: stage } });
      if (round && via) where.push({ edge: { predicate: 'raised', dir: 'in', to: via } });
      if (direct && !via) where.push({ edge: { predicate: 'invested_in', dir: 'in' } });
      const seed = !round && via ? via : { find: direct ? 'company' : 'round', where };
      const paths: GraphStep[][] = [];
      if (direct || (via && stage === 'any' && v.has('invested_in'))) paths.push([inbound('invested_in')]);
      if (!direct) {
        const path = [...(round ? [] : [outbound('raised')]), inbound(...v.rounds)];
        paths.push(path);
        if (p.show === 'company' && v.has('managed_by')) paths.push([...path, outbound('managed_by')]);
      }
      return { question: { op, from: seed, paths, kinds: p.show ? [p.show] : undefined, limit } };
    }
    if (preset === 'themes' || preset === 'authors') {
      const themes = preset === 'themes';
      const path = themes ? [inbound('explores')] : [outbound(...v.writing)];
      if (themes && p.show === 'author') path.push(inbound(...v.writing));
      const include =
        themes && p.show !== 'author' && v.writing.length
          ? [inbound(...v.writing)]
          : !themes && v.has('explores')
            ? [outbound('explores')]
            : undefined;
      return {
        question: {
          op,
          from: via ?? { find: themes ? 'concept' : 'author', where: [] },
          paths: [path],
          include,
          kinds: p.show ? [p.show] : v.books,
          limit,
        },
      };
    }
    if (!find) return { hint: 'Add an entry type to start exploring.' };
    return { question: { op, find, where: p.edge ? [{ edge: { predicate: p.edge, to: via } }] : [], limit } };
  }
  if (op === 'overlap') {
    if (!from && !via) return { hint: 'Choose a company or a person to see whose dates overlap.' };
    return { question: { op, predicate, from, via, during: year ? { from: `${year}-01-01`, to: `${year}-12-31` } : undefined, limit } };
  }
  if (op === 'monitor') {
    if (!p.list && !from) return { hint: 'Choose a list or an entry whose connections you want to follow.' };
    const event = p.event === 'started' || p.event === 'updated' ? p.event : 'ended';
    const days = Number(p.days ?? 30);
    const during = [7, 30, 90, 365].includes(days) ? { from: new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10) } : undefined;
    const network = p.list ? { list: p.list } : { from: from!, predicates, depth: p.depth === '1' ? 1 : 2 };
    return { question: { op, network, predicate, event, during, since: p.since, limit } };
  }
  if (!from || (op !== 'similar' && !to))
    return { hint: op === 'similar' ? 'Choose an entry to find related people or works.' : 'Choose two entries to compare.' };
  if (op === 'similar') return { question: { op, from, predicates, kinds: byTheme ? v.books : undefined, limit } };
  if (from === to) return { hint: 'Choose two different entries.' };
  if (op === 'path') return { question: { op, from, to: to!, predicates, depth: Number(p.depth ?? 4) } };
  return { question: { op, from, to: to!, predicates, kinds: p.show ? [p.show] : undefined, limit } };
}

export const optionOfKind = (k: string) => ({ value: k, label: titled(kindLabel(k)) });
