/** What a space knows, for the tables of entries: more columns to show and edit, more ways to filter. */
import { Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Cell, Client, ColumnRef, CrmColumn } from '../api';
import { useApi } from '../lib/hooks';
import { clearTableCache, reloadTables, type Field } from '../lib/kindTable';
import type { CrmRow } from '../lib/queryState';
import { plural } from '../lib/format';
import { Button, Input, Menu, Select, toast, type CellType, type DataColumn, type Records } from '../ui';
import type { Field as CrmField, FieldType, SpaceId } from './client';
import { parseAmount } from './format';
import { finderFor } from './values';
import { attempt, fieldsOf, personName, ready, spacePath, useSpace, useSpaces, type ReadySpace } from './space';

export interface SpaceTable {
  /** Settings are on their way: wait before asking for rows. */
  loading: boolean;
  space: ReadySpace | null;
  fields: Field[];
  /** Saves one cell of a column from `fields`. */
  save: (id: string, key: string, value: unknown) => Promise<unknown>;
}

export const TYPES: Record<FieldType, CellType> = {
  text: 'text', number: 'number', currency: 'currency', percent: 'percent', rating: 'rating', date: 'date', checkbox: 'checkbox', select: 'select', multi_select: 'multi-select',
  member: 'member', entry: 'record', entries: 'record', url: 'url', email: 'email', phone: 'phone',
};

function columnsOf(space: ReadySpace, kind: string, client: Client): Field[] {
  const field = (name: CrmColumn['crm'], label: string, type: CellType, column: Partial<DataColumn> = {}, read?: (cell: Cell) => unknown): Field => ({
    key: `crm:${name}`,
    ref: { crm: name, space: space.id } satisfies ColumnRef,
    label,
    type,
    column: { width: ['number', 'currency', 'percent', 'rating'].includes(type) ? 120 : 150, ...column },
    read,
  });
  const members = space.people.map((p) => ({ id: p.id, name: personName(p, p.id), avatar: p.avatar ?? undefined }));
  const pipelines = space.pipelines.filter((p) => p.kind === kind);
  const stages = pipelines.flatMap((p) => p.stages.map((s) => ({ id: s.id, label: pipelines.length > 1 ? `${p.name}: ${s.name}` : s.name, color: s.color })));
  return [
    ...(pipelines.length
      ? [field('pipelines', pipelines.length > 1 ? 'Pipelines' : pipelines[0]!.name, 'multi-select', { options: stages }, (c) => c.items.map((i) => (i.value as { stage: string }).stage))]
      : []),
    ...(space.id === 'team' ? [field('owner', 'Owner', 'member', { editable: true, members })] : []),
    ...fieldsOf(space, { kind }).map((f) => field(f.id, f.name, TYPES[f.type], { editable: true, plain: /year/i.test(f.name), options: f.options, members, currency: space.currency, ...finderFor(client, space, f.target_kind), single: f.type === 'entry' }, f.type === 'multi_select' ? (c) => c.items[0]?.value : undefined)),
    field('last_touch', 'Last touch', 'relative-date'),
  ];
}

/** The team's columns for a kind; the person's own when they are not on the team. */
export function useSpaceTable(kind: string): SpaceTable {
  const client = useApi();
  const [id] = useSpaces();
  const space = useSpace(id ?? 'me', id !== undefined);
  const has = id !== undefined && ready(space) ? space : null;
  const fields = useMemo(() => (has ? columnsOf(has, kind, client) : []), [has, kind, client]);
  return {
    loading: id !== undefined && !has && !space.error,
    space: has,
    fields,
    save: async (entry, key, value) => {
      const name = key.slice('crm:'.length);
      const field = fields.find((f) => f.key === key);
      const ids = field?.type === 'record' ? ((value as Records | null)?.items ?? []).map((e) => e.id) : null;
      const plain = !ids ? value : field!.column?.single ? (ids[0] ?? null) : ids;
      await space.crm.updateEntry(entry, name === 'owner' ? { owner: plain as string | null } : { values: { [name]: plain } });
      clearTableCache();
    },
  };
}

