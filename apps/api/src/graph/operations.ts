/** The same six questions on any vocabulary. All reads use the caller's transaction. */
import { z } from 'zod';
import type { Tx } from '../db.js';
import { isIsoDate, isoToMs } from '../dates.js';
import { entityRefs, getEntity, type EntityRef } from '../entities.js';
import { badRequest } from '../errors.js';
import { foldEdgePage, type FoldedRow } from '../fold.js';
import { dateRange, filterSchema, planQuery, POINT_IN_TIME, runQuery } from '../query.js';
import { toFacts, type Fact } from '../views.js';
import type { Vocab } from '../vocab.js';
import { Neighborhood, reverse, type Link } from './links.js';

const id = z.string().min(1).max(240);
const predicate = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const limit = z.number().int().min(1).max(100).default(25);
const walk = {
  from: id,
  predicates: z.array(predicate).min(1).max(32).optional(),
  dir: z.enum(['out', 'in', 'both']).default('both'),
};
const network = z.union([
  z.object({ list: id }).strict(),
  z.object({ ids: z.array(id).min(1).max(500) }).strict(),
  z.object({ ...walk, depth: z.number().int().min(1).max(2).default(1) }).strict(),
]);

const step = z.object({ dir: z.enum(['in', 'out']), predicates: z.array(predicate).min(1).max(16) }).strict();
const traversal = z
  .object({
    op: z.literal('discover'),
    from: z.union([id, z.object({ find: predicate, where: z.array(filterSchema).max(10) }).strict()]),
    paths: z.array(z.array(step).min(1).max(4)).min(1).max(4),
    include: z.array(step).max(4).optional(),
    kinds: z.array(predicate).min(1).max(16).optional(),
    limit,
  })
  .strict();

export const graphRequest = z
  .discriminatedUnion('op', [
    z.object({ op: z.literal('shared'), ...walk, to: id, kinds: z.array(predicate).min(1).max(16).optional(), limit }).strict(),
    z.object({ op: z.literal('path'), ...walk, to: id, depth: z.number().int().min(1).max(6).default(4) }).strict(),
    z.object({ op: z.literal('similar'), ...walk, kinds: z.array(predicate).min(1).max(16).optional(), limit }).strict(),
    z.object({ op: z.literal('overlap'), from: id.optional(), via: id.optional(), predicate, during: dateRange.optional(), limit }).strict(),
    z
      .object({
        op: z.literal('discover'),
        find: predicate,
        where: z.array(filterSchema).max(10),
        include: z.array(step).max(4).optional(),
        cursor: z.string().nullish(),
        limit,
      })
      .strict(),
    z
      .object({
        op: z.literal('monitor'),
        network,
        predicate,
        event: z.enum(['started', 'ended', 'updated']),
        during: dateRange.optional(),
        since: z.string().refine(isIsoDate).optional(),
        limit,
      })
      .strict(),
  ])
  .or(traversal);

export type GraphRequest = z.infer<typeof graphRequest>;
type Request<K extends GraphRequest['op']> = Extract<GraphRequest, { op: K }>;
type Window = z.infer<typeof dateRange>;
interface Match {
  entity: string;
  related?: string;
  links: Link[];
  seed?: Fact[];
  score?: number;
  shared?: number;
  overlap?: { from: string; to: string };
  event_at?: string;
  noticed_at?: string;
}

