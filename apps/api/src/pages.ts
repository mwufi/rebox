/**
 * Pages: saved views made of blocks (CONTRACTS §26). A block is a question in the terms of the read API and
 * a way to show its answer, so a program can make one without touching the explorer, and whoever opens it
 * is answered with what they themselves may see.
 */
import { z } from 'zod';
import type { Tx } from './db.js';
import { badRequest, ApiError, validation, type ErrorDetail } from './errors.js';
import { isTimeZone } from './dates.js';
import { graphOperation, graphRequest } from './graph/operations.js';
import { crmColumnSchema, crmSortSchema } from './crm/query.js';
import { oneLine } from './crm/util.js';
import { columnSchema, sortSchema } from './query-columns.js';
import { filterSchema, groupSchema, MAX_FILTERS, MAX_LIMIT, planQuery, runQuery } from './query.js';
import { isEdge, type Vocab } from './vocab.js';

export const MAX_BLOCKS = 24;
/** Of a page as JSON. */
export const MAX_PAGE = 64_000;

const TOKEN = /^(now|today|week|month|year)(?:([+-])(\d{1,4})(min|[hdwmy]))?$/;
const DATE_KEYS = new Set(['gte', 'lte', 'from', 'to', 'since']);

/** The date at `tz`, as a UTC midnight to count from. */
function dayAt(now: Date, tz: string): Date {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(now).map((p) => [p.type, Number(p.value)]));
  return new Date(Date.UTC(parts.year!, parts.month! - 1, parts.day!));
}

function shift(at: Date, n: number, unit: string): Date {
  const d = new Date(at);
  if (unit === 'min') d.setTime(d.getTime() + n * 60_000);
  if (unit === 'h') d.setTime(d.getTime() + n * 3_600_000);
  if (unit === 'd') d.setUTCDate(d.getUTCDate() + n);
  if (unit === 'w') d.setUTCDate(d.getUTCDate() + 7 * n);
  if (unit === 'm' || unit === 'y') {
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + (unit === 'y' ? 12 * n : n));
    // A month after January 31 is the last day of February.
    d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  }
  return d;
}

function dateOf(token: string, now: Date, tz: string): string | null {
  const m = TOKEN.exec(token);
  if (!m) return null;
  const [, base, sign, n, unit] = m;
  let at = now;
  if (base !== 'now') {
    at = dayAt(now, tz);
    if (base === 'week') at.setUTCDate(at.getUTCDate() - ((at.getUTCDay() + 6) % 7));
    if (base === 'month' || base === 'year') at.setUTCDate(1);
    if (base === 'year') at.setUTCMonth(0);
  }
  if (n) at = shift(at, Number(`${sign}${n}`), unit!);
  return base === 'now' || unit === 'h' || unit === 'min' ? at.toISOString() : at.toISOString().slice(0, 10);
}

/** Puts dates in place of words such as `today-7d`, where a date is expected. */
export function withDates<T>(value: T, now: Date, tz = 'UTC'): T {
  if (Array.isArray(value)) return value.map((v) => withDates(v, now, tz)) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => {
      if (typeof v !== 'string' || !DATE_KEYS.has(k)) return [k, withDates(v, now, tz)];
      const date = dateOf(v, now, tz);
      // A field is compared as text, so the end of a day has to be written out to include it.
      return [k, date === null ? v : k === 'lte' && date.length === 10 ? `${date}T23:59:59.999Z` : date];
    }),
  ) as T;
}

// ── Shapes ──

/** The same questions with words for dates allowed. The real check is made with the dates in place. */
const dated = <T extends z.ZodType>(schema: T) => z.unknown().superRefine((v, ctx) => {
  const r = schema.safeParse(withDates(v, new Date()));
  if (!r.success) for (const issue of r.error.issues) ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
});
const { $schema: _, ...filterShape } = z.toJSONSchema(filterSchema, { io: 'input', unrepresentable: 'any' });
const filters = z.array(dated(filterSchema).meta(filterShape)).max(MAX_FILTERS).default([]);
const limit = z.number().int().min(1).max(MAX_LIMIT).optional();
const column = z.union([columnSchema, crmColumnSchema]);
const source = { find: z.string().min(1).max(63).describe('A kind of entry'), where: filters };
const rows = { ...source, columns: z.array(column).max(12).default([]), sort: z.union([sortSchema, crmSortSchema]).optional(), limit };

const common = {
  title: z.string().transform(oneLine).pipe(z.string().max(200)).optional().describe('Best as the question it answers'),
  note: z.string().max(1000).optional().describe('A line under the title: what to make of it, or what it leaves out'),
  width: z.enum(['full', 'half']).optional(),
};
export const blockSchema = z.discriminatedUnion('show', [
  z.object({ show: z.literal('text'), ...common, text: z.string().min(1).max(10_000).describe('Markdown: headings, lists, bold, links') }).strict(),
  z.object({ show: z.literal('number'), ...common, query: z.object(source).strict() }).strict(),
  z.object({ show: z.literal('table'), ...common, query: z.object(rows).strict() }).strict(),
  z.object({ show: z.literal('board'), ...common, query: z.object(rows).strict(), group: columnSchema.describe('One list for each value of this field, or each entry this link leads to') }).strict(),
  z.object({ show: z.literal('timeline'), ...common, query: z.object({ ...source, columns: rows.columns, limit }).strict(), date: z.string().min(1).describe('A date field of the kind; the latest come first') }).strict(),
  z.object({ show: z.literal('chart'), ...common, query: z.object({ ...source, limit }).strict(), group: groupSchema.omit({ tz: true }).describe('Counts entries for each value, linked entry or, with `by`, period') }).strict(),
  z
    .object({
      show: z.literal('graph'),
      ...common,
      query: z.object({ ...source, limit: z.number().int().min(1).max(100).optional() }).strict(),
      links: z.array(z.object({ dir: z.enum(['in', 'out']), predicates: z.array(z.string().min(1)).min(1).max(16) }).strict()).min(1).max(4).describe('Links to draw from the entries found'),
    })
    .strict(),
  z.object({ show: z.literal('connections'), ...common, question: dated(graphRequest).describe('As for explore_graph and POST /v0/graph') }).strict(),
]);
export type Block = z.infer<typeof blockSchema>;

