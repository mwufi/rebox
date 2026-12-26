import { Activity, House, Inbox, List, Plus, Search, Users } from 'lucide-react';
import { Link, NavLink, useSearchParams } from 'react-router-dom';
import { AccessIcon, accessName } from '../components/Audience';
import { AccountMenu } from '../components/AccountMenu';
import { KindGlyph } from '../components/bits';
import { useAddEntry } from '../components/AddEntry';
import { LensSwitch } from '../components/Lens';
import { AddServer, GraphTile, ServerSwitcher } from '../components/Servers';
import { CrmNav } from '../crm';
import { useMonitorCounts } from '../lib/monitors';
import { kindLabel } from '../lib/format';
import { hostLabel, serverHref } from '../lib/servers';
import { useSession } from '../lib/session';
import { useKindCounts } from '../lib/stats';
import { findView, GRAPH_VIEW, useViews, viewHref } from '../lib/views';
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
  const { card, problem } = useSession();
  const [params] = useSearchParams();
  const kinds = useKindCounts();
  const adding = useAddEntry();
  const can = card?.you.can;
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
            {can?.review && (
              <NavLink to="/review" className="side-item">
                <Inbox size={16} aria-hidden />
                <span className="side-label">Review</span>
                <span className="side-hint">{count(card?.you.waiting || undefined)}</span>
              </NavLink>
            )}
          </div>
        </nav>
      )}
      <AccountMenu />
    </div>
  );
}

/** Tables saved under a name. */
function ExploreIcon() {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" fill="none" strokeWidth="1.35">
    <circle cx="3.5" cy="8" r="2.2"/><circle cx="12" cy="3" r="2.1"/><circle cx="12" cy="13" r="2.1"/>
    <path d="M5.4 6.9l4.7-2.8M5.4 9.1l4.7 2.8"/>
  </svg>;
}

function Views() {
  const { views } = useViews();
  const [params] = useSearchParams();
  const open = findView(views, params.get('view'));
  const changes = useMonitorCounts(views, open);
  if (views.length === 0) return null;
  return (
    <div className="side-group">
      <div className="side-heading">Views</div>
      {views.map((v) => (
        <Link key={v.id} to={viewHref(v)} className={`side-item${v === open ? ' active' : ''}`} aria-current={v === open ? 'page' : undefined}>
          {v.kind === GRAPH_VIEW ? <ExploreIcon /> : <KindGlyph kind={v.kind} />}
          <span className="side-label">{v.name}</span>
          {changes?.has(v) && <span className="side-hint" title="Matching changes">{changes.get(v)}</span>}
          {v.shared && <Users size={13} className="side-hint" aria-label="Shared with the team" />}
        </Link>
      ))}
    </div>
  );
}
