/** A block's answer, asked again as the graph changes, and that answer in the shapes that get drawn. */
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { BlockAnswer, Cell, EntityRef, Fact, GraphAnswer, Group, PageBlock, Period, Predicate, PredicateColumn, QueryRow } from '../api';
import { valueText } from './format';
import type { GLink, GNode, Graph } from './graph';
import { useApi } from './hooks';

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Whether an element is on screen, or about to be. */
export function useNear(ref: RefObject<Element | null>): boolean {
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === 'undefined') return;
    const seen = new IntersectionObserver(([e]) => setNear(e!.isIntersecting), { rootMargin: '300px' });
    seen.observe(ref.current);
    return () => seen.disconnect();
  }, [ref]);
  return near;
}

export interface Answered {
  answer: BlockAnswer | GraphAnswer | undefined;
  error: Error | undefined;
}

/** Answers a block while it is `near`, and again each time `turn` moves on. The last answer stays until the next. */
export function useBlock(block: PageBlock, turn: number, near: boolean): Answered {
  const client = useApi();
  const question = JSON.stringify(block);
  const [state, setState] = useState<Answered & { question: string }>({ question, answer: undefined, error: undefined });
  const done = useRef('');
  const key = `${turn} ${question}`;
  useEffect(() => {
    if (!near || block.show === 'text' || done.current === key) return;
    const ctl = new AbortController();
    client.runBlock({ block, tz: zone }, { signal: ctl.signal }).then(
      (answer) => {
        if (ctl.signal.aborted) return;
        done.current = key;
        setState({ question, answer, error: undefined });
      },
      (error: Error) => {
        if (ctl.signal.aborted) return;
        done.current = key;
        // An answer from a moment ago says more than a server that is briefly away.
        setState((s) => (s.question === question && s.answer ? s : { question, answer: undefined, error }));
      },
    );
    return () => ctl.abort();
  }, [client, key, near]);
  return state.question === question ? state : { answer: undefined, error: undefined };
}

export const cellKey = (c: PredicateColumn) => (c.dir === 'in' ? `in:${c.predicate}` : c.predicate);

const hasTime = (v: unknown): boolean => typeof v === 'string' && /T(?!00:00:00(\.0+)?Z$)/.test(v);
/** Whether a date field here says when in the day, not only which day. */
export const timed = (rows: QueryRow[], key: string) => rows.some((r) => r.cells?.[key]?.items.some((i) => hasTime(i.value)));

// ── Board ──

export interface Lane {
  key: string;
  label: string;
  entity?: EntityRef;
  rows: QueryRow[];
}
/** One list for each value, in the order of the field's options or else the longest first. What has no value comes last. */
export function lanesOf(rows: QueryRow[], group: PredicateColumn, field: Predicate | undefined): Lane[] {
  const lanes = new Map<string, Lane>();
  const none: Lane = { key: '', label: 'None', rows: [] };
  for (const row of rows) {
    const items = (row.cells?.[cellKey(group)] as Cell | undefined)?.items ?? [];
    if (items.length === 0) none.rows.push(row);
    for (const i of items) {
      const key = i.entity?.id ?? valueText(i.value);
      const lane = lanes.get(key) ?? { key, label: i.entity ? (i.entity.name ?? key) : key, entity: i.entity, rows: [] };
      if (!lane.rows.includes(row)) lane.rows.push(row);
      lanes.set(key, lane);
    }
  }
  const options: string[] = field?.meta.options ?? [];
  const place = (l: Lane) => (options.includes(l.key) ? options.indexOf(l.key) : options.length);
  const sorted = [...lanes.values()].sort((a, b) => place(a) - place(b) || b.rows.length - a.rows.length || a.label.localeCompare(b.label));
  return none.rows.length ? [...sorted, none] : sorted;
}

// ── Timeline ──

