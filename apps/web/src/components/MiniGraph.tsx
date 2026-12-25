/** A still picture of an entry among its nearest links, leading to the graph. */
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import type { EntityRef, EntityView } from '../api';
import { edgeTotal } from '../lib/facts';
import { avatarOf, displayName, initials, plural } from '../lib/format';
import { graphPath } from './bits';

const W = 320;
const H = 230;
const MOST = 14;

type Pictured = Pick<EntityRef, 'id' | 'name'> & Parameters<typeof avatarOf>[0];

function Dot({ entity, x, y, r, clip }: { entity: Pictured; x: number; y: number; r: number; clip: string }) {
  const [broken, setBroken] = useState(false);
  const src = broken ? null : avatarOf(entity);
  return (
    <g transform={`translate(${x.toFixed(1)} ${y.toFixed(1)})`}>
      <circle r={r + 2} className="mini-ring" />
      <circle r={r} className="mini-dot" />
      {!src && (
        <text dy="0.36em" textAnchor="middle" fontSize={r * 0.8}>
          {initials(displayName(entity))}
        </text>
      )}
      {src && (
        <>
          <clipPath id={clip}>
            <circle r={r} />
          </clipPath>
          <image href={src} x={-r} y={-r} width={r * 2} height={r * 2} clipPath={`url(#${clip})`} preserveAspectRatio="xMidYMid slice" onError={() => setBroken(true)} />
        </>
      )}
    </g>
  );
}

export function MiniGraph({ view }: { view: EntityView }) {
  const id = useId().replace(/:/g, '');
  const total = edgeTotal(view);
  const others = [...new Map([...view.facts.flatMap((f) => f.object ?? []), ...view.incoming.map((f) => f.subject)].map((o) => [o.id, o])).values()];
  if (others.length < 2) return null;
  const shown = others.sort((a, b) => Number(Boolean(avatarOf(b))) - Number(Boolean(avatarOf(a)))).slice(0, MOST);
  const at = shown.map((_, i) => {
    const a = (i / shown.length) * Math.PI * 2 - 0.9;
    const near = i % 2 ? (shown.length > 7 ? 0.62 : 0.84) : 1;
    return { x: W / 2 + Math.cos(a) * 128 * near, y: H / 2 + Math.sin(a) * 86 * near };
  });
  return (
    <Link to={graphPath(view.id)} className="mini-graph" aria-label={`${plural(total, 'link')}, open the graph`}>
      <svg viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
        {at.map((p, i) => (
          <line key={i} x1={W / 2} y1={H / 2} x2={p.x} y2={p.y} />
        ))}
        {shown.map((o, i) => (
          <Dot key={o.id} entity={o} x={at[i]!.x} y={at[i]!.y} r={14} clip={`${id}-${i}`} />
        ))}
        <Dot entity={view} x={W / 2} y={H / 2} r={24} clip={`${id}-c`} />
      </svg>
    </Link>
  );
}