// ── Filters ─────────────────────────────────────────────────────────────────────────────────

/** Everything a space can be asked about a kind, by key. */
export function filterChoices(space: ReadySpace, kind: string): { key: string; label: string }[] {
  return [
    ...(space.pipelines.some((p) => p.kind === kind) ? [{ key: 'crm:pipelines', label: 'Pipeline' }] : []),
    ...(space.id === 'team' ? [{ key: 'crm:owner', label: 'Owner' }] : []),
    { key: 'crm:last_touch', label: 'Last touch' },
    ...fieldsOf(space, { kind }).map((f) => ({ key: `crm:${f.id}`, label: f.name })),
    { key: 'crm:tracked', label: IN[space.id] },
  ];
}

export const blankFilter = (key: string, space: SpaceId): CrmRow => ({ type: 'crm', space, what: key.slice('crm:'.length), op: '', value: '' });

const IN: Record<SpaceId, string> = { team: 'Kept by the team', me: 'Kept by me' };
const NOT_IN: Record<SpaceId, string> = { team: 'Not kept by the team', me: 'Not kept by me' };
const DAYS = [30, 60, 90, 180];
const COMPARE: Partial<Record<FieldType, [string, string][]>> = {
  number: [['gte', 'at least'], ['lte', 'at most']],
  currency: [['gte', 'at least'], ['lte', 'at most']],
  percent: [['gte', 'at least'], ['lte', 'at most']],
  rating: [['gte', 'at least'], ['lte', 'at most']],
  date: [['gte', 'from'], ['lte', 'until']],
  text: [['contains', 'contains']],
  url: [['contains', 'contains']],
  email: [['contains', 'contains']],
  phone: [['contains', 'contains']],
};

interface Choice {
  op: string;
  value: string;
  label: string;
  /** How the filter reads once chosen. */
  text: string;
}

function choicesFor(row: CrmRow, space: ReadySpace, kind: string, field: CrmField | undefined): Choice[] {
  switch (row.what) {
    case 'tracked':
      return [
        { op: 'is', value: '', label: IN[space.id], text: IN[space.id] },
        { op: 'not', value: '', label: NOT_IN[space.id], text: NOT_IN[space.id] },
      ];
    case 'pipelines':
      return space.pipelines.filter((p) => p.kind === kind).flatMap((p) => [
        { op: 'is', value: p.id, label: `On ${p.name}`, text: `On ${p.name}` },
        ...p.stages.map((s) => ({ op: 'is', value: `${p.id}.${s.id}`, label: `${p.name}: ${s.name}`, text: `${p.name}: ${s.name}` })),
        { op: 'not', value: p.id, label: `Not on ${p.name}`, text: `Not on ${p.name}` },
      ]);
    case 'owner':
      return [...space.people.map((p) => ({ op: 'is', value: p.id, label: personName(p, p.id), text: `Owner: ${personName(p, p.id)}` })), { op: 'empty', value: '', label: 'Nobody', text: 'Owner: nobody' }];
    case 'last_touch':
      return [
        ...DAYS.map((d) => ({ op: 'not', value: String(d), label: `None in ${d} days`, text: `No contact in ${d} days` })),
        ...DAYS.map((d) => ({ op: 'is', value: String(d), label: `In the last ${d} days`, text: `Contact in the last ${d} days` })),
      ];
  }
  if (!field) return [];
  const pick = (value: string, label: string): Choice => ({ op: 'is', value, label, text: `${field.name}: ${label}` });
  return [
    ...(field.type === 'checkbox' ? [pick('true', 'Yes'), pick('false', 'No')] : []),
    ...field.options.map((o) => pick(o.id, o.label)),
    ...(field.type === 'member' ? space.people.map((p) => pick(p.id, personName(p, p.id))) : []),
    { op: 'filled', value: '', label: 'Anything', text: `${field.name}: anything` },
    { op: 'empty', value: '', label: 'Empty', text: `${field.name}: empty` },
  ];
}

