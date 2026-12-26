/** The small charts on the bots pages: one series each, in the graph's colour. */
import { useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';

/** A 48-point (or any) sparkline: 2px line over a 10% wash. Values only, no axes. */
export function Sparkline({ values, width = 120, height = 26, label }: { values: number[]; width?: number; height?: number; label: string }) {
  const max = Math.max(1, ...values);
  const n = values.length;
  const x = (i: number) => (n <= 1 ? width : (i / (n - 1)) * (width - 2) + 1);
  const y = (v: number) => height - 2 - (v / max) * (height - 5);
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const total = values.reduce((a, b) => a + b, 0);
  return (
    <svg className="spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      <title>{label}</title>
      <line x1={0} x2={width} y1={height - 1.5} y2={height - 1.5} className="axis" />
      {total > 0 && (
        <>
          <path d={`${line}L${x(n - 1).toFixed(1)},${height - 1.5}L${x(0).toFixed(1)},${height - 1.5}Z`} className="wash" />
          <path d={line} className="line" />
        </>
      )}
    </svg>
  );
}

export interface ColumnDatum {
  key: string;
  label: string;
  value: number;
}

/** Columns over time on the graph's colour, under what they add up to. Hovering a column reads it out instead. */
export function Columns({ data, unit, over, ticks }: { data: ColumnDatum[]; unit: (n: number) => string; over: string; ticks: (i: number) => string | null }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.value));
  const total = data.reduce((a, d) => a + d.value, 0);
  const on = hover !== null ? data[hover] : null;
  return (
    <figure className="columns" style={{ '--n': data.length } as CSSProperties} onMouseLeave={() => setHover(null)}>
      <figcaption>
        <b className="num">{(on?.value ?? total).toLocaleString('en-US')}</b> {unit(on?.value ?? total)}, {on ? on.label : over}
      </figcaption>
      <div className="columns-plot" aria-hidden="true">
        {data.map((d, i) => (
          <span key={d.key} data-on={hover === i || undefined} onMouseEnter={() => setHover(i)}>
            {d.value > 0 && <i style={{ height: `${(d.value / max) * 100}%` }} />}
          </span>
        ))}
      </div>
      <div className="columns-ticks" aria-hidden="true">
        {data.map((d, i) => {
          const tick = ticks(i);
          return tick && <span key={d.key} style={{ left: `${(i / data.length) * 100}%` }}>{tick}</span>;
        })}
      </div>
    </figure>
  );
}

/** Horizontal bars for a ranked list (e.g. facts by field), value printed at the tip. */
export function HBars({ rows, label }: { rows: { key: string; label: string; value: number; to?: string }[]; label: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="hbars" aria-label={label}>
      {rows.map((r) => (
        <li key={r.key}>
          <span className="k" title={r.label}>
            {r.to ? <Link to={r.to}>{r.label}</Link> : r.label}
          </span>
          <span className="track">
            <i style={{ width: `${Math.max(1, (r.value / max) * 100)}%` }} />
          </span>
          <span className="v num">{r.value.toLocaleString('en-US')}</span>
        </li>
      ))}
    </ul>
  );
}
