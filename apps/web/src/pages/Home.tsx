import { Search } from 'lucide-react';
import { Link, Navigate } from 'react-router-dom';
import type { EntityRef } from '../api';
import { KindGlyph, Skel, entityPath } from '../components/bits';
import { useOpenSearch } from '../frame/Frame';
import { avatarOf, displayName, kindLabel, relativeTime } from '../lib/format';
import { useApi, useAsync, useTitle } from '../lib/hooks';
import { hostLabel } from '../lib/servers';
import { useSession } from '../lib/session';
import { useKindCounts, useStats } from '../lib/stats';
import { Avatar, EmptyState } from '../ui';

const RECENT = 12;
const PICTURES = 24;

interface Recent {
  entity: EntityRef;
  at: string;
}

/** The entries behind the newest changes, each once. */
function useRecent(lastSeq: number | undefined) {
  const client = useApi();
  return useAsync(lastSeq === undefined ? null : `home:recent:${lastSeq}`, async (signal): Promise<Recent[]> => {
    const { changes } = await client.changes({ after: Math.max(0, lastSeq! - 400), limit: 400, signal });
    const latest = new Map<string, string>();
    for (const c of [...changes].reverse()) if (c.subject && !latest.has(c.subject)) latest.set(c.subject, c.at);
    const top = [...latest].slice(0, RECENT * 2);
    const refs = await client.entities(
      top.map(([id]) => id),
      { signal },
    );
    // Answers come in request order with merges followed; unknown ids are left out, and then only matching ids are certain.
    const byId = new Map(refs.map((r) => [r.id, r]));
    const seen = new Set<string>();
    return top
      .flatMap(([id, at], i) => {
        const entity = refs.length === top.length ? refs[i] : byId.get(id);
        if (!entity || seen.has(entity.id)) return [];
        seen.add(entity.id);
        return [{ entity, at }];
      })
      .slice(0, RECENT);
  });
}

/** Pictures from the biggest kind that has enough of them. */
function usePictures(kinds: string[]) {
  const client = useApi();
  return useAsync(kinds.length ? `home:pictures:${kinds.join()}` : null, async (signal) => {
    for (const find of kinds.slice(0, 3)) {
      const { results } = await client.query({ find, where: [], limit: 60 }, { signal });
      const pictured = results.filter((r) => avatarOf(r));
      if (pictured.length >= 8) return pictured.slice(0, PICTURES);
    }
    return [];
  });
}

export function HomePage() {
  useTitle(null);
  const { card, server } = useSession();
  const openSearch = useOpenSearch();
  const stats = useStats();
  const kinds = useKindCounts();
  const recent = useRecent(stats.data?.last_seq);
  const pictures = usePictures(kinds.filter((k) => k.count).map((k) => k.kind));
  const total = kinds.reduce((n, k) => n + (k.count ?? 0), 0);
  const empty = stats.data !== undefined && total === 0;

  if (card?.needs_template && card.you.can?.manage) return <Navigate to="/start" replace />;

  return (
    <div className="home">
      <section className="home-hero">
        <h1>{card?.name ?? server.name ?? hostLabel(server, window.location.host)}</h1>
        {card?.description && <p>{card.description}</p>}
        {!empty && (
          <button type="button" className="home-search" onClick={openSearch}>
            <Search size={18} aria-hidden />
            Search
            <kbd>⌘K</kbd>
          </button>
        )}
        <nav className="home-kinds" aria-label="Browse">
          {kinds.map(({ kind, count }) => (
            <Link key={kind} to={`/t/${kind}`}>
              {count === undefined ? <Skel w={64} h={28} /> : <b>{count.toLocaleString('en-US')}</b>}
              <span>
                <KindGlyph kind={kind} />
                {kindLabel(kind, count ?? 2)}
              </span>
            </Link>
          ))}
        </nav>
      </section>
      {pictures.data !== undefined && pictures.data.length > 0 && (
        <div className="home-strip">
          {pictures.data.map((e) => (
            <Link key={e.id} to={entityPath(e.id)} title={displayName(e)} tabIndex={-1} aria-hidden="true">
              <img src={avatarOf(e)!} alt="" referrerPolicy="no-referrer" onError={(x) => x.currentTarget.parentElement?.remove()} />
            </Link>
          ))}
        </div>
      )}
      <div className="home-sheet">
        {empty ? (
          <EmptyState title="Nothing here yet">This graph fills up when a bot or a person adds the first facts.</EmptyState>
        ) : (
          <section aria-labelledby="recent-h">
            <h2 id="recent-h">Recently changed</h2>
            {recent.error && <p className="muted">Could not load the latest changes. {recent.error.message}</p>}
            <ul className="home-recent" aria-busy={recent.loading}>
              {recent.data
                ? recent.data.map(({ entity, at }) => (
                    <li key={entity.id}>
                      <Link to={entityPath(entity.id)}>
                        <Avatar entity={entity} size={32} />
                        <span className="home-recent-name">{displayName(entity)}</span>
                        <span className="muted small">{relativeTime(at)}</span>
                      </Link>
                    </li>
                  ))
                : Array.from({ length: RECENT }, (_, i) => (
                    <li key={i} className="home-recent-skel">
                      <Skel w={32} h={32} />
                      <Skel w={`${40 + ((i * 37) % 30)}%`} />
                    </li>
                  ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
