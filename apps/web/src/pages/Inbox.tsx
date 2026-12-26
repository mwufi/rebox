/** /inbox: what the server found while nobody was looking (CONTRACTS §29), by the list it watches. */
import { Bell } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { Monitor, MonitorEvent, MonitorEvents } from '../api';
import { SkelRows } from '../components/bits';
import { Proof } from '../components/ExploreResults';
import { checkedText, MonitorControls, windowText } from '../components/FollowMonitor';
import { graphLink } from '../lib/explore';
import { dayText, displayName, titled } from '../lib/format';
import { askAgain, updateCache, useApi, useAsync, usePredicates, useTitle } from '../lib/hooks';
import { replaced, unreadText, useFollowed, usePolled } from '../lib/monitors';
import { useSession } from '../lib/session';
import { sentence } from '../lib/signin';
import { Avatar, Button, ButtonLink, EmptyState, PageHeader, Tabs, toast } from '../ui';
import '../styles/explore.css';
import '../styles/inbox.css';

const PAGE = 50;
const eventsKey = (id: string, unread: boolean) => `monitor-events:${id}:${unread ? 'unread' : 'all'}`;
/** Many dates are known to the month only, so less than this says nothing about how late a report was. */
const LATE = 31 * 86_400_000;
const isLate = (e: MonitorEvent) => Date.parse(e.noticed_at) - Date.parse(e.event_at) > LATE;

function Event({ event: e, ended, mark, busy }: { event: MonitorEvent; ended: boolean; mark: (e: MonitorEvent) => void; busy: boolean }) {
  const { byId } = usePredicates();
  return (
    <li className="inbox-event" data-read={e.read || undefined}>
      <Avatar entity={e.entity} size={32} />
      <div>
        <p className="inbox-dates">
          <span>
            {ended ? 'Ended' : 'Started'} <time dateTime={e.event_at}>{dayText(e.event_at)}</time>
          </span>
          <span>
            Rebox learned <time dateTime={e.noticed_at}>{dayText(e.noticed_at)}</time>
          </span>
          {isLate(e) && <span className="inbox-late">New report of an earlier event</span>}
        </p>
        <ul className="proof-list">
          {e.facts.map((f, i) => (
            <Proof key={i} fact={f} names={byId} />
          ))}
        </ul>
      </div>
      <Button size="sm" className="inbox-mark" disabled={busy} onClick={() => mark(e)} aria-label={`Mark ${displayName(e.entity)} ${e.read ? 'unread' : 'read'}`}>
        {e.read ? 'Mark unread' : 'Mark read'}
      </Button>
    </li>
  );
}

const TROUBLE: Partial<Record<Monitor['answer'], string>> = {
  waiting: 'The first check has not finished yet.',
  partial: 'This list has more links than one check can read, so changes may be missing here. What you have not been shown stays unread.',
  failed: 'The last check did not finish. Rebox will try again, and nothing was marked read.',
  unavailable: 'This list was deleted, or you can no longer see it.',
};

