/** What happened when (CONTRACTS §14), newest first, by year. */
import { useState, type ReactNode } from 'react';
import type { Timeline as TimelineData, TimelineEvent } from '../api';
import { spaceOfLayer } from '../lib/audience';
import { eventDate, eventKey, eventSources, groupByYear, isCluster, isHeadline, sourceCount, type SourcedEvent } from '../lib/timeline';
import { Button, EntityChip } from '../ui';
import { SourceButton } from './Source';

const PREVIEW = 8;

/** The title, with the names of other entries in it linked. */
function Title({ e }: { e: TimelineEvent }) {
  const others = e.others?.length ? e.others : e.other ? [e.other] : [];
  const parts: ReactNode[] = [];
  let rest = e.title;
  for (const o of others) {
    const name = o.name ?? o.id;
    const at = rest.indexOf(name);
    if (at < 0) continue;
    if (at > 0) parts.push(rest.slice(0, at));
    parts.push(<EntityChip key={o.id} entity={o} size={18} picture="own" />);
    rest = rest.slice(at + name.length);
  }
  if (rest) parts.push(rest);
  // No name found in the title (e.g. a renamed entry): append the link instead.
  if (parts.length === 1 && others[0]) parts.push(' · ', <EntityChip key={others[0].id} entity={others[0]} size={18} picture="own" />);
  return <>{parts}</>;
}

function Event({ e }: { e: SourcedEvent }) {
  const date = eventDate(e);
  const sources = eventSources(e);
  const url = e.kind === 'milestone' && !isCluster(e) ? sources[0]?.url : undefined;
  return (
    <li className={`tl-event${isHeadline(e) ? ' headline' : ''}`} data-kind={e.kind} data-space={(e.fact && spaceOfLayer(e.fact.layer)) ?? undefined}>
      <time className="tl-date" dateTime={e.at} title={date.full}>
        {date.short}
      </time>
      <span className="tl-title">
        {url ? (
          <a className="said" href={url} target="_blank" rel="noopener noreferrer nofollow">
            {e.title}
          </a>
        ) : (
          <span className="said">
            <Title e={e} />
          </span>
        )}
      </span>
      {e.fact && <SourceButton fact={e.fact} {...(isCluster(e) ? { links: sources, count: sourceCount(e) } : {})} />}
    </li>
  );
}

export function TimelineView({ data, loadMore, loadingMore }: { data: TimelineData; loadMore?: () => void; loadingMore?: boolean }) {
  const [all, setAll] = useState(false);
  const events = data.events;
  // One or two more are shown rather than hidden behind a button.
  const shown = events.length <= PREVIEW + 2 ? events.length : PREVIEW;
  const groups = groupByYear(all ? events : events.slice(0, shown));
  const hidden = events.length - shown;
  return (
    <>
      <ol className="tl" aria-label="Timeline, newest first">
        {groups.map((g) => (
          <li key={g.year} className="tl-year">
            <span className="tl-year-label">{g.year}</span>
            <ol>
              {g.events.map((e, i) => (
                <Event key={eventKey(e, i)} e={e} />
              ))}
            </ol>
          </li>
        ))}
      </ol>
      {(hidden > 0 || data.next) && (
        <Button
          variant="ghost"
          size="sm"
          className="more-btn"
          disabled={loadingMore}
          onClick={() => {
            if (!all && hidden > 0) setAll(true);
            else if (data.next && loadMore) {
              setAll(true);
              loadMore();
            } else setAll(false);
          }}
        >
          {!all && hidden > 0 ? `${hidden}${data.next ? '+' : ''} more` : data.next ? (loadingMore ? 'Loading…' : 'Older') : 'Show fewer'}
        </Button>
      )}
    </>
  );
}
