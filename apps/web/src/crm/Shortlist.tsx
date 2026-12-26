/** A pipeline shown as a list: one row per entry, with who is on it, where it stands, what is next and the team's note. */
import { ListPlus, ListX } from 'lucide-react';
import { useState } from 'react';
import { displayName, plural } from '../lib/format';
import { Button, DataTable, EmptyState, toast, type DataColumn, type DataRow, type TableSort } from '../ui';
import type { Board, Card, CardPatch, Pipeline } from './client';
import { dayText } from './format';
import type { CardWas, SaveCard } from './saveCard';
import { attempt, fieldsOf, personName, useCrm, usePeople } from './space';
import { TYPES } from './table';

const patchOf = (column: string, value: unknown): CardPatch & CardWas =>
  column === 'stage' ? { stage: value as string } : column === 'owner' ? { owner: value as string | null } : column === 'value' ? { value: value as number | null } : { values: { [column]: value ?? null } };

export function ShortlistTable({ pipeline, cards, board, save, onOpen, onCopy }: {
  pipeline: Pipeline;
  cards: Card[];
  board: Board | undefined;
  save: SaveCard;
  onOpen: (card: string) => void;
  /** Copies the ticked cards to a list of the person's own; absent where there is nothing to keep apart. */
  onCopy?: (cards: Card[]) => void;
}) {
  const space = useCrm();
  const { crm, currency, people } = space;
  const { nameOf } = usePeople();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [sort, setSort] = useState<TableSort | null>(null);
  const members = [...people, ...space.former_people].map((p) => ({ id: p.id, name: personName(p, p.id), avatar: p.avatar ?? undefined }));
  const columns: DataColumn[] = [
    { id: 'stage', label: 'Status', type: 'select', width: 130, editable: true, options: pipeline.stages.map((s) => ({ id: s.id, label: s.name, color: s.color })) },
    ...(space.space === 'team' ? [{ id: 'owner', label: 'Assignee', type: 'member', width: 160, editable: true, members } as DataColumn] : []),
    { id: 'next', label: 'Next step', type: 'text', width: 220 },
    ...(cards.some((c) => c.value !== null) ? [{ id: 'value', label: 'Value', type: 'currency', width: 110, editable: true, currency } as DataColumn] : []),
    // Fields that hold entries are on the open card, which knows their names.
    ...fieldsOf(space, { pipeline: pipeline.id })
      .filter((f) => f.type !== 'entry' && f.type !== 'entries')
      .map((f): DataColumn => ({ id: f.id, label: f.name, type: TYPES[f.type], width: f.type === 'text' ? 320 : 150, editable: true, options: f.options, members, currency })),
  ];
  const rows: DataRow[] = cards.map((c) => ({
    id: c.id,
    entity: c.entity,
    values: { ...c.values, stage: c.stage_id, owner: c.owner, value: c.value, next: c.next_task && [c.next_task.title, c.next_task.due_on && dayText(c.next_task.due_on)].filter(Boolean).join(' · ') },
  }));
  /** Stages in their own order, dates as dates, people and options by name; nothing goes last. */
  const rank = (row: DataRow, id: string): string | number => {
    const card = cards.find((c) => c.id === row.id)!;
    if (id === 'name') return displayName(row.entity);
    if (id === 'stage') return pipeline.stages.findIndex((s) => s.id === card.stage_id);
    if (id === 'next') return card.next_task?.due_on ?? (card.next_task ? '9999' : '');
    const value = row.values[id];
    const column = columns.find((c) => c.id === id);
    if (column?.type === 'member') return value ? nameOf(String(value)) : '';
    if (column?.type === 'select') return column.options?.find((o) => o.id === value)?.label ?? '';
    return typeof value === 'number' ? value : value === null || value === undefined ? '' : String(value);
  };
  const compare = (a: string | number, b: string | number) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b)));
  const sorted = !sort
    ? rows
    : [...rows].sort((a, b) => {
        const [x, y] = [rank(a, sort.id), rank(b, sort.id)];
        if (x === '' || y === '') return Number(x === '') - Number(y === '');
        return compare(x, y) * (sort.order === 'asc' ? 1 : -1);
      });
  const picked = (ids: ReadonlySet<string>) => cards.filter((c) => ids.has(c.id));
  const remove = async (ids: ReadonlySet<string>, clear: () => void) => {
    if (!(await attempt(() => crm.removeCards([...ids])))) return;
    clear();
    toast(`${plural(ids.size, 'entry', 'entries')} taken off ${pipeline.name}`);
  };
  return (
    <DataTable
      label={pipeline.name}
      rows={sorted}
      columns={columns}
      total={board?.stages.reduce((n, s) => n + s.count, 0)}
      loading={!board}
      sort={sort}
      onSortChange={setSort}
      onOpen={(row) => onOpen(row.id)}
      onEdit={async (id, column, value, was) => {
        // A card is always in a stage.
        if (column === 'stage' && !value) throw new Error('Choose a status.');
        const failed = await save(cards.find((c) => c.id === id)!, patchOf(column, value), patchOf(column, was));
        if (failed) throw failed;
      }}
      silent
      selected={selected}
      onSelectedChange={setSelected}
      selectionActions={(ids, clear) => (
        <>
          {onCopy && (
            <Button variant="frame" size="sm" icon={<ListPlus size={15} />} onClick={() => onCopy(picked(ids))}>
              Copy to my list
            </Button>
          )}
          <Button variant="frame" size="sm" icon={<ListX size={15} />} onClick={() => void remove(ids, clear)}>
            Take off
          </Button>
        </>
      )}
      empty={<EmptyState title="Nothing here is assigned to them" />}
    />
  );
}
