/** The top of an entry: who or what it is, what can be done with it, and the ways to look at it. */
import { Braces, Copy, CopyPlus, Ellipsis, Link2, Pencil } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { EntityView } from '../api';
import { AddToWorkspace } from '../crm';
import { displayName, handleOf, kindLabel, valueText } from '../lib/format';
import { useSession } from '../lib/session';
import { Avatar, Button, Dialog, IconButton, Menu, toast, type MenuItem } from '../ui';
import { HandleHint, entityPath, graphPath, historyPath } from './bits';
import { CopyTo, useMayCopy } from './CopyTo';
import { EditFact, useMayEdit } from './EditFact';
import { EditButton, useCanChange } from './Editing';
import { useEntryActions } from './EntryActions';
import { EntryLens } from './Lens';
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

export function EntryHeader({ view, tab, children }: { view: EntityView; tab: 'overview' | 'graph' | 'history'; children?: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  // A raw API link loses both the sign-in header and this tab's lens. Use the view the page received.
  const showingJson = location.hash === '#json';
  const json = showingJson ? JSON.stringify(view, null, 2) : '';
  const setJsonOpen = (open: boolean) => navigate({ search: location.search, hash: open ? '#json' : '' }, { replace: true, state: location.state });
  const { lens } = useSession();
  const handle = handleOf(view);
  const about = view.facts.find((f) => f.predicate === 'description') ?? view.facts.find((f) => f.predicate === 'headline');
  const entity = { id: view.id, kind: view.kind, name: view.name };
  const kind = kindLabel(view.kind, 1);
  const may = useMayEdit();
  const [renaming, setRenaming] = useState(false);
  const mayCopy = useMayCopy() && view.id.startsWith('rbx:');
  const [copying, setCopying] = useState(false);
  const actions = useEntryActions(view);
  const named = view.facts.find((f) => f.predicate === 'name');
  const canChange = useCanChange();
  const mine = named ? canChange(named) : may && view.id.startsWith('rbx:');
  const more: MenuItem[] = [
    ...(mine ? [{ label: 'Rename', icon: <Pencil size={15} />, onSelect: () => setRenaming(true) }] : []),
    ...(mayCopy ? [{ label: 'Copy to another graph', icon: <CopyPlus size={15} />, onSelect: () => setCopying(true) }] : []),
    { label: 'Copy link', icon: <Link2 size={15} />, onSelect: () => void copy(window.location.href, 'Link copied') },
    { label: 'Copy id', icon: <Copy size={15} />, onSelect: () => void copy(view.id, 'Id copied') },
    { label: 'View JSON', icon: <Braces size={15} />, onSelect: () => setJsonOpen(true) },
    ...(actions.items.length ? (['separator', ...actions.items] as MenuItem[]) : []),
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
          {about ? (
            <p>
              <span>{valueText(about.value)}</span> <SourceButton fact={about} />
              <EditButton fact={about} />
            </p>
          ) : (
            <p className="muted">{kind.charAt(0).toUpperCase() + kind.slice(1)}</p>
          )}
          <EntryLens view={view} />
        </div>
        <div className="entry-actions">
          {view.kind !== 'list' && lens === 'me' && <SaveToList entity={entity} saved={view.incoming.some((f) => f.predicate === 'includes' && f.subject.id.startsWith('local:list:'))} />}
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
        {view.id.startsWith('rbx:') && (
          <Link to={historyPath(view.id)} className="tab" aria-current={tab === 'history' ? 'page' : undefined}>
            History
          </Link>
        )}
        {children}
      </nav>
      {actions.dialogs}
      {copying && <CopyTo ids={[view.id]} open={view} onClose={() => setCopying(false)} />}
      <Dialog
        open={showingJson}
        onOpenChange={setJsonOpen}
        title="Entry JSON"
        description={<span className="entry-json-name">{displayName(view)}</span>}
        width={760}
        actions={
          <Button variant="primary" icon={<Copy size={15} />} onClick={() => void copy(json, 'JSON copied')}>
            Copy JSON
          </Button>
        }
      >
        <pre className="entry-json" role="region" aria-label="JSON" tabIndex={0}>
          {json}
        </pre>
      </Dialog>
      <Dialog open={renaming} onOpenChange={setRenaming} title={`Rename ${displayName(view)}`} width={400}>
        <EditFact entity={entity} predicate="name" fact={named} onDone={() => setRenaming(false)} />
      </Dialog>
    </header>
  );
}
