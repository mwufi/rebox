/** A table's filters as chips; each opens to be changed. */
import { ListFilter, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Predicate } from '../api';
import { incomingLabel, labelOf } from '../lib/facts';
import { displayName, formatText, kindLabel } from '../lib/format';
import { useApi, useAsync } from '../lib/hooks';
import { parseAmount } from '../crm/format';
import { blankFilter, CrmFilterForm, filterChoices, filterText } from '../crm/table';
import { SPACE_NAME, type ReadySpace } from '../crm/space';
import { attrPredicatesFor, edgePredicatesFor, rowComplete, type AttrOp, type CrmRow, type Row } from '../lib/queryState';
import { Button, Input, Menu, Popover, Select, type MenuItem } from '../ui';
import { EntityPicker } from './EntityPicker';

type Preds = ReadonlyMap<string, Predicate>;

const NUMBER_OPS: Record<AttrOp, string> = { gte: 'at least', lte: 'at most', eq: 'exactly', contains: 'contains' };
const TEXT_OPS: Partial<Record<AttrOp, string>> = { contains: 'contains', eq: 'is' };
const isNumeric = (p: Predicate | undefined) => p?.meta.value_type === 'int' || p?.meta.value_type === 'number' || p?.meta.value_type === 'date';

const isBool = (p: Predicate | undefined) => p?.meta.value_type === 'bool';
const shownValue = (v: string, p: Predicate | undefined) => (isBool(p) ? (v === 'true' ? 'Yes' : 'No') : (formatText(p?.meta, Number(v)) ?? v));

type FactRow = Exclude<Row, CrmRow>;
const fieldLabel = (r: FactRow, preds: Preds) => (r.type === 'name' ? 'Name' : r.type === 'edge' && r.dir === 'in' ? incomingLabel(r.predicate, preds) : labelOf(r.predicate, preds));

function sentence(r: FactRow, preds: Preds, nameOf: (id: string) => string): string {
  const field = fieldLabel(r, preds);
  if (r.type === 'name') return `Name contains ${r.text}`;
  if (r.type === 'attr') return `${field} ${(isNumeric(preds.get(r.predicate)) ? NUMBER_OPS : TEXT_OPS)[r.op] ?? r.op} ${shownValue(r.value, preds.get(r.predicate))}`;
  const when = r.from || r.until ? ` (${r.from.slice(0, 4) || '…'}–${r.until.slice(0, 4) || 'now'})` : '';
  return `${field}: ${r.to ? nameOf(r.to) : 'any'}${when}`;
}

/** The filter a field starts with, before anything is typed. */
function blankFor(key: string, preds: Preds): Row | null {
  if (key === 'name') return { type: 'name', text: '' };
  const incoming = key.startsWith('in:');
  const p = preds.get(incoming ? key.slice(3) : key);
  if (!p) return null;
  if (p.object_kind) return { type: 'edge', predicate: p.id, dir: incoming ? 'in' : 'out', to: '', from: '', until: '' };
  return { type: 'attr', predicate: p.id, op: isNumeric(p) ? 'gte' : isBool(p) || p.meta.options ? 'eq' : 'contains', value: '' };
}

export const canFilter = (key: string, preds: Preds) => key === 'name' || key.startsWith('crm:') || Boolean(preds.get(key.replace(/^in:/, ''))?.meta.filterable);

export interface FiltersProps {
  kind: string;
  rows: Row[];
  preds: Predicate[];
  byId: Preds;
  /** The team, or the person's own space, whose fields can be asked about too. */
  space: ReadySpace | null;
  onChange: (rows: Row[]) => void;
  /** Values seen in a field, offered while typing. */
  valuesOf: (predicate: string) => string[];
  /** A field to start a new filter on, set from a column's menu. */
  starting: string | null;
  onStart: (key: string | null) => void;
}

