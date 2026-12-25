/** Where a fact comes from: its source's name in the row, the rest one click away. */
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Fact } from '../api';
import { botName, dayText, hostOf, isUrlLike, plural, scopeOf, sourceName } from '../lib/format';
import { Button, Popover } from '../ui';
import { workerPath } from './bits';
import { EditFact } from './EditFact';
import { useCanChange } from './Editing';

export interface SourceLink {
  url: string;
  title?: string;
}

const VISIBLE_TO: Record<string, string> = { public: 'Everyone', team: 'Your team', firm: 'Your team', user: 'Only you' };

interface Shown {
  fact: Fact;
  /** What the fact says, when the panel shows several. */
  label?: string;
  links?: SourceLink[];
  count?: number;
}

const supportOf = ({ fact, count }: Shown) => count ?? fact.support ?? 1;

function Detail({ fact, label, links, count, close }: Shown & { close: () => void }) {
  const [editing, setEditing] = useState(false);
  const canChange = useCanChange()(fact) && !links;
  const n = supportOf({ fact, count });
  const cited: (SourceLink & { quote?: string | null; by?: string | null; at?: string | null })[] =
    (links ?? (fact.evidence ?? []).map((e) => ({ url: e.url, quote: e.quote, by: e.author, at: e.observed_at }))).filter((c) => isUrlLike(c.url));
  if (editing) return <EditFact entity={fact.subject} fact={fact} onDone={close} />;
  return (
    <section className="source-detail" aria-label={label ?? sourceName(fact.source)}>
      <p className="source-name" title={fact.source_ref}>
        {label ?? sourceName(fact.source)}
        {(label || n > 1) && <span className="muted">{[label && sourceName(fact.source), n > 1 && `${plural(n, 'source')} agree`].filter(Boolean).join(' · ')}</span>}
      </p>
      {cited.length > 0 && (
        <ul className="source-links" aria-label="Sources">
          {cited.map((c, i) => (
            <li key={`${c.url}|${i}`}>
              {c.quote && <q>{c.quote}</q>}
              <a href={c.url} target="_blank" rel="noopener noreferrer nofollow">
                <span>{c.title ?? hostOf(c.url)}</span>
                <ExternalLink size={13} aria-hidden />
              </a>
              {(c.title || c.by || c.at) && <span className="muted">{[c.title && hostOf(c.url), c.by, c.at && dayText(c.at)].filter(Boolean).join(' · ')}</span>}
            </li>
          ))}
        </ul>
      )}
      <dl className="source-meta">
        <div>
          <dt>Updated</dt>
          <dd>{dayText(fact.updated_at)}</dd>
        </div>
        {fact.worker && (
          <div>
            <dt>Added by</dt>
            <dd>
              <Link to={workerPath(fact.worker)}>{botName(fact.worker)}</Link>
            </dd>
          </div>
        )}
        <div>
          <dt>Visible to</dt>
          <dd>{VISIBLE_TO[scopeOf(fact.layer)] ?? scopeOf(fact.layer)}</dd>
        </div>
      </dl>
      {canChange && (
        <Button size="sm" className="source-edit" onClick={() => setEditing(true)}>
          Edit
        </Button>
      )}
    </section>
  );
}

/** `also` adds the other facts a row stands for, each with its own source. */
export function SourceButton({ also = [], ...shown }: Shown & { also?: Shown[] }) {
  const all = [shown, ...also];
  const names = [...new Set(all.map((s) => sourceName(s.fact.source)))];
  const more = Math.max(names.length, ...all.map(supportOf)) - 1;
  return (
    <Popover
      label={`Source: ${names[0]}`}
      align="end"
      width={320}
      className="source-pop"
      trigger={
        <button type="button" className="source" aria-label={`Source: ${names[0]}${more > 0 ? ` and ${more} more` : ''}`}>
          {names[0]}
          {more > 0 && ` +${more}`}
        </button>
      }
    >
      {(close) => all.map((s, i) => <Detail key={i} {...s} close={close} />)}
    </Popover>
  );
}