const name = z.string().transform(oneLine).pipe(z.string().min(1).max(120));
export const pageSchema = z
  .object({ name, description: z.string().max(1000).optional(), blocks: z.array(blockSchema).max(MAX_BLOCKS).default([]) })
  .strict()
  .refine((p) => JSON.stringify(p).length <= MAX_PAGE, 'the page is too long; leave something out, or make two');
export type Page = z.infer<typeof pageSchema>;

export const runSchema = z
  .object({ block: blockSchema, cursor: z.string().max(4000).nullish(), tz: z.string().refine(isTimeZone, 'must be a time zone such as America/Chicago').default('UTC') })
  .strict();

// ── Answers ──

const DEFAULT_ROWS = 50;
const CHART_BARS = 12;
const CHART_PERIODS = 60;
type Spec = { find: string; where: unknown[]; limit?: number };
type Columns = z.infer<typeof column>[];
const has = (columns: Columns, c: { predicate: string; dir: 'in' | 'out' }) => columns.some((x) => 'predicate' in x && x.predicate === c.predicate && x.dir === c.dir);

/** What a block asks: a table query, a graph question, or nothing. */
function ask(block: Block, vocab: Vocab, tz: string, cursor?: string | null): { query: object } | { graph: unknown } | null {
  if (cursor && block.show !== 'table') throw badRequest('only a table goes on past its first page');
  const only = ({ find, where }: Spec) => ({ find, where });
  switch (block.show) {
    case 'text':
      return null;
    case 'number':
      return { query: { ...only(block.query), limit: 1, count: true } };
    case 'table':
      return { query: { limit: DEFAULT_ROWS, ...block.query, sort: block.query.sort ?? null, cursor, count: !cursor } };
    case 'board': {
      const { columns } = block.query;
      return { query: { limit: 100, ...block.query, sort: block.query.sort ?? null, columns: has(columns, block.group) ? columns : [...columns, block.group], count: true } };
    }
    case 'timeline': {
      const date = { predicate: block.date, dir: 'out' as const };
      const p = vocab.predicates.get(block.date);
      if (p && (isEdge(p) || p.meta.value_type !== 'date')) throw badRequest(`${block.date} is not a date field`);
      const { columns } = block.query;
      return { query: { limit: DEFAULT_ROWS, ...block.query, columns: has(columns, date) ? columns : [...columns, date], sort: { ...date, order: 'desc' }, count: true } };
    }
    case 'chart':
      return { query: { ...only(block.query), limit: block.query.limit ?? (block.group.by ? CHART_PERIODS : CHART_BARS), group: { ...block.group, tz }, count: true } };
    case 'graph':
      return { graph: { op: 'discover', ...only(block.query), include: block.links, limit: block.query.limit ?? DEFAULT_ROWS } };
    case 'connections':
      return { graph: block.question };
  }
}

function graphQuestion(raw: unknown) {
  const q = graphRequest.safeParse(raw);
  if (!q.success) throw badRequest(q.error.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; '));
  return q.data;
}

/** Answers one block as whoever `tx` reads for. */
export async function runBlock(tx: Tx, vocab: Vocab, block: Block, { tz = 'UTC', cursor }: { tz?: string; cursor?: string | null } = {}) {
  const now = new Date();
  const base = { show: block.show, as_of: now.toISOString() };
  const asked = withDates(ask(block, vocab, tz, cursor), now, tz);
  if (!asked) return base;
  if ('query' in asked) return { ...base, ...(await runQuery(tx, planQuery(asked.query, vocab))) };
  return { ...base, ...(await graphOperation(tx, vocab, graphQuestion(asked.graph))) };
}

/** Every predicate a graph question walks. */
function walked(v: unknown): string[] {
  if (Array.isArray(v)) return v.flatMap(walked);
  if (typeof v !== 'object' || v === null) return [];
  return Object.entries(v).flatMap(([k, x]) => (k === 'predicates' && Array.isArray(x) ? (x as string[]) : k === 'predicate' && typeof x === 'string' ? [x] : walked(x)));
}

/** Checks each block against the vocabulary, so that a page is not saved with a question that cannot be asked. */
export function checkPage(page: Page, vocab: Vocab): void {
  const details: ErrorDetail[] = [];
  page.blocks.forEach((block, index) => {
    const say = (message: string) => details.push({ index, message: `block ${index + 1}: ${message}` });
    try {
      const asked = withDates(ask(block, vocab, 'UTC'), new Date());
      if (!asked) return;
      if ('query' in asked) return void planQuery(asked.query, vocab);
      const q = graphQuestion(asked.graph);
      if (q.op === 'discover' && 'find' in q) planQuery({ find: q.find, where: q.where }, vocab);
      if (q.op === 'discover' && 'paths' in q && typeof q.from !== 'string') planQuery(q.from, vocab);
      for (const p of new Set(walked(q))) if (!vocab.predicates.has(p)) say(`unknown predicate ${JSON.stringify(p)}`);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      say(err.details?.map((d) => d.message).join('; ') ?? err.message);
    }
  });
  if (details.length) throw validation(details);
}