const localDay = (d: Date) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
/** The day something was, where the person is; a date without a time is that day everywhere. */
export const dayOf = (iso: string) => (hasTime(iso) ? localDay(new Date(iso)) : iso.slice(0, 10));
export const timeOf = (iso: string) => (hasTime(iso) ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : null);

const longDay = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
const longDate = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
export function dayName(day: string, now = new Date()): string {
  const today = Date.parse(localDay(now));
  const at = Date.parse(day);
  const ago = Math.round((today - at) / 86_400_000);
  if (Number.isNaN(at)) return day;
  return ago === 0 ? 'Today' : ago === 1 ? 'Yesterday' : ago === -1 ? 'Tomorrow' : day.slice(0, 4) === String(now.getFullYear()) ? longDay.format(at) : longDate.format(at);
}

// ── Chart ──

const MOST = 400;
function next(from: string, by: Period): string {
  const d = new Date(`${from}T00:00:00Z`);
  if (by === 'day') d.setUTCDate(d.getUTCDate() + 1);
  if (by === 'week') d.setUTCDate(d.getUTCDate() + 7);
  if (by === 'month') d.setUTCMonth(d.getUTCMonth() + 1);
  if (by === 'year') d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
}
/** Every period from the first to the last, the empty ones too: a gap in time has to look like one. */
export function periods(groups: Group[], by: Period): { from: string; n: number }[] {
  const known = new Map(groups.flatMap((g) => (g.from ? [[g.from, g.n] as const] : [])));
  const days = [...known.keys()].sort();
  const out: { from: string; n: number }[] = [];
  for (let at = days[0]; at && at <= days.at(-1)!; at = next(at, by)) {
    if (out.length === MOST) return days.map((from) => ({ from, n: known.get(from)! }));
    out.push({ from: at, n: known.get(at) ?? 0 });
  }
  return out;
}
const formats: Record<Period, Intl.DateTimeFormat> = {
  day: new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
  week: new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
  month: new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }),
  year: new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: 'UTC' }),
};
export const periodName = (from: string, by: Period) => (by === 'week' ? 'week of ' : '') + formats[by].format(Date.parse(from));
export const tickName = (from: string, by: Period) => formats[by].format(Date.parse(from));

// ── Graph ──

const MOST_NODES = 160;
const HUB = 3;
/** The entries found and what their links lead to, with the ones that tie the rest together: those keep their names from afar. */
export function graphOf(answer: GraphAnswer): { graph: Graph; hubs: ReadonlySet<string>; left: number } {
  // An entry that comes from nowhere is held in the middle; here none is the middle.
  const nodes = new Map<string, GNode>(answer.results.map((r) => [r.entity.id, { id: r.entity.id, entity: r.entity, from: 'found' }]));
  const links = new Map<string, GLink>();
  const left = new Set<string>();
  for (const r of answer.results) {
    for (const f of [...(r.context ?? []), ...r.facts] as Fact[]) {
      if (!f.object || f.subject.id === f.object.id) continue;
      for (const [e, other] of [[f.subject, f.object], [f.object, f.subject]] as const) {
        if (nodes.has(e.id)) continue;
        if (nodes.size >= MOST_NODES) left.add(e.id);
        else nodes.set(e.id, { id: e.id, entity: e, from: other.id });
      }
      if (!nodes.has(f.subject.id) || !nodes.has(f.object.id)) continue;
      const id = [f.subject.id, f.object.id].sort().join('|');
      const link = links.get(id);
      if (!link) links.set(id, { id, source: f.subject.id, target: f.object.id, facts: [f] });
      else if (!link.facts.some((x) => x.predicate === f.predicate)) link.facts.push(f);
    }
  }
  const ends = new Map<string, number>();
  for (const l of links.values()) for (const id of [l.source, l.target]) ends.set(id, (ends.get(id) ?? 0) + 1);
  const hubs = [...ends].filter(([, n]) => n >= HUB).map(([id]) => id);
  return { graph: { nodes: [...nodes.values()], links: [...links.values()] }, hubs: new Set(hubs.length ? hubs : ends.keys()), left: left.size };
}
