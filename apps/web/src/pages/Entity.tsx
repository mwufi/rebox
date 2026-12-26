/** One entry: what is known about it, what it is tied to, and what happened when. */
import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { ApiError, isRedirect, type EntityView } from '../api';
import { Skel, SkelRows } from '../components/bits';
import { EdgeGroup, TiedList } from '../components/Connections';
import { AddButton } from '../components/Editing';
import { EntryHeader } from '../components/EntryHeader';
import { HiddenEntry } from '../components/Lens';
import { FactList } from '../components/Facts';
import { ConnectionsPreview } from '../components/ConnectionsPreview';
import { EntrySources } from '../components/Source';
import { TimelineView } from '../components/Timeline';
import { WikiSection } from '../components/Wiki';
import { CrmEntryPanel } from '../crm';
import { spaceOfId, spaceOfLayer } from '../lib/audience';
import { groupFacts, linkSections, sourcesOf, type PredicateIndex } from '../lib/facts';
import { displayName, plural, sourceName } from '../lib/format';
import { primeCache, useApi, useAsync, usePredicates, useTitle } from '../lib/hooks';
import { useSession } from '../lib/session';
import { NotFound } from './NotFound';

/** Shown elsewhere on the page: the picture, the line under the name, the timeline. */
const ELSEWHERE = new Set(['avatar', 'milestone']);

export function EntityBody({ view, preds }: { view: EntityView; preds: PredicateIndex }) {
  const g = groupFacts(view, preds);
  const about = view.facts.some((f) => f.predicate === 'description') ? 'description' : 'headline';
  const fields = [...g.key, ...g.attributes].filter((x) => !ELSEWHERE.has(x.predicate) && x.predicate !== about);
  const sources = [...new Set(sourcesOf(view).map((s) => ({ team: 'your team', me: 'you', shared: sourceName(s.source) })[spaceOfLayer(s.layer) ?? 'shared']))];

  return (
    <>
      <EntryHeader view={view} tab="overview" />
      <div className="entry-body fade-in">
        <div className="entry-main">
          <WikiSection id={view.id} name={displayName(view)} />
          {linkSections(g, preds).map((s) =>
            'tied' in s ? <TiedList key={s.tied.kind} group={s.tied} /> : <EdgeGroup key={`${s.side}:${s.group.predicate}`} group={s.group} side={s.side} entityId={view.id} entity={view} preds={preds} />,
          )}
          <TimelineSection id={view.id} />
        </div>
        <aside className="entry-side">
          <CrmEntryPanel entity={{ id: view.id, kind: view.kind, name: view.name }} />
          <section aria-label="Facts">
            {fields.length > 0 && <FactList groups={fields} />}
            <AddButton entity={view} />
          </section>
          <ConnectionsPreview view={view} />
          <EntrySources view={view} preds={preds} caption={`${plural(g.total + 1, 'fact')} from ${sources.join(', ')}`}/>
          {view.merged_from.length > 0 && (
            <div className="entry-note" role="note">
              Merged from {plural(view.merged_from.length, 'other entry', 'other entries')}
              <ul className="mono">
                {view.merged_from.map((id) => (
                  <li key={id}>{id}</li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>
    </>
  );
}

function TimelineSection({ id }: { id: string }) {
  const client = useApi();
  const r = useAsync(`timeline:${id}`, (signal) => client.timeline(id, { signal }));
  const [more, setMore] = useState<{ events: NonNullable<typeof r.data>['events']; next: string | null } | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => setMore(null), [id]);
  const events = [...(r.data?.events ?? []), ...(more?.events ?? [])].filter((e) => e.kind !== 'first_seen');
  const next = more ? more.next : (r.data?.next ?? null);
  const loadMore = async () => {
    if (!next) return;
    setLoading(true);
    try {
      const page = await client.timeline(id, { cursor: next });
      setMore((m) => ({ events: [...(m?.events ?? []), ...page.events], next: page.next ?? null }));
    } finally {
      setLoading(false);
    }
  };
  // One kind of link told again by date adds nothing to its own list.
  const retold = events.every((e) => e.other && !(e.fact?.value as { episode?: string } | null)?.episode) && new Set(events.map((e) => `${e.dir}|${e.predicate}`)).size === 1;
  if (r.data && !next && (events.length === 0 || retold)) return null;
  return (
    <section id="timeline" aria-labelledby={`tl-h-${id}`}>
      <div className="entry-section">
        <h2 id={`tl-h-${id}`}>Timeline</h2>
      </div>
      {r.loading && !r.data && <SkelRows n={3} h={36} />}
      {r.error && !r.data && <p className="empty">Could not load the timeline: {r.error.message}</p>}
      {r.data && <TimelineView data={{ ...r.data, events, next }} loadMore={loadMore} loadingMore={loading} />}
    </section>
  );
}

export function EntrySkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading entry">
      <header className="entry-head">
        <div className="entry-top">
          <Skel w={64} h={64} style={{ borderRadius: 14 }} />
          <div className="entry-title">
            <Skel w="min(280px, 60vw)" h={28} />
            <Skel w="min(420px, 60vw)" h={14} style={{ marginTop: 10 }} />
          </div>
        </div>
        <div className="entry-tabs" />
      </header>
      <div className="entry-body">
        <div className="entry-main">
          <SkelRows n={6} h={44} />
        </div>
        <aside className="entry-side">
          <SkelRows n={5} h={36} />
        </aside>
      </div>
    </div>
  );
}

export function EntityPage() {
  const { id = '' } = useParams();
  const client = useApi();
  const navigate = useNavigate();
  const location = useLocation();
  const preds = usePredicates();
  const { lens } = useSession();
  const r = useAsync(`entity:${id}`, (signal) => client.entity(id, { signal }));

  const view = r.data ? (isRedirect(r.data) ? r.data.entity : r.data) : undefined;
  const mergedFrom = (location.state as { from?: string } | null)?.from ?? (r.data && isRedirect(r.data) ? id : null);
  useTitle(view ? displayName(view) : null);

  // Follow merge redirects: show the target under its canonical URL (primed, so no refetch).
  useEffect(() => {
    if (r.data && isRedirect(r.data)) {
      primeCache(`entity:${r.data.redirect}`, r.data.entity);
      navigate({ pathname: `/e/${encodeURIComponent(r.data.redirect)}`, search: location.search, hash: location.hash }, { replace: true, state: { from: id } });
    }
  }, [r.data, id, navigate, location.search, location.hash]);

  if (r.error instanceof ApiError && r.error.status === 404) return lens !== 'me' ? <HiddenEntry /> : <NotFound what={`No entry with id ${id}.`} />;

  return (
    <div className="entry-page" data-space={(view && spaceOfId(view.id)) ?? undefined}>
      {mergedFrom && mergedFrom !== view?.id && (
        <p className="entry-merged">
          <span className="mono">{mergedFrom}</span> was merged into this entry.
        </p>
      )}
      {r.error && <p className="empty">Could not load: {r.error.message}</p>}
      {!view && !r.error && <EntrySkeleton />}
      {view && <EntityBody view={view} preds={preds.byId} />}
    </div>
  );
}
