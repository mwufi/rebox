/** Draws a graph that can be moved, zoomed and rearranged. What a click means is up to the page. */
import { Maximize, Minus, Plus } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { roleOf, tieText, type PredicateIndex } from '../lib/facts';
import { displayName, kindLabel } from '../lib/format';
import type { GNode, Graph } from '../lib/graph';
import { settle, type Places, type Point } from '../lib/graphLayout';
import { useMedia } from '../lib/useMedia';
import { Avatar, IconButton, PrivateMark } from '../ui';

interface Camera extends Point {
  k: number;
}
interface Scene {
  at: Places;
  cam: Camera;
}

const MIN = 0.25;
const MAX = 2.5;
const MS = 420;
const clamp = (k: number) => Math.min(MAX, Math.max(MIN, k));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** The camera that shows every place inside the part of the canvas nothing covers. */
function fit(at: Places, size: { w: number; h: number }, covered: { right: number; bottom: number }): Camera {
  const w = Math.max(160, size.w - covered.right);
  const h = Math.max(160, size.h - covered.bottom);
  const xs = [...at.values()].map((p) => p.x);
  const ys = [...at.values()].map((p) => p.y);
  const [x0, x1] = [Math.min(...xs) - 70, Math.max(...xs) + 70];
  const [y0, y1] = [Math.min(...ys) - 44, Math.max(...ys) + 64];
  const k = Math.max(MIN, Math.min(1.6, w / (x1 - x0), h / (y1 - y0)));
  return { k, x: w / 2 - (k * (x0 + x1)) / 2, y: h / 2 - (k * (y0 + y1)) / 2 };
}

