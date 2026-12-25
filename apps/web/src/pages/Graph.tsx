/** An entry's links as a picture. Opening an entry adds its links to the same picture. */
import { X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ApiError, isRedirect, type EntityView, type Fact } from '../api';
import { KindGlyph, SkelRows, entityPath, graphPath } from '../components/bits';
import { EntryHeader } from '../components/EntryHeader';
import { FactList } from '../components/Facts';
import { GraphCanvas } from '../components/GraphCanvas';
import { edgeTotal, groupFacts, type PredicateIndex } from '../lib/facts';
import { displayName, kindLabel, plural, valueText } from '../lib/format';
import { FIRST, STEP, buildGraph, withoutKinds, type GNode, type More } from '../lib/graph';
import { primeCache, useApi, useAsync, usePredicates, useTitle } from '../lib/hooks';
import { usePhone } from '../lib/useMedia';
import { Avatar, Button, ButtonLink, IconButton, PrivateMark, toast } from '../ui';
import { EntrySkeleton } from './Entity';
import { NotFound } from './NotFound';

/** Past this many, a picture says less than the list on the entry's page. */
const MOST = 60;
const PANEL = 340;
const SHEET = 260;
const NONE: ReadonlySet<string> = new Set();

/** Loads the opened entries, each once. */
function useOpened(ids: string[], onFail: (id: string) => void) {
  const client = useApi();
  const [views, setViews] = useState<Record<string, EntityView>>({});
  const [loading, setLoading] = useState<ReadonlySet<string>>(NONE);
  const key = ids.join(' ');
  useEffect(() => {
    for (const id of ids) {
      if (views[id] || loading.has(id)) continue;
      setLoading((s) => new Set(s).add(id));
      client
        .entity(id)
        .then((r) => {
          const view = isRedirect(r) ? r.entity : r;
          primeCache(`entity:${view.id}`, view);
          setViews((v) => ({ ...v, [id]: view }));
        })
        .catch(() => onFail(id))
        .finally(() =>
          setLoading((s) => {
            const next = new Set(s);
            next.delete(id);
            return next;
          }),
        );
    }
  }, [key]);
  return { views, loading };
}

function Peek({ node, view, preds, open, onToggle, onClose }: { node: GNode; view?: EntityView; preds: PredicateIndex; open: boolean; onToggle?: () => void; onClose: () => void }) {
  const about = view?.facts.find((f) => f.predicate === 'description') ?? view?.facts.find((f) => f.predicate === 'headline');
  const fields = useMemo(() => {
    if (!view) return [];
    const g = groupFacts(view, preds);
    return [...g.key, ...g.attributes].filter((x) => !['avatar', 'milestone', 'description', 'headline'].includes(x.predicate)).slice(0, 5);
  }, [view, preds]);
  const kind = kindLabel(node.entity.kind, 1);
  return (
    <aside className="graph-panel" aria-label={displayName(node.entity)}>
      <header>
        <Avatar key={node.id} entity={node.entity} size={40} />
        <div>
          <h2>
            <Link to={entityPath(node.id)}>{displayName(node.entity)}</Link> <PrivateMark id={node.id} />
          </h2>
          <p className="muted">
            {kind.charAt(0).toUpperCase() + kind.slice(1)}
            {view && `, ${plural(edgeTotal(view), 'link')}`}
          </p>
        </div>
        <IconButton label="Close" icon={<X size={16} />} onClick={onClose} tooltip={false} />
      </header>
      <div className="graph-about">
        {!view && <SkelRows n={3} h={28} />}
        {about && <p>{valueText(about.value)}</p>}
        {fields.length > 0 && <FactList groups={fields} />}
      </div>
      <footer>
        <ButtonLink to={entityPath(node.id)} variant="primary">
          Open
        </ButtonLink>
        {onToggle && <Button onClick={onToggle}>{open ? 'Hide links' : 'Show links'}</Button>}
      </footer>
    </aside>
  );
}

