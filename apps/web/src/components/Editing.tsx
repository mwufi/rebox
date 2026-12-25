/** Where a person who may change the graph starts: a pencil on a fact, a button that adds one. */
import { Pencil, Plus } from 'lucide-react';
import type { EntityRef, Fact } from '../api';
import { labelOf } from '../lib/facts';
import { scopeOf } from '../lib/format';
import { usePredicates } from '../lib/hooks';
import { Button, IconButton, Popover } from '../ui';
import { EditFact, MACHINE_MADE, editable, useMayEdit } from './EditFact';

/** Whether this person may change this fact, which has to be on the public graph. */
export function useCanChange(): (fact: Fact) => boolean {
  const may = useMayEdit();
  const { byId } = usePredicates();
  return (fact) => {
    const p = byId.get(fact.predicate);
    return !!may && !!p && !p.meta.private && !MACHINE_MADE.has(p.id) && scopeOf(fact.layer) === 'public' && fact.subject.id.startsWith('rbx:');
  };
}

export function EditButton({ fact }: { fact: Fact }) {
  const { byId } = usePredicates();
  if (!useCanChange()(fact)) return null;
  const label = `Edit ${labelOf(fact.predicate, byId)}`;
  return (
    <Popover label={label} align="end" width={340} className="edit-pop" trigger={<IconButton size="sm" label={label} icon={<Pencil size={13} />} className="row-edit" tooltip={false} />}>
      {(close) => <EditFact entity={fact.subject} fact={fact} onDone={close} />}
    </Popover>
  );
}

/** Adds a fact to an entry: any field, or one more of `predicate`. */
export function AddButton({ entity, predicate }: { entity: EntityRef; predicate?: string }) {
  const may = useMayEdit();
  const { list, byId } = usePredicates();
  const offered = editable(list, entity.kind);
  if (!may || !entity.id.startsWith('rbx:') || !(predicate ? offered.some((p) => p.id === predicate) : offered.length)) return null;
  const label = predicate ? `Add ${labelOf(predicate, byId)}` : 'Add a fact';
  return (
    <Popover
      label={label}
      width={340}
      className="edit-pop"
      trigger={
        predicate ? (
          <IconButton size="sm" label={label} icon={<Plus size={15} />} tooltip={false} />
        ) : (
          <Button variant="ghost" size="sm" className="more-btn" icon={<Plus size={15} />}>
            {label}
          </Button>
        )
      }
    >
      {(close) => <EditFact entity={entity} predicate={predicate} onDone={close} />}
    </Popover>
  );
}