export function Filters({ kind, rows, preds, byId, space, onChange, valuesOf, starting, onStart }: FiltersProps) {
  const client = useApi();
  const [open, setOpen] = useState<number | null>(null);
  const [draft, setDraft] = useState<Row | null>(null);

  const start = (key: string) => {
    const blank = key.startsWith('crm:') ? space && blankFilter(key, space.id) : blankFor(key, byId);
    if (!blank) return;
    setOpen(rows.length);
    if (rowComplete(blank)) onChange([...rows, blank]);
    else setDraft(blank);
  };
  useEffect(() => {
    if (!starting) return;
    start(starting);
    onStart(null);
    // Only a new request starts a filter.
  }, [starting]);

  const ids = rows.flatMap((r) => (r.type === 'edge' && r.to ? [r.to] : []));
  const refs = useAsync(ids.length ? `refs:${ids.join()}` : null, (signal) => client.entities(ids, { signal }));
  const nameOf = (id: string) => {
    const ref = refs.data?.find((r) => r.id === id) ?? refs.data?.[ids.indexOf(id)];
    return ref ? displayName(ref) : '…';
  };

  const all = draft ? [...rows, draft] : rows;
  const change = (i: number, r: Row) => {
    if (i < rows.length) return onChange(rowComplete(r) ? rows.map((x, n) => (n === i ? r : x)) : rows.filter((_, n) => n !== i));
    if (!rowComplete(r)) return setDraft(r);
    setDraft(null);
    onChange([...rows, r]);
  };
  const remove = (i: number) => {
    setOpen(null);
    if (i < rows.length) onChange(rows.filter((_, n) => n !== i));
    else setDraft(null);
  };

  const edges = edgePredicatesFor(preds, kind);
  /** The space a filter is about, when this person is in it. */
  const mine = (r: CrmRow) => (space?.id === r.space ? space : null);
  const elsewhere = (r: CrmRow) => (r.space === 'team' ? 'Team only' : 'Private filter');
  const label = (r: Row) => (r.type === 'crm' ? (mine(r) ? filterText({ ...r, op: '' }, mine(r)!, kind) : elsewhere(r)) : fieldLabel(r, byId));
  const text = (r: Row) => (r.type === 'crm' ? (mine(r) ? filterText(r, mine(r)!, kind) : elsewhere(r)) : rowComplete(r) ? sentence(r, byId, nameOf) : fieldLabel(r, byId));
  const menu: MenuItem[] = [
    ...(space ? [{ heading: SPACE_NAME[space.id] }, ...filterChoices(space, kind).map((c) => ({ label: c.label, onSelect: () => start(c.key) })), 'separator' as const] : []),
    { label: 'Name', onSelect: () => start('name') },
    ...attrPredicatesFor(preds, kind).map((p) => ({ label: labelOf(p.id, byId), onSelect: () => start(p.id) })),
    ...(edges.length ? (['separator'] as const) : []),
    ...edges.map(({ p, dir }) => {
      const key = dir === 'in' ? `in:${p.id}` : p.id;
      return { label: dir === 'in' ? incomingLabel(p.id, byId) : labelOf(p.id, byId), hint: p.object_kind === '*' ? undefined : kindLabel((dir === 'out' ? p.object_kind : p.subject_kinds[0]) ?? '', 1), onSelect: () => start(key) };
    }),
  ];

  return (
    <>
      {all.map((r, i) => (
        <span className="filter-chip" key={i}>
          <Popover
            label={`Filter by ${label(r)}`}
            open={open === i}
            onOpenChange={(o) => {
              setOpen(o ? i : null);
              if (!o) setDraft(null);
            }}
            trigger={<button type="button">{text(r)}</button>}
          >
            {(close) =>
              r.type !== 'crm' ? (
                <FilterForm key={`${r.type}:${'predicate' in r ? r.predicate : ''}`} row={r} byId={byId} values={r.type === 'attr' ? valuesOf(r.predicate) : []} onChange={(next) => change(i, next)} onDone={close} />
              ) : (
                mine(r) && <CrmFilterForm key={r.what} row={r} space={mine(r)!} kind={kind} onChange={(next) => change(i, next)} onDone={close} />
              )
            }
          </Popover>
          <button type="button" aria-label={`Remove filter: ${label(r)}`} onClick={() => remove(i)}>
            <X size={14} />
          </button>
        </span>
      ))}
      <Menu label="Filter by" items={menu} trigger={<Button variant="ghost" size="sm" icon={<ListFilter size={15} />}>Filter</Button>} />
    </>
  );
}

