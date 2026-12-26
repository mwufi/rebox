/** Where a fact comes from: its source's name in the row, the rest one click away. */
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi, useAsync } from '../lib/hooks';
import type { EntityView, Fact, SourceRecord } from '../api';
import { botName, dayText, displayName, edgeProps, factWhen, hostOf, isUrlLike, plural, sourceName, valueText } from '../lib/format';
import { PRIVATE_SAYS, spaceOfLayer } from '../lib/audience';
import { incomingLabel, labelOf, type PredicateIndex } from '../lib/facts';
import { useSession } from '../lib/session';
import { Button, Dialog, Popover, SpaceIcon } from '../ui';
import { Audience } from './Audience';
import { workerPath } from './bits';
import { EditFact } from './EditFact';
import { useCanChange } from './Editing';

export interface SourceLink {
  url: string;
  title?: string;
}

/** Who or what says so: a person by name, else the source. What is private to the reader can only be theirs. */
function useSaidBy() {
  const me = useSession().card?.you.id;
  return (f: Fact) => (spaceOfLayer(f.layer) === 'me' || (f.by && f.by.id === me) ? 'You' : f.by ? (f.by.name ?? f.by.id) : sourceName(f.source));
}

interface Shown {
  fact: Fact;
  /** What the fact says, when the panel shows several. */
  label?: string;
  links?: SourceLink[];
  count?: number;
}

const supportOf = ({ fact, count }: Shown) => count ?? fact.source_count ?? fact.support ?? 1;

function Detail({ fact, label, links, count, close }: Shown & { close: () => void }) {
  const [editing, setEditing] = useState(false);
  const [comparing, setComparing] = useState(false);
  const canChange = useCanChange()(fact) && !links;
  const saidBy = useSaidBy()(fact);
  const n = supportOf({ fact, count });
  const cited: (SourceLink & { quote?: string | null; by?: string | null; at?: string | null })[] =
    (links ?? (fact.evidence ?? []).map((e) => ({ url: e.url, quote: e.quote, by: e.author, at: e.observed_at }))).filter((c) => isUrlLike(c.url));
  if (comparing) return <Compare fact={fact} label={label ?? saidBy} back={() => setComparing(false)} />;
  if (editing) return <EditFact entity={fact.subject} fact={fact} onDone={close} />;
  return (
    <section className="source-detail" aria-label={label ?? saidBy}>
      <p className="source-name" title={fact.source_ref}>
        {label ?? saidBy}
        {(label || n > 1) && <span className="muted">{[label && saidBy, n > 1 && plural(n, 'source')].filter(Boolean).join(' · ')}</span>}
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
        <Times fact={fact} />
        {fact.worker && !fact.by && spaceOfLayer(fact.layer) !== 'me' && (
          <div>
            <dt>Added by</dt>
            <dd>
              <Link to={workerPath(fact.worker)}>{botName(fact.worker)}</Link>
            </dd>
          </div>
        )}
        <div>
          <dt>Visible to</dt>
          <dd>
            <Audience space={spaceOfLayer(fact.layer)} />
          </dd>
        </div>
      </dl>
      <div className="source-actions">
        <Button size="sm" variant="ghost" onClick={() => setComparing(true)}>{n > 1 ? 'Compare sources' : 'Inspect evidence'}</Button>
        {canChange && <Button size="sm" className="source-edit" onClick={() => setEditing(true)}>Edit</Button>}
      </div>
    </section>
  );
}

/** `also` adds the other facts a row stands for, each with its own source. */
export function SourceButton({ also = [], ...shown }: Shown & { also?: Shown[] }) {
  const all = [shown, ...also];
  const saidBy = useSaidBy();
  const names = [...new Set(all.map((s) => saidBy(s.fact)))];
  const space = all.map((s) => spaceOfLayer(s.fact.layer)).find(Boolean);
  const more = Math.max(names.length, ...all.map(supportOf)) - 1;
  return (
    <Popover
      label={`Source: ${names[0]}`}
      align="end"
      width={360}
      className="source-pop"
      trigger={
        <button type="button" className="source" aria-label={`Source: ${names[0]}${more > 0 ? ` and ${more} more` : ''}${space ? `. ${PRIVATE_SAYS[space]}` : ''}`}>
          {space && <SpaceIcon space={space} size={12} />}
          {names[0]}
          {more > 0 && ` +${more}`}
        </button>
      }
    >
      {(close) => all.map((s, i) => <Detail key={i} {...s} close={close} />)}
    </Popover>
  );
}

function Times({ fact, checked }: { fact: Fact; checked?: string | null }) {
  const events = [
    ['Observed', fact.observed_at],
    ['Recorded', fact.recorded_at],
    ['Updated', fact.updated_at !== fact.recorded_at ? fact.updated_at : null],
    ['Checked', checked],
  ] as const;
  return <>{events.map(([what, when]) => when && (
    <div key={what}>
      <dt>{what}</dt>
      <dd><time title={when} dateTime={when}>{dayText(when)}</time></dd>
    </div>
  ))}</>;
}

