import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationNodeDatum } from 'd3-force';
import type { Graph } from './graph';

export interface Point {
  x: number;
  y: number;
}
export type Places = ReadonlyMap<string, Point>;

interface Body extends SimulationNodeDatum {
  id: string;
  size: number;
}

/**
 * Places every entry. Those already on screen (`now`) start where they are and hold on to it, so
 * opening one entry does not reshuffle the rest; new ones start beyond the entry they came from.
 */
export function settle(graph: Graph, now: Places, aspect: number): Map<string, Point> {
  const seeded = new Map<string, number>();
  const degree = new Map<string, number>();
  for (const l of graph.links) for (const id of [l.source, l.target]) degree.set(id, (degree.get(id) ?? 0) + 1);
  const at = new Map<string, Point>();
  let alone = now.size;
  const centre = (n: { from: string | null }) => !graph.loose && !n.from;
  const bodies: Body[] = graph.nodes.map((n) => {
    let p = now.get(n.id);
    if (!p && centre(n)) p = { x: 0, y: 0 };
    if (!p && !n.from) {
      const r = 95 * Math.sqrt(alone);
      p = { x: Math.cos(alone * 2.4) * r, y: Math.sin(alone * 2.4) * r };
      alone++;
    }
    if (!p) {
      const from = at.get(n.from!) ?? { x: 0, y: 0 };
      const i = seeded.get(n.from!) ?? 0;
      seeded.set(n.from!, i + 1);
      const out = Math.hypot(from.x, from.y) > 1 ? Math.atan2(from.y, from.x) : null;
      const a = out === null ? i * 2.4 - 0.9 : out + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.45;
      const r = 130 + i * 4;
      p = { x: from.x + Math.cos(a) * r, y: from.y + Math.sin(a) * r };
    }
    at.set(n.id, p);
    return { id: n.id, size: centre(n) ? 66 : (degree.get(n.id) ?? 0) > 2 ? 58 : 50, x: p.x, y: p.y, ...(centre(n) ? { fx: 0, fy: 0 } : {}) };
  });
  const kept = graph.nodes.filter((n) => now.has(n.id)).length;
  const wide = Math.min(2.2, Math.max(0.5, aspect));
  const sim = forceSimulation<Body>(bodies)
    .alpha(kept > 1 ? 0.5 : 1)
    .force(
      'link',
      forceLink<Body, { source: string | Body; target: string | Body }>(graph.links.map((l) => ({ source: l.source, target: l.target })))
        .id((d) => d.id)
        .distance((l) => 105 + Math.min(130, 5 * Math.max(degree.get((l.source as Body).id) ?? 0, degree.get((l.target as Body).id) ?? 0)))
        .strength(0.5),
    )
    .force('charge', forceManyBody<Body>().strength((d) => (d.fx === 0 ? -900 : -320)).distanceMax(600))
    .force('collide', forceCollide<Body>((d) => d.size).iterations(3))
    .force('x', forceX<Body>((d) => now.get(d.id)?.x ?? 0).strength((d) => (kept > 1 && now.has(d.id) ? 0.12 : 0.05 / wide)))
    .force('y', forceY<Body>((d) => now.get(d.id)?.y ?? 0).strength((d) => (kept > 1 && now.has(d.id) ? 0.12 : 0.05 * wide)))
    .stop();
  const ticks = Math.ceil(Math.log(sim.alphaMin() / sim.alpha()) / Math.log(1 - sim.alphaDecay()));
  sim.tick(ticks);
  return new Map(bodies.map((b) => [b.id, { x: Math.round(b.x!), y: Math.round(b.y!) }]));
}