const fieldOf = (row: CrmRow, space: ReadySpace) => space.fields.find((f) => f.id === row.what);
const nameOf = (row: CrmRow, space: ReadySpace, kind: string) => filterChoices(space, kind).find((c) => c.key === `crm:${row.what}`)?.label ?? 'Team';

/** A filter in words, or just its name while nothing is chosen. */
export function filterText(row: CrmRow, space: ReadySpace, kind: string): string {
  const field = fieldOf(row, space);
  const chosen = choicesFor(row, space, kind, field).find((c) => c.op === row.op && c.value === row.value);
  const how = field && COMPARE[field.type]?.find(([op]) => op === row.op);
  return chosen?.text ?? (how && row.value ? `${field.name} ${how[1]} ${row.value}` : nameOf(row, space, kind));
}

export function CrmFilterForm({ row, space, kind, onChange, onDone }: { row: CrmRow; space: ReadySpace; kind: string; onChange: (row: CrmRow) => void; onDone: () => void }) {
  const field = fieldOf(row, space);
  const compare = field && COMPARE[field.type];
  const [op, setOp] = useState(compare?.some(([o]) => o === row.op) ? row.op : (compare?.[0]![0] ?? ''));
  const [text, setText] = useState(compare?.some(([o]) => o === row.op) ? row.value : '');
  return (
    <>
      {compare && (
        <form
          className="filter-row"
          onSubmit={(e) => {
            e.preventDefault();
            const number = op === 'contains' || field.type === 'date' ? null : parseAmount(text);
            if (text.trim()) onChange({ ...row, op, value: String(number ?? text.trim()) });
            onDone();
          }}
        >
          {compare.length > 1 && <Select label="How it matches" value={op} onChange={setOp} options={compare.map(([value, label]) => ({ value, label }))} />}
          <Input autoFocus aria-label={field.name} placeholder={field.name} type={field.type === 'date' ? 'date' : 'text'} value={text} onChange={(e) => setText(e.target.value)} />
        </form>
      )}
      <ul className="filter-values">
        {choicesFor(row, space, kind, field).map((c) => (
          <li key={`${c.op}:${c.value}`}>
            <button
              type="button"
              className="menu-item"
              aria-pressed={c.op === row.op && c.value === row.value}
              onClick={() => {
                onChange({ ...row, op: c.op, value: c.value });
                onDone();
              }}
            >
              {c.label}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Puts the ticked rows of a table on a pipeline. */
export function AddManyTo({ space, kind, ids, onDone }: { space: ReadySpace; kind: string; ids: ReadonlySet<string>; onDone: () => void }) {
  const navigate = useNavigate();
  const pipelines = space.pipelines.filter((p) => p.kind === kind);
  if (!pipelines.length) return null;
  const add = async (id: string, name: string) => {
    const done = await attempt(async () => {
      const total = { added: 0, already: 0 };
      const all = [...ids];
      for (let i = 0; i < all.length; i += 500) {
        const r = await space.crm.addCards(id, all.slice(i, i + 500));
        total.added += r.added;
        total.already += r.already;
      }
      return total;
    });
    reloadTables();
    if (!done) return;
    toast(`${plural(done.added, 'entry', 'entries')} added to ${name}${done.already ? `, ${done.already} already there` : ''}`, { action: { label: 'Open', onClick: () => navigate(spacePath(space.id, `/p/${id}`)) } });
    onDone();
  };
  return (
    <Menu
      label="Add to"
      items={pipelines.map((p) => ({ label: p.name, onSelect: () => void add(p.id, p.name) }))}
      trigger={
        <Button variant="frame" size="sm" icon={<Plus size={15} />}>
          Add to
        </Button>
      }
    />
  );
}

/** The table of everything of one kind that a space keeps. */
export const keptPath = (space: SpaceId, kind: string) => `/t/${kind}?w=crm~${space}~tracked~is`;