export function GraphCanvas({
  graph,
  label,
  opened,
  selected,
  busy,
  fresh,
  covered,
  preds,
  onPick,
  inPage,
  children,
}: {
  graph: Graph;
  label: string;
  opened: ReadonlySet<string>;
  selected: string | null;
  /** Entries whose links are on their way. */
  busy: ReadonlySet<string>;
  /** Entries that changed a moment ago. */
  fresh?: ReadonlySet<string>;
  /** Space a panel takes from the canvas. */
  covered: { right: number; bottom: number };
  preds?: PredicateIndex;
  onPick: (node: GNode) => void;
  /** Part of a longer page, which goes on scrolling over it. */
  inPage?: boolean;
  children?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 900, h: 600 });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => e && setSize({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const still = useMedia('(prefers-reduced-motion: reduce)');
  const [scene, setScene] = useState<Scene | null>(null);
  const now = useRef<Scene | null>(null);
  const goal = useRef<Places>(new Map());
  const frame = useRef(0);
  const put = useCallback((s: Scene) => {
    now.current = s;
    setScene(s);
  }, []);
  const go = useCallback(
    (at: Places, cam: Camera, from: ReadonlyMap<string, string | null>) => {
      cancelAnimationFrame(frame.current);
      const start = now.current;
      if (!start || still || document.hidden) return put({ at, cam });
      const begin = performance.now();
      const startAt = (id: string): Point => start.at.get(id) ?? start.at.get(from.get(id) ?? '') ?? at.get(id)!;
      const step = (t: number) => {
        const p = Math.min(1, Math.max(0, (t - begin) / MS));
        const e = 1 - (1 - p) ** 3;
        put({
          at: new Map([...at].map(([id, to]) => [id, { x: mix(startAt(id).x, to.x, e), y: mix(startAt(id).y, to.y, e) }])),
          cam: { k: mix(start.cam.k, cam.k, e), x: mix(start.cam.x, cam.x, e), y: mix(start.cam.y, cam.y, e) },
        });
        if (p < 1) frame.current = requestAnimationFrame(step);
      };
      frame.current = requestAnimationFrame(step);
    },
    [put, still],
  );
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  /** The person moved the picture and has asked for nothing since, so it is not moved from under them. */
  const moved = useRef(false);
  const drawn = useRef('');
  const shape = useMemo(() => JSON.stringify([graph.nodes.map((n) => n.id), graph.links.map((l) => l.id)]), [graph]);
  useLayoutEffect(() => {
    const grown = drawn.current !== '' && drawn.current !== shape;
    if (drawn.current !== shape) {
      goal.current = settle(graph, goal.current, size.w / size.h);
      drawn.current = shape;
    }
    const cam = grown && moved.current && now.current ? now.current.cam : fit(goal.current, size, covered);
    go(goal.current, cam, new Map(graph.nodes.map((n) => [n.id, n.from])));
  }, [shape, size.w, size.h, covered.right, covered.bottom, go]);

  const zoom = useCallback(
    (by: number, x?: number, y?: number) => {
      const s = now.current;
      if (!s) return;
      moved.current = true;
      cancelAnimationFrame(frame.current);
      const [cx, cy] = [x ?? size.w / 2, y ?? size.h / 2];
      const k = clamp(s.cam.k * by);
      const r = k / s.cam.k;
      put({ at: goal.current, cam: { k, x: cx - (cx - s.cam.x) * r, y: cy - (cy - s.cam.y) * r } });
    },
    [put, size.w, size.h],
  );
  const pan = useCallback(
    (dx: number, dy: number) => {
      const s = now.current;
      if (!s) return;
      moved.current = true;
      cancelAnimationFrame(frame.current);
      put({ at: goal.current, cam: { ...s.cam, x: s.cam.x + dx, y: s.cam.y + dy } });
    },
    [put],
  );

  // React listens for wheel events passively, which cannot stop the page from zooming.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as Element).closest('.graph-panel') || (inPage && !e.ctrlKey && !e.metaKey)) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
      else pan(-e.deltaX, -e.deltaY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoom, pan, inPage]);

  const fingers = useRef(new Map<number, Point>());
  const held = useRef<{ id: string | null; moved: boolean; x: number; y: number }>({ id: null, moved: false, x: 0, y: 0 });
  const down = (e: PointerEvent<HTMLDivElement>) => {
    const el = e.target as Element;
    if (e.button !== 0 || el.closest('.graph-panel, .graph-tools, .graph-kinds')) return;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    held.current = { id: el.closest<HTMLElement>('[data-node]')?.dataset.node ?? null, moved: false, x: e.clientX, y: e.clientY };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const last = fingers.current.get(e.pointerId);
    if (!last) return;
    const h = held.current;
    if (!h.moved && Math.hypot(e.clientX - h.x, e.clientY - h.y) < 5) return;
    if (!h.moved) {
      h.moved = true;
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
    const next = { x: e.clientX, y: e.clientY };
    const other = [...fingers.current].find(([id]) => id !== e.pointerId)?.[1];
    fingers.current.set(e.pointerId, next);
    if (other) {
      const r = box.current!.getBoundingClientRect();
      zoom(Math.hypot(next.x - other.x, next.y - other.y) / Math.max(1, Math.hypot(last.x - other.x, last.y - other.y)), (next.x + other.x) / 2 - r.left, (next.y + other.y) / 2 - r.top);
      pan((next.x - last.x) / 2, (next.y - last.y) / 2);
    } else if (h.id && now.current) {
      const p = goal.current.get(h.id);
      if (!p) return;
      const k = now.current.cam.k;
      goal.current = new Map(goal.current).set(h.id, { x: p.x + (next.x - last.x) / k, y: p.y + (next.y - last.y) / k });
      pan(0, 0);
    } else pan(next.x - last.x, next.y - last.y);
  };
  const up = (e: PointerEvent<HTMLDivElement>) => void fingers.current.delete(e.pointerId);

  const [hover, setHover] = useState<string | null>(null);
  const focus = graph.nodes.some((n) => n.id === hover) ? hover : graph.nodes.some((n) => n.id === selected) ? selected : null;
  const near = useMemo(() => {
    if (!focus) return null;
    const ids = new Set([focus]);
    for (const l of graph.links) {
      if (l.source === focus) ids.add(l.target);
      if (l.target === focus) ids.add(l.source);
    }
    return ids;
  }, [focus, graph]);
  const words = useMemo(() => {
    const said = graph.links
      .filter((l) => l.facts.length > 0 && (l.source === focus || l.target === focus))
      .map((l) => ({ ...l, text: tieText({ facts: l.facts.map((fact) => ({ label: roleOf(fact.predicate, preds), fact })) }) }));
    // The same words on every line of a hub say nothing.
    return said.length > 14 || (said.length > 3 && new Set(said.map((l) => l.text)).size === 1) ? [] : said;
  }, [focus, graph, preds]);

  const cam = scene?.cam ?? { x: 0, y: 0, k: 1 };
  const place = (id: string) => scene?.at.get(id);
  return (
    <div
      ref={box}
      className="graph-canvas"
      data-in-page={inPage || undefined}
      data-dim={near ? '' : undefined}
      data-loose={graph.loose || undefined}
      data-far={cam.k < 0.6 ? '' : undefined}
      style={{ '--inv': 1 / Math.min(1, cam.k) } as CSSProperties}
      onClickCapture={(e) => !held.current.moved && (e.target as Element).closest('button') && (moved.current = false)}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    >
      {scene && (
        <>
          <svg className="graph-lines" aria-hidden="true">
            <g transform={`translate(${cam.x} ${cam.y}) scale(${cam.k})`}>
              {graph.links.map((l) => {
                const [a, b] = [place(l.source), place(l.target)];
                return a && b && <line key={l.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y} data-near={l.source === focus || l.target === focus || undefined} />;
              })}
              {words.map((l) => {
                const [a, b] = [place(l.source), place(l.target)];
                return (
                  a && b && Math.hypot(a.x - b.x, a.y - b.y) * cam.k > 170 && (
                    <text key={l.id} x={(a.x + b.x) / 2} y={(a.y + b.y) / 2} dy="0.35em" textAnchor="middle">
                      {l.text.length > 28 ? `${l.text.slice(0, 27)}…` : l.text}
                    </text>
                  )
                );
              })}
            </g>
          </svg>
          <div className="graph-nodes" role="group" aria-label={label} style={{ transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.k})` }}>
            {graph.nodes.map((n) => {
              const p = place(n.id);
              if (!p) return null;
              const rest = n.more ? `+${(n.more.total - n.more.shown).toLocaleString('en-US')}${n.more.capped ? '+' : ''}` : '';
              const centre = !graph.loose && n.from === null;
              const size = centre ? 60 : opened.has(n.id) ? 44 : 34;
              return (
                <button
                  key={n.id}
                  type="button"
                  className="graph-node"
                  data-node={n.id}
                  data-more={n.more ? '' : undefined}
                  data-near={near?.has(n.id) || undefined}
                  data-main={centre || opened.has(n.id) || undefined}
                  data-fresh={fresh?.has(n.id) || undefined}
                  data-selected={selected === n.id || undefined}
                  aria-busy={busy.has(n.more?.key ?? n.id) || undefined}
                  aria-expanded={n.more || inPage ? undefined : opened.has(n.id)}
                  aria-label={n.more ? `${rest} more ${kindLabel(n.more.kind)}` : `${displayName(n.entity)}, ${kindLabel(n.entity.kind, 1)}`}
                  style={{ transform: `translate(${p.x}px, ${p.y}px) translate(-50%, -50%)` }}
                  onClick={() => !held.current.moved && onPick(n)}
                  onKeyDown={() => (held.current.moved = false)}
                  onPointerEnter={(e) => e.pointerType === 'mouse' && setHover(n.id)}
                  onPointerLeave={() => setHover(null)}
                  onFocus={(e) => e.currentTarget.matches(':focus-visible') && setHover(n.id)}
                  onBlur={() => setHover(null)}
                >
                  {n.more ? <span className="node-more">{rest}</span> : <Avatar entity={n.entity} size={size} />}
                  {!n.more && <span className="node-name">{displayName(n.entity)} <PrivateMark id={n.entity.id} /></span>}
                </button>
              );
            })}
          </div>
        </>
      )}
      <div className="graph-tools">
        <IconButton variant="frame" label="Zoom in" icon={<Plus size={16} />} onClick={() => zoom(1.3)} />
        <IconButton variant="frame" label="Zoom out" icon={<Minus size={16} />} onClick={() => zoom(1 / 1.3)} />
        <IconButton variant="frame" label="Fit" icon={<Maximize size={15} />} onClick={() => go(goal.current, fit(goal.current, size, covered), new Map())} />
      </div>
      {children}
    </div>
  );
}