function bounds(d?: Window): [number, number] {
  // YYYY-MM-DD includes that whole UTC day. Intervals are inclusive, like /query.
  return [d?.from ? isoToMs(d.from) : -Infinity, d?.to ? isoToMs(d.to) + (d.to.length === 10 ? 86_399_999 : 0) : Infinity];
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const asIso = (time: number) => new Date(time).toISOString();

async function shared(g: Neighborhood, q: Request<'shared'>): Promise<Match[]> {
  const [a, b] = await g.resolve([q.from, q.to]);
  if (a === b) throw badRequest('Choose two different entries.');
  const links = await g.links([a!, b!], q.dir, q.predicates);
  const left = new Map(links.filter((l) => l.at === a).map((l) => [l.next, l]));
  const pairs = new Map<string, Match>();
  for (const link of links) {
    if (q.kinds && !q.kinds.includes(link.next.split(':')[1]!)) continue;
    const other = left.get(link.next);
    if (link.at === b && other && !pairs.has(link.next)) {
      pairs.set(link.next, { entity: link.next, links: [other, link] });
    }
  }
  return g.cap(
    [...pairs.values()].sort((a, b) => cmp(a.entity, b.entity)),
    q.limit,
  );
}

/** Meet in the middle. Two people connected through a large company can meet
 * at the company without scanning all its employees. Keep the original facts. */
async function path(g: Neighborhood, q: Request<'path'>): Promise<Match[]> {
  const [start, end] = await g.resolve([q.from, q.to]);
  if (start === end) return [{ entity: end!, links: [] }];
  const side = (id: string) => ({ seen: new Map<string, Link[]>([[id, []]]), frontier: [id] });
  const left = side(start!),
    right = side(end!);
  for (let i = 0; i < q.depth; i++) {
    const forwards = left.frontier.length === right.frontier.length ? i % 2 === 0 : left.frontier.length < right.frontier.length;
    const here = forwards ? left : right;
    const there = forwards ? right : left;
    const step = await g.links(here.frontier, forwards ? q.dir : reverse(q.dir), q.predicates);
    here.frontier = [];
    for (const link of step) {
      if (here.seen.has(link.next)) continue;
      const route = [...here.seen.get(link.at)!, link];
      here.seen.set(link.next, route);
      if (there.seen.has(link.next)) {
        return [{ entity: end!, links: [...left.seen.get(link.next)!, ...[...right.seen.get(link.next)!].reverse()] }];
      }
      here.frontier.push(link.next);
    }
    // A direct link may be beyond the first page of a hub. Probe the other
    // endpoint before accepting a longer path, even when depth is only one.
    if (!i && g.truncated) {
      const direct = (await g.links([end!], reverse(q.dir), q.predicates)).find((link) => link.next === start);
      if (direct) return [{ entity: end!, links: [direct] }];
    }
    if (!here.frontier.length) break;
  }
  return [];
}

/** Jaccard on distinct (relationship, direction, neighbor) triples. Repeated roles
 * don't inflate a score. Only entries sharing a feature are candidates. */
async function similar(g: Neighborhood, q: Request<'similar'>): Promise<Match[]> {
  const [root] = await g.resolve([q.from]);
  const kinds = new Set(q.kinds ?? [root!.split(':')[1]!]);
  const feature = (l: Link) => `${l.row.predicate}|${l.dir}|${l.next}`;
  const base = new Map((await g.links([root!], q.dir, q.predicates)).map((l) => [feature(l), l]));
  if (!base.size) return [];
  const others = await g.links(
    [...base.values()].map((l) => l.next),
    reverse(q.dir),
    q.predicates,
  );
  const candidates = new Set(
    others
      .filter((l) => l.next !== root && kinds.has(l.next.split(':')[1]!) && base.has(`${l.row.predicate}|${reverse(l.dir)}|${l.at}`))
      .map((l) => l.next),
  );
  const byId = new Map<string, Map<string, Link>>();
  for (const link of await g.links([...candidates], q.dir, q.predicates)) {
    const items = byId.get(link.at) ?? new Map<string, Link>();
    items.set(feature(link), link);
    byId.set(link.at, items);
  }
  const matches: Match[] = [];
  for (const [entity, items] of byId) {
    const common = [...items.keys()].filter((f) => base.has(f));
    if (!common.length) continue;
    matches.push({
      entity,
      shared: common.length,
      score: common.length / (base.size + items.size - common.length),
      links: common.slice(0, 4).flatMap((f) => [base.get(f)!, items.get(f)!]),
    });
  }
  return g.cap(
    matches.sort((a, b) => b.score! - a.score! || b.shared! - a.shared! || cmp(a.entity, b.entity)),
    q.limit,
  );
}

function span(edge: FoldedRow, now: number): [number, number] | null {
  const from = edge.valid_from?.getTime() ?? edge.valid_to?.getTime();
  if (from === undefined) return null;
  const past = (edge.value as { status?: string } | null)?.status === 'past';
  const to = POINT_IN_TIME.has(edge.predicate) ? from : (edge.valid_to?.getTime() ?? (past ? from : now));
  return [from, to];
}

/** Pairs at one destination, or the actual intersections with a particular entry's periods. */
async function overlap(g: Neighborhood, q: Request<'overlap'>, now: number) {
  if (!q.via && !q.from) throw badRequest('Choose an entry or a shared destination.');
  const [root] = q.from ? await g.resolve([q.from]) : [];
  const [via] = q.via ? await g.resolve([q.via]) : [];
  const [lower, upper] = bounds(q.during);
  const starts = root ? (await g.links([root], 'out', [q.predicate])).filter((l) => !via || l.next === via) : [];
  const destinations = via ? [via] : starts.map((l) => l.next);
  const at = new Map<string, { link: Link; start: number; end: number }[]>();
  let unknown_dates = 0;
  const links = await g.links(destinations, 'in', [q.predicate]);
  // Include the selected person's periods even if a high-degree incoming page was capped.
  const mine = starts.map((l): Link => ({ at: l.next, next: l.at, dir: 'in', row: { ...l.row, root: l.next, other: l.at } }));
  for (const link of [...mine, ...links.filter((l) => l.next !== root)]) {
    const period = span(link.row, now);
    if (!period) {
      unknown_dates++;
      continue;
    }
    const start = Math.max(lower, period[0]),
      end = Math.min(upper, period[1]);
    if (start > end) continue;
    const group = at.get(link.at) ?? [];
    group.push({ link, start, end });
    at.set(link.at, group);
  }
  const matches: Match[] = [];
  // A sweep over start dates for all pairs. For one person, compare only their stints.
  outer: for (const group of at.values()) {
    group.sort((a, b) => a.start - b.start || cmp(a.link.next, b.link.next));
    for (let i = 0; i < group.length; i++) {
      const first = group[i]!;
      if (root && first.link.next !== root) continue;
      for (let j = root ? 0 : i + 1; j < group.length; j++) {
        const second = group[j]!;
        if (second.start > first.end) break;
        if (first.link.next === second.link.next || second.end < first.start) continue;
        matches.push({
          entity: second.link.next,
          related: first.link.next,
          links: [first.link, second.link],
          overlap: { from: asIso(Math.max(first.start, second.start)), to: asIso(Math.min(first.end, second.end)) },
        });
        if (matches.length > q.limit) break outer;
      }
    }
  }
  return { matches: g.cap(matches, q.limit), unknown_dates };
}

async function members(g: Neighborhood, network: Request<'monitor'>['network']): Promise<string[]> {
  if ('ids' in network) return g.resolve(network.ids);
  if ('list' in network) {
    const [root] = await g.resolve([network.list]);
    if ((await getEntity(g.tx, root!))?.kind !== 'list') throw badRequest('Choose a list.');
    const items = await foldEdgePage(g.tx, { root: root!, dir: 'out', predicates: ['includes'], limit: 501, after: null });
    return g.cap(items, 500).map((r) => r.other!);
  }
  const [root] = await g.resolve([network.from]);
  const visited = new Set([root!]);
  let frontier = [root!];
  for (let i = 0; i < network.depth && frontier.length; i++) {
    const links = await g.links(frontier, network.dir, network.predicates);
    frontier = [];
    for (const link of links)
      if (!visited.has(link.next)) {
        frontier.push(link.next);
        visited.add(link.next);
      }
  }
  visited.delete(root!);
  return [...visited];
}

/** When the date a link now starts or ends on was first recorded by any source that still says so, by claim id.
 * The source shown can change to one that only confirms what another said before. */
async function firstRecorded(tx: Tx, links: Link[], date: 'valid_from' | 'valid_to'): Promise<Map<string, number>> {
  if (!links.length) return new Map();
  const rows = await tx<{ id: string; at: Date }[]>`
    select w.id::text as id, min(coalesce(${date === 'valid_to' ? tx`c.end_recorded_at` : tx`c.start_recorded_at`}, c.updated_at)) as at
    from unnest(${links.map((l) => l.row.claim_id)}::bigint[], ${links.map((l) => l.at)}::text[], ${links.map((l) => l.next)}::text[]) as x(claim, subject, object)
    join claim w on w.id = x.claim
    cross join lateral (select x.subject as id union all select member from entity_merge where root = x.subject) s
    cross join lateral (select x.object as id union all select member from entity_merge where root = x.object) o
    cross join lateral (
      select c.retract, c.valid_from, c.valid_to, c.start_recorded_at, c.end_recorded_at, c.updated_at, c.object_id, c.value
      from claim c where c.subject = s.id and c.predicate = w.predicate and c.object_id = o.id offset 0
    ) c
    where not c.retract and c.${tx(date)} = w.${tx(date)} and rebox_episode(c.object_id, c.value) = rebox_episode(w.object_id, w.value)
    group by w.id`;
  return new Map(rows.map((r) => [r.id, r.at.getTime()]));
}

/** A live view of events on still-visible links. 'since' is the time we could first
 * report an event (the later of occurrence and recording), 'during' its actual date. */
async function monitor(g: Neighborhood, q: Request<'monitor'>, now: number): Promise<Match[]> {
  g.check([q.predicate]);
  const links = await g.links(await members(g, q.network), 'out', [q.predicate]);
  const [lo, hi] = bounds(q.during);
  const since = q.since ? isoToMs(q.since) : -Infinity;
  const recorded = q.event === 'updated' ? new Map<string, number>() : await firstRecorded(g.tx, links, q.event === 'ended' ? 'valid_to' : 'valid_from');
  const matches: Match[] = [];
  for (const link of links) {
    const f = link.row;
    const at = (q.event === 'ended' ? f.valid_to : q.event === 'started' ? f.valid_from : f.updated_at)?.getTime();
    if (at === undefined || at < lo || at > hi || at > now) continue;
    const noticed = Math.max(at, recorded.get(f.claim_id) ?? f.updated_at.getTime());
    if (noticed <= since || noticed > now) continue;
    matches.push({ entity: link.at, event_at: asIso(at), noticed_at: asIso(noticed), links: [link] });
  }
  return g.cap(
    matches.sort((a, b) => cmp(b.event_at!, a.event_at!) || cmp(b.noticed_at!, a.noticed_at!) || cmp(a.entity, b.entity)),
    q.limit,
  );
}

/** Follow a small set of named paths. Retain one witness per result in the
 * order the caller supplied. A shared prefix is read just once. */
async function discover(g: Neighborhood, vocab: Vocab, q: z.infer<typeof traversal>) {
  for (const route of q.paths) for (const s of route) g.check(s.predicates);
  const start = new Map<string, Match>();
  if (typeof q.from === 'string') {
    const [entity] = await g.resolve([q.from]);
    start.set(entity!, { entity: entity!, links: [] });
  } else {
    const page = await runQuery(g.tx, planQuery({ ...q.from, limit: 100, explain: true }, vocab));
    if (page.next) g.truncated = true;
    for (const row of page.results) start.set(row.id, { entity: row.id, seed: row.facts, links: [] });
  }
  const cache = new Map<string, Map<string, Match>>();
  const found = new Map<string, Match>();
  for (const route of q.paths) {
    let frontier = start;
    let prefix = '';
    for (const s of route) {
      prefix += JSON.stringify(s);
      const known = cache.get(prefix);
      if (known) {
        frontier = known;
        continue;
      }
      const next = new Map<string, Match>();
      for (const link of await g.links([...frontier.keys()], s.dir, s.predicates)) {
        if (next.has(link.next)) continue;
        const prev = frontier.get(link.at)!;
        if (prev.links.some((l) => l.at === link.next)) continue;
        next.set(link.next, { entity: link.next, links: [...prev.links, link], seed: prev.seed });
      }
      frontier = next;
      cache.set(prefix, next);
    }
    for (const [id, item] of frontier) {
      if (!found.has(id) && (!q.kinds || q.kinds.includes(id.split(':')[1]!))) found.set(id, item);
    }
  }
  return g.cap([...found.values()], q.limit);
}

/** Convert only the selected paths to public Facts, retaining their original direction. */
async function present(tx: Tx, matches: Match[]) {
  const links = matches.flatMap((m) => m.links);
  const rows = links.map(({ row, dir }) => (dir === 'out' ? row : { ...row, root: row.other!, other: row.root }));
  const facts = await toFacts(tx, rows, 'out');
  const byId = new Map<string, EntityRef>();
  for (const f of facts) {
    byId.set(f.subject.id, f.subject);
    if (f.object) byId.set(f.object.id, f.object);
  }
  const missing = matches.map((r) => r.entity).filter((id) => !byId.has(id));
  if (missing.length) for (const [id, ref] of await entityRefs(tx, missing)) byId.set(id, ref);
  let offset = 0;
  return matches.map(({ entity, related, links, seed, ...rest }) => {
    const proof = facts.slice(offset, offset + links.length);
    offset += links.length;
    return { entity: byId.get(entity)!, ...(related ? { related: byId.get(related)! } : {}), ...rest, facts: seed ? [...seed, ...proof] : proof };
  });
}

/** One batch per requested context column. Extra links never change who matched.
 * Keep them separate from the paths that established the answer. */
async function withContext<T extends { entity: EntityRef }>(g: Neighborhood, matches: T[], include?: z.infer<typeof step>[]) {
  if (!include?.length) return matches;
  const items = new Map<string, Link[]>();
  for (const s of include) {
    g.check(s.predicates);
    const links = await g.links(
      matches.map((m) => m.entity.id),
      s.dir,
      s.predicates,
    );
    for (const l of links) {
      const group = items.get(l.at) ?? [];
      if (group.length < 12) group.push(l);
      else g.truncated = true;
      items.set(l.at, group);
    }
  }
  const extra = await present(
    g.tx,
    matches.map(({ entity }) => ({ entity: entity.id, links: items.get(entity.id) ?? [] })),
  );
  return matches.map((m, i) => ({ ...m, context: extra[i]!.facts }));
}

/** `asOf` stands in for the time of the transaction (tests with a clock of their own). */
export async function graphOperation(tx: Tx, vocab: Vocab, q: GraphRequest, asOf?: Date) {
  const g = new Neighborhood(tx, vocab);
  const at = asOf ?? (await tx<[{ at: Date }]>`select now() as at`)[0].at;
  const now = at.getTime();
  const base = { op: q.op, as_of: asIso(now) };
  let matches: Match[];
  let unknown_dates = 0;
  if ('predicates' in q && q.predicates) g.check(q.predicates);
  switch (q.op) {
    case 'discover': {
      if ('paths' in q) {
        matches = await discover(g, vocab, q);
        const results = await withContext(g, await present(tx, matches), q.include);
        return { ...base, results, truncated: g.truncated };
      }
      const { op, include, ...spec } = q;
      const result = await runQuery(tx, planQuery({ ...spec, explain: true }, vocab));
      const rows = result.results.map(({ reasons, facts, ...entity }) => ({ entity, reasons, facts }));
      const results = await withContext(g, rows, include);
      return { ...base, results, next: result.next, truncated: g.truncated };
    }
    case 'shared':
      matches = await shared(g, q);
      break;
    case 'path':
      matches = await path(g, q);
      break;
    case 'similar':
      matches = await similar(g, q);
      break;
    case 'overlap':
      ({ matches, unknown_dates } = await overlap(g, q, now));
      break;
    case 'monitor':
      matches = await monitor(g, q, now);
      break;
  }
  return { ...base, results: await present(tx, matches), truncated: g.truncated, unknown_dates };
}
