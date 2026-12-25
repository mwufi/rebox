/** The top of an entry: who or what it is, what can be done with it, and the ways to look at it. */
import { Braces, Copy, Ellipsis, Link2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { EntityView } from '../api';
import { AddToWorkspace } from '../crm';
import { displayName, handleOf, kindLabel, valueText } from '../lib/format';
import { useApi } from '../lib/hooks';
import { Avatar, IconButton, Menu, toast, type MenuItem } from '../ui';
import { HandleHint, entityPath, graphPath } from './bits';
import { SaveToList } from './SaveToList';
import { SourceButton } from './Source';

const copy = async (text: string, said: string) => {
  try {
    await navigator.clipboard.writeText(text);
    toast(said);
  } catch {
    toast('Could not copy', { tone: 'error' });
  }
};

export function EntryHeader({ view, tab, children }: { view: EntityView; tab: 'overview' | 'graph'; children?: ReactNode }) {
  const client = useApi();
  const handle = handleOf(view);
  const about = view.facts.find((f) => f.predicate === 'description') ?? view.facts.find((f) => f.predicate === 'headline');
  const entity = { id: view.id, kind: view.kind, name: view.name };
  const kind = kindLabel(view.kind, 1);
  const more: MenuItem[] = [
    { label: 'Copy link', icon: <Link2 size={15} />, onSelect: () => void copy(window.location.href, 'Link copied') },
    { label: 'Copy id', icon: <Copy size={15} />, onSelect: () => void copy(view.id, 'Id copied') },
    { label: 'View JSON', icon: <Braces size={15} />, onSelect: () => window.open(`${client.base}/v0/entities/${encodeURIComponent(view.id)}`, '_blank', 'noopener') },
  ];
  return (
    <header className="entry-head">
      <div className="entry-top">
        <Avatar entity={view} size={64} className="entry-pic" />
        <div className="entry-title">
          <h1>
            {displayName(view)}
            {handle && <HandleHint kind={handle} />}
          </h1>
          {about && tab === 'overview' ? (
            <p>
              <span>{valueText(about.value)}</span> <SourceButton fact={about} />
            </p>
          ) : (
            <p className="muted">{kind.charAt(0).toUpperCase() + kind.slice(1)}</p>
          )}
        </div>
        <div className="entry-actions">
          {view.kind !== 'list' && <SaveToList entity={entity} saved={view.incoming.some((f) => f.predicate === 'includes' && f.subject.id.startsWith('local:list:'))} />}
          <AddToWorkspace entity={entity} />
          <Menu label="More" align="end" items={more} trigger={<IconButton label="More" icon={<Ellipsis size={16} />} tooltip={false} />} />
        </div>
      </div>
      <nav className="entry-tabs" aria-label="Views of this entry">
        <Link to={entityPath(view.id)} className="tab" aria-current={tab === 'overview' ? 'page' : undefined}>
          Overview
        </Link>
        <Link to={graphPath(view.id)} className="tab" aria-current={tab === 'graph' ? 'page' : undefined}>
          Graph
        </Link>
        {children}
      </nav>
    </header>
  );
}