function Followed({ monitor: listed, unread }: { monitor: Monitor; unread: boolean }) {
  const client = useApi();
  const { change } = useFollowed();
  const { byId } = usePredicates();
  const heading = useRef<HTMLHeadingElement>(null);
  const events = useRef<HTMLUListElement>(null);
  const pages = useRef(1);
  const next = useRef<number>();
  const [busy, working] = useState(false);
  const key = eventsKey(listed.id, unread);
  const wanted = listed.answer !== 'unavailable' && (!unread || !!listed.unread);
  const asked = useAsync(wanted ? key : null, async (signal): Promise<MonitorEvents> => {
    let all = await client.monitorEvents(listed.id, { unread, limit: PAGE, signal });
    for (let i = 1; i < pages.current && all.next; i++) {
      const more = await client.monitorEvents(listed.id, { unread, limit: PAGE, cursor: all.next, signal });
      all = { ...more, events: [...all.events, ...more.events] };
    }
    return all;
  });
  usePolled(wanted ? key : null);
  // After a failure nothing of the last answer stays: it may say what the reader may no longer see.
  const data = asked.error ? undefined : asked.data;
  const m = data && ['unavailable', 'failed'].includes(data.monitor.answer) ? data.monitor : listed;
  const shown = data?.events ?? [];

  // The row under a keyboard user's hands is gone: go on with the one that took its place.
  useEffect(() => {
    if (next.current === undefined) return;
    const rows = events.current?.querySelectorAll<HTMLElement>('.inbox-mark') ?? [];
    (rows[Math.min(next.current, rows.length - 1)] ?? heading.current)?.focus();
    next.current = undefined;
  }, [data, listed]);

  const mark = async (ids: string[], read: boolean) => {
    working(true);
    try {
      let after = listed;
      for (let i = 0; i < ids.length; i += 100) after = await client.markEvents(listed.id, ids.slice(i, i + 100), read);
      if (unread) next.current = shown.findIndex((e) => ids.includes(e.id));
      const events = unread && read ? shown.filter((e) => !ids.includes(e.id)) : shown.map((e) => (ids.includes(e.id) ? { ...e, read } : e));
      updateCache(key, { ...data!, monitor: after, events });
      askAgain(eventsKey(listed.id, !unread));
      change(replaced(after));
      return true;
    } catch (e) {
      toast(sentence(e), { tone: 'error' });
      return false;
    } finally {
      working(false);
    }
  };
  const undo = async (ids: string[]) => {
    try {
      change(replaced(await client.markEvents(listed.id, ids, false)));
      askAgain(eventsKey(listed.id, true));
      askAgain(eventsKey(listed.id, false));
    } catch (e) {
      toast(sentence(e), { tone: 'error' });
    }
  };
  const dismiss = async (ids: string[]) => {
    if (await mark(ids, true)) toast('Marked read', { action: { label: 'Undo', onClick: () => void undo(ids) } });
  };

  const { question } = m;
  const label = byId.get(question.predicate)?.meta.label ?? titled(question.predicate.replaceAll('_', ' '));
  const name = m.list ? displayName(m.list) : m.answer === 'unavailable' ? 'A list you can no longer see' : 'A list';
  const unreadShown = shown.filter((e) => !e.read);
  const trouble = TROUBLE[m.answer];
  return (
    <section className="inbox-list" aria-label={name}>
      <header>
        <div>
          <h2 ref={heading} tabIndex={-1}>
            {name}
          </h2>
          <p className="muted">
            {[`${label}, ${question.event}`, windowText(question.during), checkedText(m)].join(' · ')}
          </p>
        </div>
        {m.answer !== 'unavailable' && (
          <ButtonLink size="sm" variant="ghost" to={graphLink('monitor', { code: JSON.stringify(question) })} aria-label={`Open ${name} in Explore`}>
            Explore
          </ButtonLink>
        )}
        <MonitorControls monitor={m} />
      </header>
      {trouble && <p className={m.answer === 'waiting' ? 'muted' : 'explore-warning'}>{trouble}</p>}
      {m.state === 'paused' && m.answer !== 'unavailable' && <p className="muted">Changes recorded during the pause show up after you resume.</p>}
      {asked.error ? (
        <p className="explore-warning" role="alert">
          Could not load these changes. Nothing was marked read.{' '}
          <Button size="sm" onClick={() => askAgain(key)}>
            Try again
          </Button>
        </p>
      ) : asked.loading && !data ? (
        <SkelRows n={2} h={56} />
      ) : shown.length ? (
        <>
          <ul className="inbox-events" ref={events} aria-label={`Changes to ${name}`}>
            {shown.map((e) => (
              <Event key={e.id} event={e} ended={question.event === 'ended'} busy={busy} mark={(e) => void (e.read ? mark([e.id], false) : dismiss([e.id]))} />
            ))}
          </ul>
          <div className="inbox-more">
            {data?.next && (
              <Button
                size="sm"
                onClick={() => {
                  pages.current++;
                  askAgain(key);
                }}
              >
                Show more
              </Button>
            )}
            {m.answer === 'complete' && unreadShown.length > 1 && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void dismiss(unreadShown.map((e) => e.id))}>
                {data?.next ? `Mark these ${unreadShown.length} read` : 'Mark all read'}
              </Button>
            )}
          </div>
        </>
      ) : (
        m.answer === 'complete' && <p className="muted">{unread ? 'Nothing unread.' : 'No changes since you started following.'}</p>
      )}
    </section>
  );
}

export default function InboxPage() {
  useTitle('Inbox');
  const { card, lens, look, loading } = useSession();
  const { monitors, error, off, again } = useFollowed();
  const [params, setParams] = useSearchParams();
  const tab = params.get('show') === 'all' ? 'all' : 'unread';
  const explore = (
    <ButtonLink variant="primary" to={graphLink('monitor', { scope: 'list' })}>
      Choose a list
    </ButtonLink>
  );
  const body = () => {
    if (lens !== 'me')
      return (
        <EmptyState title="Your inbox is only in your own view" icon={<Bell size={22} />} action={<Button onClick={() => void look('me')}>Go back to your view</Button>}>
          What you follow is private to you.
        </EmptyState>
      );
    if (card && card.you.role !== 'user')
      return (
        <EmptyState title="Sign in to follow lists" icon={<Bell size={22} />}>
          Rebox can then watch a list for you while it is closed.
        </EmptyState>
      );
    if (off && !loading && card) return <EmptyState title="This graph cannot follow lists yet">Its server needs a newer version of Rebox.</EmptyState>;
    if (error)
      return (
        <EmptyState title="Could not load your inbox" action={<Button onClick={again}>Try again</Button>}>
          {sentence(error)} Nothing was marked read.
        </EmptyState>
      );
    if (!monitors) return <SkelRows n={4} h={56} />;
    if (!monitors.length)
      return (
        <EmptyState title="Follow a list" icon={<Bell size={22} />} action={explore}>
          Find out when something about its entries starts or ends, such as a job, also while Rebox is closed. Changes wait for you here.
        </EmptyState>
      );
    const lists = (unread: boolean) => monitors.map((m) => <Followed key={m.id} monitor={m} unread={unread} />);
    return (
      <Tabs
        label="Changes"
        value={tab}
        onChange={(id) => setParams(id === 'all' ? { show: 'all' } : {}, { replace: true })}
        tabs={[
          { id: 'unread', label: 'Unread', count: unreadText(monitors) || undefined, content: tab === 'unread' && lists(true) },
          { id: 'all', label: 'All', content: tab === 'all' && lists(false) },
        ]}
      />
    );
  };
  return (
    <div className="inbox-page">
      <PageHeader title="Inbox" />
      <div className="inbox-body">{body()}</div>
    </div>
  );
}
