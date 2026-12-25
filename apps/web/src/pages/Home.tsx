import { FileSpreadsheet, Code, Plus, Search, Shapes, UserPlus } from 'lucide-react';
import { Link, Navigate } from 'react-router-dom';
import { KindGlyph, Skel, entityPath } from '../components/bits';
import { useAddEntry } from '../components/AddEntry';
import { RecentChanges } from '../components/Recent';
import { useOpenSearch } from '../frame/Frame';
import { avatarOf, displayName, kindLabel } from '../lib/format';
import { useApi, useAsync, useTitle } from '../lib/hooks';
import { hostLabel } from '../lib/servers';
import { useSession } from '../lib/session';
import { useKindCounts, useStats } from '../lib/stats';
import { ButtonLink, EmptyState, isBlank } from '../ui';

const PICTURES = 24;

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
          {!empty && kinds.map(({ kind, count }) => (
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
              <img src={avatarOf(e)!} alt="" referrerPolicy="no-referrer" onLoad={(x) => isBlank(x.currentTarget) && x.currentTarget.parentElement?.remove()} onError={(x) => x.currentTarget.parentElement?.remove()} />
            </Link>
          ))}
        </div>
      )}
      <div className="home-sheet">
        {empty ? (
          <FirstEntries />
        ) : (
          <RecentChanges />
        )}
      </div>
    </div>
  );
}

/** What an empty graph shows: ways to put something in it, for whoever may. */
function FirstEntries() {
  const { card } = useSession();
  const adding = useAddEntry();
  const can = card?.you.can;
  if (!adding)
    return (
      <EmptyState title="Nothing here yet">
        {card?.setup ? 'To become the owner, open the setup link from the installation.' : 'This graph fills up when a bot or a person adds the first facts.'}
      </EmptyState>
    );
  return (
    <section className="home-start" aria-labelledby="start-h">
      <h2 id="start-h">Add the first entry</h2>
      <div className="start-kinds">
        {adding.kinds.map((kind) => (
          <button key={kind} type="button" onClick={() => adding.add({ kind })}>
            <KindGlyph kind={kind} />
            <span>{kindLabel(kind, 1)}</span>
            <Plus size={18} aria-hidden />
          </button>
        ))}
      </div>
      <div className="start-more">
        {can?.vocabulary && card?.kind_names && (
          <ButtonLink variant="ghost" icon={<Shapes size={16} />} to="/settings/fields">
            Change kinds and fields
          </ButtonLink>
        )}
        {can?.team && (
          <>
            <ButtonLink variant="ghost" icon={<FileSpreadsheet size={16} />} to="/import">
              Import a spreadsheet
            </ButtonLink>
            <ButtonLink variant="ghost" icon={<FileSpreadsheet size={16} />} to="/crm/team/import">
              Import a spreadsheet for the team
            </ButtonLink>
          </>
        )}
        {can?.manage && (
          <ButtonLink variant="ghost" icon={<UserPlus size={16} />} to="/settings/people">
            Invite people
          </ButtonLink>
        )}
        <ButtonLink variant="ghost" icon={<Code size={16} />} to="/api">
          Connect a bot
        </ButtonLink>
      </div>
    </section>
  );
}