export default function GraphPage() {
  const { id = '' } = useParams();
  const client = useApi();
  const navigate = useNavigate();
  const phone = usePhone();
  const preds = usePredicates();
  const [params, setParams] = useSearchParams();
  const openIds = params.getAll('open');

  const r = useAsync(`entity:${id}`, (signal) => client.entity(id, { signal }));
  const view = r.data ? (isRedirect(r.data) ? r.data.entity : r.data) : undefined;
  useTitle(view ? `${displayName(view)}: graph` : 'Graph');
  useEffect(() => {
    if (r.data && isRedirect(r.data)) {
      primeCache(`entity:${r.data.redirect}`, r.data.entity);
      navigate(graphPath(r.data.redirect), { replace: true });
    }
  }, [r.data, navigate]);

  const setOpen = useCallback((ids: string[]) => setParams(ids.map((x) => ['open', x] as [string, string]), { replace: true }), [setParams]);
  const { views, loading } = useOpened(openIds, (failed) => {
    toast('Could not load its links', { tone: 'error' });
    setParams((p) => new URLSearchParams(p.getAll('open').filter((x) => x !== failed).map((x) => ['open', x])), { replace: true });
  });
  const [selected, setSelected] = useState<string | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(NONE);
  const [shown, setShown] = useState<Record<string, number>>({});
  const [extra, setExtra] = useState<Record<string, Fact[]>>({});
  const [fetching, setFetching] = useState<ReadonlySet<string>>(NONE);
  useEffect(() => {
    setSelected(null);
    setHidden(NONE);
  }, [id]);
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && setSelected(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected]);

  const ready = openIds.filter((x) => views[x]);
  const full = useMemo(() => (view ? buildGraph([view, ...ready.map((x) => views[x]!)], shown, extra) : null), [view, ready.join(' '), shown, extra]);
  const graph = useMemo(() => full && withoutKinds(full, hidden), [full, hidden]);
  const kinds = useMemo(() => {
    const n = new Map<string, number>();
    for (const x of full?.nodes ?? []) if (x.from !== null && !x.more) n.set(x.entity.kind, (n.get(x.entity.kind) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]);
  }, [full]);
  const node = graph?.nodes.find((n) => n.id === selected);

  const grow = async (m: More) => {
    if (m.shown >= MOST) return navigate(entityPath(m.owner));
    const want = (shown[m.key] ?? FIRST) + STEP;
    setFetching((s) => new Set(s).add(m.key));
    try {
      const page = await client.edges(m.owner, { predicate: m.predicate, dir: m.dir, limit: Math.min(100, m.shown + STEP * 2) });
      setExtra((e) => ({ ...e, [m.key]: page.edges }));
      setShown((s) => ({ ...s, [m.key]: want }));
    } catch {
      toast('Could not load more', { tone: 'error' });
    } finally {
      setFetching((s) => {
        const next = new Set(s);
        next.delete(m.key);
        return next;
      });
    }
  };
  const pick = (n: GNode) => {
    if (n.more) return void grow(n.more);
    setSelected(n.id);
    if (n.id !== view?.id && !openIds.includes(n.id)) setOpen([...openIds, n.id]);
  };
  const toggle = (nodeId: string) => {
    if (!openIds.includes(nodeId)) return setOpen([...openIds, nodeId]);
    const rest = openIds.filter((x) => x !== nodeId);
    const left = new Set(buildGraph([view!, ...rest.flatMap((x) => views[x] ?? [])], shown, extra).nodes.map((n) => n.id));
    setOpen(rest.filter((x) => left.has(x)));
  };

  if (r.error instanceof ApiError && r.error.status === 404) return <NotFound what={`No entry with id ${id}.`} />;
  if (r.error && !view) return <p className="empty wrap">Could not load: {r.error.message}</p>;
  if (!view || !graph) return <EntrySkeleton />;

  return (
    <div className="entry-page graph-page">
      <EntryHeader view={view} tab="graph" />
      <GraphCanvas
        key={view.id}
        graph={graph}
        label={`Links of ${displayName(view)}`}
        opened={new Set(ready)}
        selected={selected}
        busy={new Set([...loading, ...fetching])}
        covered={{ right: node && !phone ? PANEL : 0, bottom: node && phone ? SHEET : 0 }}
        preds={preds.byId}
        onPick={pick}
      >
        {kinds.length > 1 && !(node && phone) && (
          <div className="graph-kinds" role="group" aria-label="Kinds shown">
            {kinds.map(([kind, n]) => (
              <button
                key={kind}
                type="button"
                aria-pressed={!hidden.has(kind)}
                onClick={() =>
                  setHidden((h) => {
                    const next = new Set(h);
                    if (!next.delete(kind)) next.add(kind);
                    return next;
                  })
                }
              >
                <KindGlyph kind={kind} />
                {kindLabel(kind).replace(/^./, (c) => c.toUpperCase())}
                <span className="count">{n}</span>
              </button>
            ))}
          </div>
        )}
        {node && (
          <Peek
            node={node}
            view={node.id === view.id ? view : views[node.id]}
            preds={preds.byId}
            open={openIds.includes(node.id)}
            onToggle={node.id === view.id ? undefined : () => toggle(node.id)}
            onClose={() => setSelected(null)}
          />
        )}
      </GraphCanvas>
    </div>
  );
}
