/** A bounded, viewer-specific neighborhood. Never cut off the *claims* behind a link. */
import type { Tx } from '../db.js';
import { canonicalIds } from '../entities.js';
import { badRequest, notFound } from '../errors.js';
import { foldEdgePage, foldFacts, preferGenericPlans, type Dir, type FoldedRow } from '../fold.js';
import type { Vocab } from '../vocab.js';

export interface Link {
  at: string;
  next: string;
  dir: Dir;
  row: FoldedRow;
}

export type Direction = Dir | 'both';
const ROOTS = 600;
const STEPS = 12_000;
const HUBS = 12;
const EACH = 1_200;
export const reverse = (dir: Direction) => (dir === 'out' ? 'in' : dir === 'in' ? 'out' : 'both');

/** The links a graph question may follow. */
export const relationships = (vocab: Vocab) => [...vocab.predicates.values()].filter((p) => p.object_kind && !p.meta.hidden && p.id !== 'includes');

/** In paths, lists are not a relationship between their members. Never infer a social tie from a saved item. */
export class Neighborhood {
  truncated = false;
  private remaining = STEPS;
  private hubReads = HUBS;
  private readonly allowed: Set<string>;

  constructor(
    readonly tx: Tx,
    vocab: Vocab,
  ) {
    this.allowed = new Set(relationships(vocab).map((p) => p.id));
  }

  check(predicates: string[]) {
    for (const p of predicates) if (!this.allowed.has(p)) throw badRequest(`Unknown or unavailable relationship: ${p}`);
  }

  async resolve(ids: string[]) {
    const canonical = await canonicalIds(this.tx, ids);
    return ids.map((id) => {
      const root = canonical.get(id);
      if (!root) throw notFound('Entry not found.');
      return root;
    });
  }

  cap<T>(items: T[], count: number) {
    if (items.length > count) this.truncated = true;
    return items.slice(0, count);
  }

  async links(ids: string[], dir: Direction, predicates?: string[]): Promise<Link[]> {
    if (!ids.length) return [];
    if (predicates) this.check(predicates);
    const wanted = predicates ?? [...this.allowed];
    if (!wanted.length) return [];
    const roots = this.cap([...new Set(ids)], ROOTS);
    const links: Link[] = [];
    for (const side of dir === 'both' ? (['out', 'in'] as const) : [dir]) {
      if (this.remaining <= 0) {
        this.truncated = true;
        break;
      }
      const rows = await this.read(roots, side, wanted);
      for (const row of rows) {
        if (!row.other || row.other === row.root) continue;
        links.push({ at: row.root, next: row.other, dir: side, row });
      }
    }
    return links;
  }

  private async read(roots: string[], dir: Dir, predicates: string[]) {
    const tx = this.tx;
    await preferGenericPlans(tx);
    const anchor = dir === 'out' ? tx`c.subject` : tx`c.object_id`;
    // Probe at most a page per member. Ordinary entries share a batched fold. A very
    // popular entry gets its own index walk with the same cursor semantics as /edges.
    const cap = Math.min(EACH, Math.max(32, Math.ceil(this.remaining / roots.length)));
    const sizes = await tx<{ root: string; n: number }[]>`
      with roots(id) as (select unnest(${roots}::text[])), grp(root, member) as (
        select id,id from roots union all select r.id, m.member from roots r join entity_merge m on m.root = r.id
      )
      select g.root, count(*)::int as n from grp g cross join lateral (
        select 1 from claim c where ${anchor} = g.member and c.object_id is not null
          and c.predicate = any(${predicates}::text[]) limit ${cap + 1}
      ) s group by g.root order by g.root collate "C"`;
    const ordinary: string[] = [];
    const hubs: string[] = [];
    let bound = 0;
    for (const { root, n } of sizes) {
      if (n > cap) hubs.push(root);
      else if (bound + n <= this.remaining) {
        ordinary.push(root);
        bound += n;
      } else this.truncated = true;
    }
    const rows = await foldFacts(tx, { roots: ordinary, dir, edgesOnly: true, predicates });
    this.remaining -= rows.length;
    for (const root of hubs) {
      if (this.remaining <= 0 || this.hubReads-- <= 0) {
        this.truncated = true;
        break;
      }
      const limit = Math.min(this.remaining, EACH);
      const page = await foldEdgePage(tx, { root, dir, predicates, after: null, limit: limit + 1 });
      const kept = this.cap(page, limit);
      rows.push(...kept);
      this.remaining -= kept.length;
    }
    return rows;
  }
}
