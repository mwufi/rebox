/** Entries by their pictures: covers, logos, faces. */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { avatarOf, displayName } from '../lib/format';
import type { DataRow } from '../ui';

export function Gallery({ label, rows, subtitle, hasMore, loading, onLoadMore, hrefOf }: { label: string; rows: DataRow[]; subtitle: (row: DataRow) => string; hasMore: boolean; loading: boolean; onLoadMore: () => void; hrefOf: (row: DataRow) => string }) {
  const [tall, setTall] = useState(false);
  const measured = useRef(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!hasMore || loading || typeof IntersectionObserver !== 'function') return;
    const seen = new IntersectionObserver((e) => e[0]?.isIntersecting && onLoadMore(), { rootMargin: '800px' });
    seen.observe(end.current!);
    return () => seen.disconnect();
  }, [hasMore, loading, onLoadMore, rows.length]);

  return (
    <div className="gallery" data-tall={tall || undefined}>
      <ul aria-label={label}>
        {rows.map((row) => (
          <li key={row.id}>
            <Link to={hrefOf(row)}>
              <Picture
                row={row}
                onSize={(isTall) => {
                  // The first picture decides the shape of them all.
                  if (measured.current) return;
                  measured.current = true;
                  setTall(isTall);
                }}
              />
              <span className="gallery-name">{displayName(row.entity)}</span>
              <span className="gallery-sub">{subtitle(row)}</span>
            </Link>
          </li>
        ))}
      </ul>
      <div ref={end} />
    </div>
  );
}

function Picture({ row, onSize }: { row: DataRow; onSize: (tall: boolean) => void }) {
  const [broken, setBroken] = useState(false);
  const src = avatarOf(row.entity);
  return (
    <span className="gallery-pic">
      <span aria-hidden="true">{displayName(row.entity)}</span>
      {src && !broken && <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBroken(true)} onLoad={(e) => onSize(e.currentTarget.naturalHeight > e.currentTarget.naturalWidth * 1.25)} />}
    </span>
  );
}
