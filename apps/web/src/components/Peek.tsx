/** An entry in a corner of the picture it was picked in. */
import { X } from 'lucide-react';
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import type { EntityView } from '../api';
import { edgeTotal, groupFacts, type PredicateIndex } from '../lib/facts';
import { displayName, kindLabel, plural, valueText } from '../lib/format';
import type { GNode } from '../lib/graph';
import { Avatar, Button, ButtonLink, IconButton, PrivateMark } from '../ui';
import { FactList } from './Facts';
import { SkelRows, entityPath } from './bits';

export function Peek({ node, view, preds, open, onToggle, onClose }: { node: GNode; view?: EntityView; preds: PredicateIndex; open: boolean; onToggle?: () => void; onClose: () => void }) {
  const about = view?.facts.find((f) => f.predicate === 'description') ?? view?.facts.find((f) => f.predicate === 'headline');
  const fields = useMemo(() => {
    if (!view) return [];
    const g = groupFacts(view, preds);
    return [...g.key, ...g.attributes].filter((x) => !['avatar', 'milestone', 'description', 'headline'].includes(x.predicate)).slice(0, 5);
  }, [view, preds]);
  const kind = kindLabel(node.entity.kind, 1);
  return (
    <aside className="graph-panel" aria-label={displayName(node.entity)}>
      <header>
        <Avatar key={node.id} entity={node.entity} size={40} />
        <div>
          <h2>
            <Link to={entityPath(node.id)}>{displayName(node.entity)}</Link> <PrivateMark id={node.id} />
          </h2>
          <p className="muted">
            {kind.charAt(0).toUpperCase() + kind.slice(1)}
            {view && `, ${plural(edgeTotal(view), 'link')}`}
          </p>
        </div>
        <IconButton label="Close" icon={<X size={16} />} onClick={onClose} tooltip={false} />
      </header>
      <div className="graph-about">
        {!view && <SkelRows n={3} h={28} />}
        {about && <p>{valueText(about.value)}</p>}
        {fields.length > 0 && <FactList groups={fields} />}
      </div>
      <footer>
        <ButtonLink to={entityPath(node.id)} variant="primary">
          Open
        </ButtonLink>
        {onToggle && <Button onClick={onToggle}>{open ? 'Hide links' : 'Show links'}</Button>}
      </footer>
    </aside>
  );
}
