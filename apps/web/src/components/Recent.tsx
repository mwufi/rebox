/** The entries behind the newest changes. */
import { useRef } from 'react';
import { Link } from 'react-router-dom';
import type { EntityRef } from '../api';
import { displayName, relativeTime } from '../lib/format';
import { useApi, useAsync } from '../lib/hooks';
import { OWN_KINDS } from '../lib/kinds';
import { useStats } from '../lib/stats';
import { Avatar, PrivateMark } from '../ui';
import { Skel, entityPath } from './bits';

const RECENT = 12;

interface Recent {
  entity: EntityRef;
  at: string;
}

/** Each entry once, the latest change first. */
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
        if (!entity || OWN_KINDS.has(entity.kind) || seen.has(entity.id)) return [];
        seen.add(entity.id);
        return [{ entity, at }];
      })
      .slice(0, RECENT);
  });
}

export function RecentChanges() {
  const recent = useRecent(useStats().data?.last_seq);
  // While the next answer is on its way, the last one stays.
  const last = useRef(recent.data);
  last.current = recent.data ?? last.current;
  const shown = last.current;
  if (shown?.length === 0) return null;
  return (
    <section aria-labelledby="recent-h">
      <h2 id="recent-h">Recently changed</h2>
      {recent.error && <p className="muted">Could not load the latest changes. {recent.error.message}</p>}
      <ul className="home-recent" aria-busy={recent.loading}>
        {shown
          ? shown.map(({ entity, at }) => (
              <li key={entity.id}>
                <Link to={entityPath(entity.id)}>
                  <Avatar entity={entity} size={32} />
                  <span className="home-recent-name">
                    {displayName(entity)} <PrivateMark id={entity.id} />
                  </span>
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
  );
}
