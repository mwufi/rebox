import { House, Inbox, List, Plus, Search } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import { AccountMenu } from '../components/AccountMenu';
import { KindGlyph } from '../components/bits';
import { AddServer, GraphTile, ServerSwitcher } from '../components/Servers';
import { CrmNav } from '../crm';
import { kindLabel } from '../lib/format';
import { hostLabel, serverHref } from '../lib/servers';
import { useSession } from '../lib/session';
import { useKindCounts } from '../lib/stats';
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
          <Tooltip key={s.key} label={name} side="right">
            <a href={serverHref(s.key)} aria-label={name} aria-current={current ? 'page' : undefined}>
              <GraphTile server={s} name={name} size={36} />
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
  const kinds = useKindCounts();
  const can = card?.you.can;
  return (
    <div className="sidebar">
      <ServerSwitcher />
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
          <div className="side-group">
            {kinds.map(({ kind, count: n }) => (
              <NavLink key={kind} to={`/t/${kind}`} className="side-item">
                <KindGlyph kind={kind} />
                <span className="side-label">{kindLabel(kind)}</span>
                <span className="side-hint">{count(n)}</span>
              </NavLink>
            ))}
          </div>
          <CrmNav />
          <div className="side-group">
            <NavLink to="/lists" className="side-item">
              <List size={16} aria-hidden />
              Lists
            </NavLink>
            {can?.review && (
              <NavLink to="/review" className="side-item">
                <Inbox size={16} aria-hidden />
                Review
              </NavLink>
            )}
          </div>
        </nav>
      )}
      <AccountMenu />
    </div>
  );
}
