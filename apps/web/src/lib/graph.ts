/** The part of a graph on screen: one entry, plus the links of every entry opened from it. */
import type { EntityRef, EntityView, Fact } from '../api';
import { edgeCounts } from './facts';

export type Dir = 'out' | 'in';

/** Stands for the links of one kind that are not drawn yet. */
export interface More {
  key: string;
  owner: string;
  predicate: string;
  dir: Dir;
  /** The kind of entry these links lead to. */
  kind: string;
  /** Links of this group drawn so far, and in all. */
  shown: number;
  total: number;
  capped: boolean;
}

export interface GNode {
  id: string;
  entity: EntityRef;
  /** The entry whose links brought this one in. */
  from: string | null;
  more?: More;
}

export interface GLink {
  id: string;
  source: string;
  target: string;
  facts: Fact[];
}

export interface Graph {
  nodes: GNode[];
  links: GLink[];
  /** Has no centre: entries without a `from` find their own place. */
  loose?: boolean;
}

/** New entries drawn per kind of link at first, and per click on "+N". */
export const FIRST = 12;
export const STEP = 12;

const refOf = (view: EntityView): EntityRef => {
  const avatar = view.facts.find((f) => f.predicate === 'avatar')?.value;
  return { id: view.id, kind: view.kind, name: view.name, ...(typeof avatar === 'string' && /^https?:\/\//i.test(avatar) ? { avatar } : {}) };
};

/**
 * `views[0]` is the centre; the rest were opened, in that order. An opened entry that nothing on
 * screen leads to any more is left out. Entries already drawn never count against a group's share.
 */
export function buildGraph(views: EntityView[], shown: Record<string, number> = {}, extra: Record<string, Fact[]> = {}): Graph {
  const nodes = new Map<string, GNode>();
  const links = new Map<string, GLink>();
  const link = (a: string, b: string, fact: Fact | null) => {
    const id = a < b ? `${a}|${b}` : `${b}|${a}`;
    const cur = links.get(id);
    if (!cur) links.set(id, { id, source: a, target: b, facts: fact ? [fact] : [] });
    else if (fact && !cur.facts.some((f) => f.predicate === fact.predicate)) cur.facts.push(fact);
  };
  for (const [i, view] of views.entries()) {
    if (i === 0) nodes.set(view.id, { id: view.id, entity: refOf(view), from: null });
    if (!nodes.has(view.id)) continue;
    const counts = edgeCounts(view);
    const groups = new Map<string, { dir: Dir; predicate: string; edges: { other: EntityRef; fact: Fact }[] }>();
    const add = (dir: Dir, other: EntityRef, fact: Fact) => {
      if (other.id === view.id) return;
      const key = `${view.id}|${dir}|${fact.predicate}`;
      const g = groups.get(key) ?? { dir, predicate: fact.predicate, edges: [] };
      if (!g.edges.some((e) => e.other.id === other.id)) g.edges.push({ other, fact });
      groups.set(key, g);
    };
    for (const f of view.facts) if (f.object) add('out', f.object, f);
    for (const f of view.incoming) add('in', f.subject, f);
    for (const [key, facts] of Object.entries(extra)) {
      if (!key.startsWith(`${view.id}|`)) continue;
      const dir = key.slice(view.id.length + 1).split('|')[0] as Dir;
      for (const f of facts) add(dir, dir === 'out' ? f.object! : f.subject, f);
    }
    for (const [key, { dir, predicate, edges }] of groups) {
      const known = edges.filter((e) => nodes.has(e.other.id));
      const fresh = edges.filter((e) => !nodes.has(e.other.id)).slice(0, shown[key] ?? FIRST);
      for (const { other, fact } of [...known, ...fresh]) {
        if (!nodes.has(other.id)) nodes.set(other.id, { id: other.id, entity: other, from: view.id });
        link(view.id, other.id, fact);
      }
      const drawn = known.length + fresh.length;
      const total = Math.max(edges.length, counts[dir][predicate] ?? 0);
      if (total > drawn) {
        const more = { key, owner: view.id, predicate, dir, kind: edges[0]!.other.kind, shown: drawn, total, capped: view.counts_capped?.includes(predicate) ?? false };
        nodes.set(`more|${key}`, { id: `more|${key}`, entity: { id: `more|${key}`, kind: more.kind, name: null }, from: view.id, more });
        link(view.id, `more|${key}`, null);
      }
    }
  }
  return { nodes: [...nodes.values()], links: [...links.values()] };
}

/** Leaves out kinds of entry, and whatever only they led to. The centre always stays. */
export function withoutKinds(graph: Graph, hidden: ReadonlySet<string>): Graph {
  if (hidden.size === 0) return graph;
  const kept = graph.nodes.filter((n) => n.from === null || !hidden.has(n.entity.kind));
  const may = new Set(kept.map((n) => n.id));
  const links = graph.links.filter((l) => may.has(l.source) && may.has(l.target));
  const reached = new Set(kept.slice(0, 1).map((n) => n.id));
  for (let size = 0; size !== reached.size; ) {
    size = reached.size;
    for (const l of links) if (reached.has(l.source) || reached.has(l.target)) reached.add(l.source).add(l.target);
  }
  return { nodes: kept.filter((n) => reached.has(n.id)), links: links.filter((l) => reached.has(l.source)) };
}
