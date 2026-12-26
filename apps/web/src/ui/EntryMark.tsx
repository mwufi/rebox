import { memo } from 'react';

const inks = [
  ['#294b69', '#5685b0', '#b9d7f2'],
  ['#235955', '#4d9e8e', '#b2e0c7'],
  ['#6c3c32', '#c67753', '#f4cf99'],
  ['#483e73', '#8c80bc', '#d8caf7'],
  ['#744252', '#c27c89', '#f9cec1'],
  ['#485634', '#94a466', '#e8e4b0'],
] as const;

/** Distinguish namesakes without requiring portraits or fetching generated images.
 * The pattern stays with an entry when the name is corrected. */
export const EntryMark = memo(function EntryMark({ id, cover }: { id: string; cover: boolean }) {
  let seed = 0;
  for (const c of id) seed = (Math.imul(seed, 31) + c.charCodeAt(0)) >>> 0;
  const [dark, mid, light] = inks[seed % inks.length]!;
  const tilt = (((seed >>> 6) % 11) - 5) / 10;
  const bands = ['', ''];
  const n = 16;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const level = x + (y - n / 2) * tilt + 7 * (seed / 2 ** 32 - 0.5);
      if (level < 11) bands[level < 5 ? 0 : 1] += `M${x} ${y}h1v1h-1z`;
    }
  }
  return (
    <svg width="100%" height="100%" viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden="true">
      <rect width={16} height={16} fill={light} />
      <path fill={dark} d={bands[0]} />
      <path fill={mid} d={bands[1]} />
      {cover && <path d="M0 0h16v6H0zM1 0h1v16H1z" fill={dark} opacity=".9" />}
      {cover && <path d="M4 2h8v1H4zM4 4h5v1H4z" fill={light} />}
    </svg>
  );
});
