import { Link } from 'react-router-dom';
import type { EntityView, GraphMatch, GraphQuestion } from '../api';
import { graphLink } from '../lib/explore';
import { dateRange, displayName, shortDate } from '../lib/format';
import { useApi, useAsync } from '../lib/hooks';
import { Avatar, PrivateMark } from '../ui';
import { entityPath } from './bits';
import { MiniGraph } from './MiniGraph';

function questionFor(view: EntityView): GraphQuestion | null {
  if (view.kind === 'person' && view.facts.some((f) => f.predicate === 'worked_at' && (f.valid_from || f.valid_to))) {
    return { op: 'overlap', from: view.id, predicate: 'worked_at', limit: 40 };
  }
  if (['book', 'poem'].includes(view.kind) && view.facts.some((f) => f.predicate === 'explores')) {
    return { op: 'similar', from: view.id, predicates: ['explores'], kinds: ['book', 'poem'], limit: 4 };
  }
  return null;
}

function detail(m: GraphMatch, now: string) {
  if (m.overlap) {
    const org = m.facts[0]?.object;
    const current = m.overlap.to === now && m.facts.every((f) => !f.valid_to);
    const dates = current ? `Since ${shortDate(m.overlap.from)}` : dateRange(m.overlap.from, m.overlap.to);
    return [org && displayName(org), dates].filter(Boolean).join(' · ');
  }
  return [...new Set(m.facts.flatMap((f) => (f.object ? [displayName(f.object)] : [])))].join(', ');
}

export function ConnectionsPreview({ view }: { view: EntityView }) {
  const client = useApi();
  const q = questionFor(view);
  const { data } = useAsync(q ? `preview:${JSON.stringify(q)}` : null, (signal) => client.graph(q!, { signal }));
  const matches = [...(data?.results ?? [])];
  const jobs = q?.op === 'overlap';
  if (jobs) matches.sort((a, b) => b.overlap!.to.localeCompare(a.overlap!.to) || b.overlap!.from.localeCompare(a.overlap!.from));
  const people = matches.filter((m, i) => matches.findIndex((other) => other.entity.id === m.entity.id) === i).slice(0, 4);
  const from = view.id;
  return (
    <section className="entry-connections" aria-label="Explore connections">
      {data && q && people.length > 0 ? (
        <>
          <div className="entry-section">
            <h2>{jobs ? 'Worked together' : 'Shared themes'}</h2>
            <Link to={graphLink(q.op, { from })}>See all</Link>
          </div>
          {people.map((m) => (
            <Link key={m.entity.id} to={entityPath(m.entity.id)} className="connection-preview">
              <Avatar entity={m.entity} size={30} />
              <span>
                <strong>
                  {displayName(m.entity)} <PrivateMark id={m.entity.id} />
                </strong>
                <span>{detail(m, data.as_of)}</span>
              </span>
            </Link>
          ))}
        </>
      ) : (
        <MiniGraph view={view} />
      )}
      <div className="entry-queries">
        <Link to={graphLink('path', { from })}>Find a path</Link>
        <Link to={graphLink('shared', { from })}>In common</Link>
        {view.kind === 'company' && view.incoming.some((f) => f.predicate === 'worked_at') ? (
          <Link to={graphLink('overlap', { via: from })}>Overlap</Link>
        ) : (
          <Link to={graphLink('similar', { from })}>Find similar</Link>
        )}
      </div>
    </section>
  );
}