const verdictName = {
  selected: 'Shown on profile',
  supports: 'Supports',
  differs: 'Differs',
  withdrawn: 'Withdrawn',
};

function Statement({ source }: { source: SourceRecord }) {
  const { fact, verdict, checked_at, superseded } = source;
  const saidBy = useSaidBy()(fact);
  const detail = fact.object ? [displayName(fact.object), edgeProps(fact.value)].filter(Boolean).join(' · ') : valueText(fact.value);
  const dates = factWhen(fact).text;
  return (
    <li className="source-record">
      <p><b title={fact.source_ref}>{saidBy}</b><span data-verdict={verdict}>{verdictName[verdict]}</span></p>
      <div>{detail}{dates && <span className="muted"> · {dates}</span>}</div>
      {fact.evidence?.filter((e) => isUrlLike(e.url)).map((e, i) => (
        <div className="source-evidence" key={i}>
          {e.quote && <q>{e.quote}</q>}
          <a href={e.url} target="_blank" rel="noopener noreferrer nofollow">{hostOf(e.url)} <ExternalLink size={12} aria-hidden /></a>
          {e.author && <span className="muted"> {e.author}</span>}
          {e.observed_at && fact.observed_at !== e.observed_at && <span className="muted"> · {dayText(e.observed_at)}</span>}
        </div>
      ))}
      <dl className="source-meta">
        <Times fact={fact} checked={checked_at} />
        <div><dt>Visible to</dt><dd><Audience space={spaceOfLayer(fact.layer)} /></dd></div>
        {fact.worker && !fact.by && spaceOfLayer(fact.layer) !== 'me' && (
          <div><dt>Added by</dt><dd><Link to={workerPath(fact.worker)}>{botName(fact.worker)}</Link></dd></div>
        )}
      </dl>
      {superseded && <p className="source-expired">The source has changed since this was reported.</p>}
    </li>
  );
}

function Compare({ fact, label, back }: { fact: Fact; label: string; back: () => void }) {
  const client = useApi();
  const [offset, setOffset] = useState(0);
  const [earlier, setEarlier] = useState<SourceRecord[]>([]);
  const key = JSON.stringify([fact.subject.id, fact.predicate, fact.object?.id, fact.value, offset]);
  const { data, error, loading } = useAsync('evidence:' + key, (signal) => client.evidence(fact, offset, { signal }), { cache: false });
  const sources = [...earlier, ...(data?.sources ?? [])];
  return (
    <section className="source-detail" aria-label={`Evidence for ${label}`}>
      <div className="source-actions">
        <b>{label}</b>
        <Button size="sm" variant="ghost" onClick={back}>Back</Button>
      </div>
      {sources.length > 1 && <p className="muted">Rebox gives priority to private edits, then source trust and the most recent update.</p>}
      <ul className="source-records">{sources.map((source, i) => <Statement key={i} source={source} />)}</ul>
      {error && <p role="alert">Could not load this evidence. {error.message}</p>}
      {loading && <p role="status">Checking sources…</p>}
      {data?.next != null && <Button size="sm" onClick={() => { setEarlier(sources); setOffset(data.next!); }}>More sources</Button>}
    </section>
  );
}


/** Also reaches facts that are normally only visible in the header, like the name or picture. */
export function EntrySources({view,preds,caption}:{view:EntityView;preds:PredicateIndex;caption:string}) {
  const [chosen,choose] = useState<Fact|null>(null);
  const saidBy = useSaidBy();
  const label = (f:Fact) => f.subject.id === view.id ? labelOf(f.predicate,preds) : incomingLabel(f.predicate,preds);
  const all = [...view.facts,...view.incoming];
  const partial = [view.facts_counts,view.incoming_counts].some((counts,i) =>
    Object.entries(counts ?? {}).some(([p,n]) => n > (i ? view.incoming : view.facts).filter((f) => f.predicate === p).length));
  return <Dialog width={540} title={`Sources for ${displayName(view)}`} onOpenChange={() => choose(null)}
    trigger={<button type="button" className="entry-sources"><span>{caption}</span>View sources</button>}>
    {chosen ? <Compare fact={chosen} label={label(chosen)} back={() => choose(null)}/> :
      <div className="source-index">
        {partial && <p className="muted">For more links, expand the relationship on the profile and open its source.</p>}
        {all.map((f,i) => {
          const other = f.subject.id === view.id ? f.object : f.subject;
          const detail = other ? [displayName(other),edgeProps(f.value),factWhen(f).text].filter(Boolean).join(' · ') : valueText(f.value);
          const n = supportOf({fact:f});
          return <button type="button" key={i} onClick={() => choose(f)}>
            <span><strong>{label(f)}</strong><span>{detail}</span></span>
            <span>{n > 1 ? plural(n,'source') : saidBy(f)}</span>
          </button>;
        })}
      </div>}
  </Dialog>;
}
