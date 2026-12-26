import { Link } from 'react-router-dom';
import type { EntityView, GraphQuestion } from '../api';
import { graphLink } from '../lib/explore';
import { useApi, useAsync } from '../lib/hooks';
import { useQuestions, type InstalledQuestion } from '../lib/questions';
import { AnswerPreview, EntryQuestions, onPageOf } from './EntryQuestions';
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

/** Whether an installed question asks the same, so that a page does not say it twice. */
const sameAs = (q: GraphQuestion) => (installed: InstalledQuestion) => {
  const links = (x: object) => JSON.stringify(['predicate', 'predicates'].map((k) => (x as Record<string, unknown>)[k]));
  return installed.question.op === q.op && links(installed.question) === links(q);
};

export function ConnectionsPreview({ view }: { view: EntityView }) {
  const client = useApi();
  const { questions, error } = useQuestions();
  const installed = onPageOf(questions, view.kind);
  // Until it is known what is installed, this could say it twice.
  const own = questions || error ? questionFor(view) : null;
  const told = own ? installed.find(sameAs(own)) : undefined;
  const q = told ? null : own;
  const { data } = useAsync(q ? `preview:${JSON.stringify(q)}` : null, (signal) => client.graph(q!, { signal }));
  const jobs = q?.op === 'overlap';
  const from = view.id;
  return (
    <div className="entry-asked" data-told={!!told || undefined}>
      <EntryQuestions view={view} questions={installed} instead={(asked) => asked === told && <MiniGraph view={view} />} />
      <section className="entry-connections" aria-label="Explore connections">
        {data && q && data.results.length > 0 ? (
          <>
            <div className="entry-section">
              <h2>{jobs ? 'Worked together' : 'Shared themes'}</h2>
              <Link to={graphLink(q.op, { from })}>See all</Link>
            </div>
            <AnswerPreview answer={data} />
          </>
        ) : (
          !told && <MiniGraph view={view} />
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
    </div>
  );
}
