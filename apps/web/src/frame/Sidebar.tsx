import { Activity, Bell, House, Inbox, LayoutDashboard, List, Plus, Search, Users } from 'lucide-react';
import { useState } from 'react';
import { Link, NavLink, useMatch, useSearchParams } from 'react-router-dom';
import { AccessIcon, accessName } from '../components/Audience';
import { AskForView } from '../components/AskForView';
import { AccountMenu } from '../components/AccountMenu';
import { KindGlyph } from '../components/bits';
import { useAddEntry } from '../components/AddEntry';
import { LensSwitch } from '../components/Lens';
import { AddServer, GraphTile, ServerSwitcher } from '../components/Servers';
import { CrmNav } from '../crm';
import { askAgain } from '../lib/hooks';
import { useProposals } from '../lib/proposals';
import { useLive } from '../lib/live';
import { unreadText, useFollowed, useMonitorCounts } from '../lib/monitors';
import { kindLabel } from '../lib/format';
import { hostLabel, serverHref } from '../lib/servers';
import { useSession } from '../lib/session';
import { useKindCounts } from '../lib/stats';
import { findView, GRAPH_VIEW, PAGE_VIEW, useViews, viewHref, VIEWS_KEY } from '../lib/views';
import { IconButton, Popover, Tooltip } from '../ui';

/** Every graph this browser knows, as tiles. */
export function GraphRail() {
  const { servers, server, card } = useSession();
  return (
    <nav className="rail" aria-label="Graphs">
      {servers.map((s) => {
        const current = s.key === server.key;
        const name = (current ? card?.name : undefined) ?? s.name ?? hostLabel(s, window.location.host);
        return (
          <Tooltip key={s.key} label={[name, accessName(s.access)].filter(Boolean).join(', ')} side="right">
            <a href={serverHref(s.key)} aria-label={[name, accessName(s.access)].filter(Boolean).join(', ')} aria-current={current ? 'page' : undefined}>
              <GraphTile server={s} name={name} size={36} />
              {s.access === 'private' && (
                <span className="rail-lock">
                  <AccessIcon access="private" size={10} />
                </span>
              )}
            </a>
          </Tooltip>
        );
      })}
      <Popover label="Add a graph" side="right" align="start" trigger={<IconButton variant="frame" label="Add a graph" icon={<Plus size={18} />} tooltip={false} />}>
        <AddServer />
      </Popover>
    </nav>
  );
}

const count = (n: number | undefined) => (n === undefined ? '' : n.toLocaleString('en-US'));

export function Sidebar({ onSearch }: { onSearch: () => void }) {
  const { problem } = useSession();
  const [params] = useSearchParams();
  const kinds = useKindCounts();
  const adding = useAddEntry();
  return (
    <div className="sidebar">
      <div className="side-top">
        <ServerSwitcher />
        {adding && !problem && <IconButton variant="frame" label="Add an entry" icon={<Plus size={18} />} onClick={() => adding.add()} />}
      </div>
      {!problem && <LensSwitch />}
      {!problem && (
        <nav className="side-nav" aria-label="Main">
          <button type="button" className="side-item" onClick={onSearch}>
            <Search size={16} aria-hidden />
            Search
            <kbd className="side-hint">⌘K</kbd>
          </button>
          <NavLink to="/" end className="side-item">
            <House size={16} aria-hidden />
            Home
          </NavLink>
          <NavLink to="/explore" className={({ isActive }) => `side-item${isActive && !params.get('view') ? ' active' : ''}`}>
            <ExploreIcon />
            Explore
          </NavLink>
          <InboxLink />
          <NavLink to="/live" className="side-item">
            <Activity size={16} aria-hidden />
            Live
          </NavLink>
          <div className="side-group">
            {kinds.map(({ kind, count: n }) => (
              <NavLink key={kind} to={`/t/${kind}`} className={({ isActive }) => `side-item${isActive && !params.get('view') ? ' active' : ''}`}>
                <KindGlyph kind={kind} />
                <span className="side-label">{kindLabel(kind)}</span>
                <span className="side-hint">{count(n)}</span>
              </NavLink>
            ))}
          </div>
          <Views />
          <CrmNav />
          <div className="side-group">
            <NavLink to="/lists" className="side-item">
              <List size={16} aria-hidden />
              Lists
            </NavLink>
            <ReviewLink />
          </div>
        </nav>
      )}
      <AccountMenu />
    </div>
  );
}

/** What the server found for this person. It is theirs alone, so it is not there while they look as somebody else. */
function InboxLink() {
  const { monitors, off } = useFollowed();
  if (off) return null;
  const unread = unreadText(monitors);
  return (
    <NavLink to="/inbox" className="side-item">
      <Bell size={16} aria-hidden />
      <span className="side-label">Inbox</span>
      {unread && (
        <span className="side-hint">
          {unread}
          <span className="sr-only"> unread</span>
        </span>
      )}
    </NavLink>
  );
}

/** What waits for a decision of this person: as a steward, and on what their assistants propose. */
function ReviewLink() {
  const { card } = useSession();
  const { proposals } = useProposals();
  const steward = card?.you.can?.review;
  if (!steward && !proposals?.length) return null;
  return (
    <NavLink to="/review" className="side-item">
      <Inbox size={16} aria-hidden />
      <span className="side-label">Review</span>
      <span className="side-hint">{count((steward ? (card?.you.waiting ?? 0) : 0) + (proposals?.length ?? 0) || undefined)}</span>
    </NavLink>
  );
}

function ExploreIcon() {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" fill="none" strokeWidth="1.35">
    <circle cx="3.5" cy="8" r="2.2"/><circle cx="12" cy="3" r="2.1"/><circle cx="12" cy="13" r="2.1"/>
    <path d="M5.4 6.9l4.7-2.8M5.4 9.1l4.7 2.8"/>
  </svg>;
}

/** Tables saved under a name. */
function Views() {
  const { views } = useViews();
  const [params] = useSearchParams();
  const page = useMatch('/v/:id')?.params.id;
  const open = findView(views, page ?? params.get('view'));
  const { monitors } = useFollowed();
  const changes = useMonitorCounts(views, open, monitors);
  const { card } = useSession();
  const [asking, setAsking] = useState(false);
  const canAdd = card?.you.role === 'user' && Boolean(card.you.spaces?.length);
  // One that an assistant makes, or somebody on the team, shows up by itself.
  useLive((all) => all.some((c) => c.predicate?.startsWith('view_')) && askAgain(VIEWS_KEY));
  if (views.length === 0 && !canAdd) return null;
  return (
    <div className="side-group">
      <div className="side-heading">
        Views
        {canAdd && <IconButton size="sm" variant="frame" label="New view" icon={<Plus size={14} />} onClick={() => setAsking(true)} />}
      </div>
      {asking && <AskForView onClose={() => setAsking(false)} />}
      {views.map((v) => (
        <Link key={v.id} to={viewHref(v)} className={`side-item${v === open ? ' active' : ''}`} aria-current={v === open ? 'page' : undefined}>
          {v.kind === GRAPH_VIEW ? <ExploreIcon /> : v.kind === PAGE_VIEW ? <LayoutDashboard size={16} aria-hidden /> : <KindGlyph kind={v.kind} />}
          <span className="side-label">{v.name}</span>
          {changes?.has(v) && <span className="side-hint" title="Matching changes">{changes.get(v)}</span>}
          {v.shared && <Users size={13} className="side-hint" aria-label="Shared with the team" />}
        </Link>
      ))}
    </div>
  );
}
