/** Whether a graph question can have an answer in a vocabulary, and which part of it cannot. Reads nothing. */
import { covers } from '../declare.js';
import { ApiError } from '../errors.js';
import { planQuery } from '../query.js';
import type { Vocab } from '../vocab.js';
import { relationships, type Direction } from './links.js';
import type { GraphRequest } from './operations.js';

export type Path = (string | number)[];
export interface Problem {
  path: Path;
  message: string;
}
type Kinds = ReadonlySet<string>;

const kindOf = (id: string) => new Set([id.split(':')[1] ?? '']);
const list = (kinds: Kinds) => [...kinds].join(' or ');

/** Follows the kinds of entry a question passes through. An entry's kind is the one in its id. */
export function graphProblems(q: GraphRequest, vocab: Vocab): Problem[] {
  const problems: Problem[] = [];
  const say = (path: Path, message: string) => void problems.push({ path, message });
  const links = new Map(relationships(vocab).map((p) => [p.id, p]));
  const every = (kinds: readonly string[]) => (kinds.includes('*') ? vocab.kinds : kinds);

  /** The kinds one step away. With `path`, says which predicates do not start at any of `from`. */
  function step(from: Kinds, dir: Direction, predicates: readonly string[] | undefined, path?: Path): Kinds {
    const next = new Set<string>();
    (predicates ?? [...links.keys()]).forEach((id, i) => {
      const p = links.get(id);
      if (!p) return path && say([...path, i], `unknown or unavailable relationship ${JSON.stringify(id)}`);
      const out = dir !== 'in' && [...from].some((k) => covers(p, k));
      const into = dir !== 'out' && (p.object_kind === '*' || from.has(p.object_kind!));
      if (out) for (const k of every([p.object_kind!])) next.add(k);
      if (into) for (const k of every(p.subject_kinds)) next.add(k);
      if (!out && !into && path && from.size) say([...path, i], `${id} does not go ${dir === 'both' ? 'from or to' : dir === 'out' ? 'from' : 'to'} ${list(from)}`);
    });
    return next;
  }

  function known(kinds: readonly string[] | undefined, reached: Kinds, path: Path): Kinds {
    kinds?.forEach((k, i) => {
      if (!vocab.kinds.has(k)) say([...path, i], `unknown kind ${JSON.stringify(k)}`);
      else if (reached.size && !reached.has(k)) say([...path, i], `these links lead to ${list(reached)}, not to ${k}`);
    });
    return kinds ? new Set(kinds) : reached;
  }

  /** A kind with filters, as `POST /v0/query` takes it. */
  function filtered(find: string, where: Extract<GraphRequest, { find: string }>['where'], path: Path): Kinds {
    if (!vocab.kinds.has(find)) {
      say([...path, 'find'], `unknown kind ${JSON.stringify(find)}`);
      return new Set();
    }
    try {
      planQuery({ find, where }, vocab);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      for (const d of err.details ?? []) say(d.index < 0 ? path : [...path, 'where', d.index], d.message);
    }
    where.forEach((f, i) => {
      if (!('edge' in f) || !f.edge.to) return;
      const p = vocab.predicates.get(f.edge.predicate);
      if (!p?.object_kind) return;
      const to = kindOf(f.edge.to);
      const fits = f.edge.dir === 'in' ? [...to].some((k) => covers(p, k)) : p.object_kind === '*' || to.has(p.object_kind);
      if (!fits) say([...path, 'where', i, 'edge', 'to'], `${p.id} does not link ${find} and ${list(to)}`);
    });
    return new Set([find]);
  }

  switch (q.op) {
    case 'shared': {
      if (q.from === q.to) say(['to'], 'choose two different entries');
      const [a, b] = [kindOf(q.from), kindOf(q.to)];
      step(new Set([...a, ...b]), q.dir, q.predicates, ['predicates']);
      const right = step(b, q.dir, q.predicates);
      const common = new Set([...step(a, q.dir, q.predicates)].filter((k) => right.has(k)));
      if (!common.size && !problems.length) say(['predicates'], `these links give ${list(a)} and ${list(b)} nothing in common`);
      known(q.kinds, common, ['kinds']);
      break;
    }
    case 'path': {
      const [start, end] = [kindOf(q.from), kindOf(q.to)];
      const seen = new Set<string>();
      let at: Kinds = start;
      for (let i = 0; i < q.depth; i++) {
        at = step(at, q.dir, q.predicates);
        at.forEach((k) => seen.add(k));
      }
      q.predicates?.forEach((id, i) => !links.has(id) && say(['predicates', i], `unknown or unavailable relationship ${JSON.stringify(id)}`));
      if (!problems.length && ![...end].some((k) => seen.has(k))) say(['predicates'], `these links do not lead from ${list(start)} to ${list(end)} in ${q.depth} steps`);
      break;
    }
    case 'similar':
      step(kindOf(q.from), q.dir, q.predicates, ['predicates']);
      known(q.kinds, new Set(), ['kinds']);
      break;
    case 'overlap': {
      if (!q.from && !q.via) say([], 'needs from, via or both');
      const p = links.get(q.predicate);
      if (!p) say(['predicate'], `unknown or unavailable relationship ${JSON.stringify(q.predicate)}`);
      if (p && q.from && !step(kindOf(q.from), 'out', [q.predicate]).size) say(['from'], `${p.id} does not go from ${list(kindOf(q.from))}`);
      if (p && q.via && !step(kindOf(q.via), 'in', [q.predicate]).size) say(['via'], `${p.id} does not go to ${list(kindOf(q.via))}`);
      break;
    }
    case 'monitor': {
      const n = q.network;
      let watched: Kinds;
      if ('list' in n) {
        if (!kindOf(n.list).has('list')) say(['network', 'list'], 'choose a list');
        watched = vocab.kinds;
      } else if ('ids' in n) {
        watched = new Set(n.ids.flatMap((id) => [...kindOf(id)]));
      } else {
        const seen = new Set<string>();
        let at: Kinds = kindOf(n.from);
        for (let i = 0; i < n.depth; i++) {
          at = step(at, n.dir, n.predicates);
          at.forEach((k) => seen.add(k));
        }
        n.predicates?.forEach((id, i) => !links.has(id) && say(['network', 'predicates', i], `unknown or unavailable relationship ${JSON.stringify(id)}`));
        if (!problems.length && !seen.size) say(['network', 'predicates'], `these links do not start at ${list(kindOf(n.from))}`);
        watched = seen;
      }
      if (watched.size) {
        if (!links.has(q.predicate)) say(['predicate'], `unknown or unavailable relationship ${JSON.stringify(q.predicate)}`);
        else if (!step(watched, 'out', [q.predicate]).size) say(['predicate'], `${q.predicate} does not go from ${list(watched)}`);
      }
      break;
    }
    case 'discover': {
      let found: Kinds;
      if ('paths' in q) {
        const start = typeof q.from === 'string' ? kindOf(q.from) : filtered(q.from.find, q.from.where, ['from']);
        const reached = new Set<string>();
        q.paths.forEach((route, r) => {
          let at = start;
          route.forEach((s, i) => (at = step(at, s.dir, s.predicates, ['paths', r, i, 'predicates'])));
          at.forEach((k) => reached.add(k));
        });
        found = known(q.kinds, reached, ['kinds']);
      } else {
        found = filtered(q.find, q.where, []);
      }
      q.include?.forEach((s, i) => step(found, s.dir, s.predicates, ['include', i, 'predicates']));
      break;
    }
  }
  return problems;
}
