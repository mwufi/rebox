/** /live: the graph as it changes. New entries and links appear while you look, each with who can see it. */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { isRedirect } from '../api';
import { Audience } from '../components/Audience';
import { entityPath } from '../components/bits';
import { GraphCanvas } from '../components/GraphCanvas';
import { Peek } from '../components/Peek';
import { pictureOf, useActivity, type Happening, type What } from '../lib/activity';
import { labelOf, type PredicateIndex } from '../lib/facts';
import { displayName, kindLabel, relativeTime } from '../lib/format';
import { useApi, useAsync, usePredicates, useTitle } from '../lib/hooks';
import { useLiveState, type LiveState } from '../lib/live';
import { useSession } from '../lib/session';
import { usePhone } from '../lib/useMedia';
import { Avatar, Button, ButtonLink, EmptyState } from '../ui';

const PANEL = 340;
const SHEET = 260;
const NONE: ReadonlySet<string> = new Set();

const SAYS: Record<LiveState, string> = { on: 'Following', connecting: 'Connecting', off: 'Not following' };

function Status() {
  const state = useLiveState();
  return (
    <span className="live-state" data-state={state} role="status">
      {SAYS[state]}
    </span>
  );
}

const DONE: Record<What, string> = { added: 'Added', changed: 'Changed', removed: 'Removed', merged: 'Merged with another', split: 'Split from another' };

/** What happened to an entry, in a few words. */
export function happened(h: Happening, preds?: PredicateIndex): string {
  if (h.what !== 'changed') return DONE[h.what];
  const labels = [...new Set(h.predicates.map((p) => labelOf(p, preds)))];
  if (!labels.length) return DONE.changed;
  return labels.slice(0, 2).join(', ') + (labels.length > 2 ? ` and ${labels.length - 2} more` : '');
}

function Row({ h, fresh, preds }: { h: Happening; fresh: boolean; preds: PredicateIndex }) {
  const what = (
    <>
      <Avatar entity={h.entity} size={32} />
      <span className="live-what">
        <b>{displayName(h.entity)}</b>
        <span className="muted small">
          {kindLabel(h.entity.kind, 1).replace(/^./, (c) => c.toUpperCase())} · {happened(h, preds)}
        </span>
      </span>
      <span className="live-when">
        <time className="muted small" dateTime={h.at}>
          {relativeTime(h.at)}
        </time>
        {h.space && <Audience space={h.space} />}
      </span>
    </>
  );
  return <li data-fresh={fresh || undefined}>{h.what === 'removed' ? <div>{what}</div> : <Link to={entityPath(h.id)}>{what}</Link>}</li>;
}

/** "5s ago" has to go on counting. */
function useClock(ms: number) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), ms);
    return () => clearInterval(timer);
  }, [ms]);
}

export default function LivePage() {
  useTitle('Live');
  useClock(5000);
  const client = useApi();
  const phone = usePhone();
  const { card } = useSession();
  const { byId: preds } = usePredicates();
  const { activity, fresh, error, again } = useActivity();
  const [selected, setSelected] = useState<string | null>(null);
  const graph = useMemo(() => activity && pictureOf(activity), [activity]);
  const node = graph?.nodes.find((n) => n.id === selected);
  const picked = useAsync(node ? `entity:${node.id}` : null, (signal) => client.entity(node!.id, { signal })).data;
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && setSelected(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected]);

  const canConnect = card?.you.role === 'user';
  if (error && !activity)
    return (
      <EmptyState title="Could not load the latest changes" action={<Button onClick={again}>Try again</Button>}>
        {error.message}
      </EmptyState>
    );
  if (!activity || !graph) return null;
  if (!activity.happenings.length)
    return (
      <EmptyState
        title="Nothing has changed yet"
        action={
          canConnect && (
            <ButtonLink variant="primary" to="/settings/apps">
              Connect an app
            </ButtonLink>
          )
        }
      >
        New entries and links show up here as they are written.
      </EmptyState>
    );

  const feed = (
    <section className={phone ? 'live-feed' : 'graph-panel live-feed'} aria-labelledby="live-h">
      <header>
        <h1 id="live-h">Live</h1>
        <Status />
      </header>
      <ul>
        {activity.happenings.map((h) => (
          <Row key={h.id} h={h} fresh={fresh.has(h.id)} preds={preds} />
        ))}
      </ul>
    </section>
  );
  return (
    <div className="graph-page live-page">
      {graph.nodes.length > 0 && (
        <GraphCanvas
          graph={graph}
          label="What changed last"
          opened={NONE}
          selected={selected}
          busy={NONE}
          fresh={fresh}
          covered={{ right: phone ? 0 : PANEL, bottom: node && phone ? SHEET : 0 }}
          onPick={(n) => setSelected(n.id)}
        >
          {node ? <Peek node={node} view={picked && (isRedirect(picked) ? picked.entity : picked)} preds={preds} open={false} onClose={() => setSelected(null)} /> : !phone && feed}
        </GraphCanvas>
      )}
      {(phone || graph.nodes.length === 0) && feed}
    </div>
  );
}
