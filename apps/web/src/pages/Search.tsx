/** Search results from this graph and the others this browser knows. The palette's "All results" leads here. */
import { Globe, Plus, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { SearchHit } from '../api';
import { useAddEntry } from '../components/AddEntry';
import { RecentChanges } from '../components/Recent';
import { SkelRows, entityPath } from '../components/bits';
import { displayName, kindLabel, plural, titled } from '../lib/format';
import { useGraphSearch } from '../lib/graphSearch';
import { useDebounced, useTitle } from '../lib/hooks';
import { serverHref } from '../lib/servers';
import { useSession } from '../lib/session';
import { Avatar, Button, EmptyState, PrivateMark } from '../ui';

const LIMITS = { here: 60, elsewhere: 12 };

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const asked = params.get('q') ?? '';
  const [q, setQ] = useState(asked);
  const [kind, setKind] = useState('');
  const { server } = useSession();
  const { groups, loading, others, askOthers } = useGraphSearch(q, LIMITS);
  const adding = useAddEntry();
  const list = useRef<HTMLDivElement>(null);
  useTitle(q.trim() ? `“${q.trim()}”` : 'Search');

  // The address follows the typing, and the field follows the address (Back, or another search).
  const typed = useRef(asked);
  const settled = useDebounced(q.trim(), 300);
  useEffect(() => {
    if (settled === (params.get('q') ?? '')) return;
    typed.current = settled;
    setParams(settled ? { q: settled } : {}, { replace: true });
  }, [settled]);
  useEffect(() => {
    if (asked === typed.current) return;
    typed.current = asked;
    setQ(asked);
  }, [asked]);

  const kinds = useMemo(() => {
    const n = new Map<string, number>();
    for (const h of groups.flatMap((g) => g.hits)) n.set(h.kind, (n.get(h.kind) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]);
  }, [groups]);
  const only = kinds.some(([k]) => k === kind) ? kind : '';
  const shown = groups.map((g) => ({ ...g, hits: only ? g.hits.filter((h) => h.kind === only) : g.hits })).filter((g) => g.hits.length > 0);

  const step = (by: 1 | -1) => {
    const links = [...(list.current?.querySelectorAll<HTMLElement>('.hit') ?? [])];
    const at = links.indexOf(document.activeElement as HTMLElement);
    if (at + by < 0) document.getElementById('search-field')?.focus();
    else links[at + by]?.focus();
  };

  return (
    <div
      className="search-page"
      onKeyDown={(e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        step(e.key === 'ArrowDown' ? 1 : -1);
      }}
    >
      <form
        role="search"
        className="search-top"
        onSubmit={(e) => {
          e.preventDefault();
          list.current?.querySelector<HTMLElement>('.hit')?.click();
        }}
      >
        <Search size={22} aria-hidden />
        <input id="search-field" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" placeholder="Search" autoComplete="off" spellCheck={false} autoFocus={!asked} />
      </form>
      {kinds.length > 1 && (
        <div className="search-kinds" role="group" aria-label="Kind">
          {[['', kinds.reduce((n, [, c]) => n + c, 0)] as [string, number], ...kinds].map(([k, n]) => (
            <button key={k} type="button" className="tab" aria-pressed={only === k} onClick={() => setKind(k)}>
              {k ? titled(kindLabel(k)) : 'All'} <span className="count">{n}</span>
            </button>
          ))}
        </div>
      )}
      <div ref={list} className="search-results" aria-live="polite" aria-busy={loading}>
        {shown.map((g) => (
          <section key={g.server.key} aria-label={g.name}>
            {(groups.length > 1 || g.server.key !== server.key) && <h2>{g.name}</h2>}
            <ul>
              {g.hits.map((h) => (
                <li key={h.id}>
                  <Hit hit={h} away={g.server.key === server.key ? undefined : serverHref(g.server.key, entityPath(h.id))} />
                </li>
              ))}
            </ul>
          </section>
        ))}
        {shown.length === 0 && q.trim() && (loading ? <SkelRows n={6} h={48} /> : (
            <EmptyState
              title={`Nothing called “${q.trim()}”`}
              action={
                adding && (
                  <Button icon={<Plus size={15} />} onClick={() => adding.add({ name: q.trim() })}>
                    Add it
                  </Button>
                )
              }
            />
          ))}
        {!q.trim() && <RecentChanges />}
        {others > 0 && !loading && (
          <Button variant="ghost" icon={<Globe size={15} />} className="search-wider" onClick={askOthers}>
            Search {plural(others, 'other graph')}
          </Button>
        )}
      </div>
    </div>
  );
}

function Hit({ hit, away }: { hit: SearchHit; away?: string }) {
  const body = (
    <>
      <Avatar entity={hit} size={32} />
      <span className="hit-name">{displayName(hit)}</span>
      <PrivateMark id={hit.id} />
      <span className="muted">{titled(kindLabel(hit.kind, 1))}</span>
    </>
  );
  return away ? (
    <a href={away} className="hit">
      {body}
    </a>
  ) : (
    <Link to={entityPath(hit.id)} className="hit">
      {body}
    </Link>
  );
}