function FilterForm({ row, byId, values, onChange, onDone }: { row: FactRow; byId: Preds; values: string[]; onChange: (r: Row) => void; onDone: () => void }) {
  const [first] = useState(row.type === 'name' ? row.text : row.type === 'attr' ? row.value : '');
  const [text, setText] = useState(first);
  const [op, setOp] = useState<AttrOp>(row.type === 'attr' ? row.op : 'eq');
  const p = row.type === 'name' ? undefined : byId.get(row.predicate);
  const label = fieldLabel(row, byId);
  const numeric = isNumeric(p);
  const choices = isBool(p) ? ['true', 'false'] : p?.meta.options;

  const apply = (value: string, how = op) => {
    const typed = value.trim();
    const t = numeric && p?.meta.format ? String(parseAmount(typed) ?? typed) : typed;
    if (p?.meta.value_type !== 'date' && numeric && Number.isNaN(Number(t))) return;
    if (row.type === 'name') onChange({ type: 'name', text: t });
    if (row.type === 'attr') onChange({ ...row, op: how, value: t });
  };
  // Typing filters as it goes, once it pauses. An exact match waits for the whole word.
  useEffect(() => {
    if (text === first || (op === 'eq' && !numeric)) return;
    const t = setTimeout(() => text.trim() && apply(text), 300);
    return () => clearTimeout(t);
  }, [text]);

  if (row.type === 'edge') {
    const kind = (row.dir === 'out' ? p?.object_kind : p?.subject_kinds.length === 1 ? p.subject_kinds[0] : undefined) ?? undefined;
    return (
      <>
        <EntityPicker value={row.to} kind={kind === '*' ? undefined : kind} label={label} placeholder={`Any ${kind && kind !== '*' ? kindLabel(kind, 1) : 'entry'}`} onChange={(to) => onChange({ ...row, to })} />
        <div className="filter-dates">
          <label>
            From
            <Input type="date" value={row.from} onChange={(e) => onChange({ ...row, from: e.target.value })} />
          </label>
          <label>
            Until
            <Input type="date" value={row.until} onChange={(e) => onChange({ ...row, until: e.target.value })} />
          </label>
        </div>
      </>
    );
  }

  const typed = text.trim().toLowerCase();
  const offered = choices ?? (numeric ? [] : values.filter((v) => !typed || text === first || v.toLowerCase().includes(typed)).slice(0, 8));
  return (
    <form
      className="filter-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) apply(text);
        onDone();
      }}
    >
      {!choices && (
        <div className="filter-row">
          {row.type === 'attr' && (
            <Select
              label="How it matches"
              value={op}
              options={Object.entries(numeric ? { gte: NUMBER_OPS.gte, lte: NUMBER_OPS.lte, eq: NUMBER_OPS.eq } : TEXT_OPS).map(([value, l]) => ({ value, label: l }))}
              onChange={(v) => {
                setOp(v as AttrOp);
                if (text.trim()) apply(text, v as AttrOp);
              }}
            />
          )}
          <Input autoFocus aria-label={label} inputMode={numeric ? 'decimal' : undefined} value={text} placeholder={label} onChange={(e) => setText(e.target.value)} />
        </div>
      )}
      {offered.length > 0 && (
        <ul className="filter-values">
          {offered.map((v) => (
            <li key={v}>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  setOp('eq');
                  setText(v);
                  apply(v, 'eq');
                  onDone();
                }}
              >
                {shownValue(v, p)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
