import { Check, Plus, Search } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { EntityRef } from '../../api';
import { dayText, displayName, initials, isUrlLike, relativeTime, valueText } from '../../lib/format';
import { Avatar, EntityChip, OptionTag } from '../Entity';
import { Checkbox, Rating } from '../Field';
import type { CellType, DataColumn, Member, Records } from './types';

const isRecords = (v: unknown): v is Records => typeof v === 'object' && v !== null && Array.isArray((v as Records).items);
const isBlank = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0) || (isRecords(v) && v.items.length === 0);

const money = (n: number, currency = 'USD') => {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n);
  } catch {
    return `${n.toLocaleString('en-US')} ${currency}`;
  }
};

const host = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');

export const isNumeric = (type: CellType) => type === 'number' || type === 'currency' || type === 'percent' || type === 'rating';
/** Where a contact detail leads. */
export const contactHref = (type: 'email' | 'phone', value: string) => (type === 'email' ? `mailto:${value}` : `tel:${value.replace(/[^+\d]/g, '')}`);

/** A number as it reads in a cell. */
function amount(column: DataColumn, n: number): string {
  if (column.type === 'currency') return money(n, column.currency);
  return n.toLocaleString('en-US', { useGrouping: !column.plain, maximumFractionDigits: 20 }) + (column.type === 'percent' ? '%' : column.type === 'rating' ? ' of 5' : '');
}

/** A cell in a line of text, where nothing else says what a number counts. */
export function cellPhrase(column: DataColumn, value: unknown): string {
  if (typeof value !== 'number') return cellText(column, value);
  return column.type === 'currency' ? amount(column, value) : `${column.label} ${amount(column, value)}`;
}

/** A cell as plain text, for copying and export. */
export function cellText(column: DataColumn, value: unknown): string {
  if (isBlank(value)) return '';
  const label = (id: string) => column.options?.find((o) => o.id === id)?.label ?? id;
  if (isRecords(value)) return value.items.map(displayName).join(', ') + (value.more ? ` +${value.more}` : '');
  if (column.type === 'select') return label(String(value));
  if (column.type === 'multi-select' && Array.isArray(value)) return value.map((v) => label(String(v))).join(', ');
  if (column.type === 'member') return column.members?.find((m) => m.id === value)?.name ?? String(value);
  if (column.type === 'checkbox') return value ? 'Yes' : 'No';
  return typeof value === 'number' ? `${value}${column.type === 'percent' ? '%' : ''}` : valueText(value);
}

export function MemberChip({ member }: { member: Member }) {
  return (
    <span className="member">
      <span className="member-pic" aria-hidden="true">
        {member.avatar ? <img src={member.avatar} alt="" referrerPolicy="no-referrer" /> : initials(member.name)}
      </span>
      {member.name}
    </span>
  );
}

export function CellView({ column, value, onEdit, label }: { column: DataColumn; value: unknown; onEdit?: (value: unknown) => void; label: string }): ReactNode {
  if (column.type === 'checkbox') return <Checkbox checked={value === true} disabled={!column.editable} onChange={(c) => onEdit?.(c)} label={label} tabIndex={-1} />;
  if (isBlank(value)) return null;
  switch (column.type) {
    case 'number':
    case 'currency':
    case 'percent':
      return typeof value === 'number' ? amount(column, value) : valueText(value);
    case 'rating':
      return <Rating value={Number(value)} label={column.label} />;
    case 'email':
    case 'phone':
      return (
        <a href={contactHref(column.type, String(value))} className="cell-url" tabIndex={-1}>
          {String(value)}
        </a>
      );
    case 'date':
      return dayText(String(value));
    case 'relative-date':
      return <span title={dayText(String(value))}>{relativeTime(String(value))}</span>;
    case 'select': {
      const o = column.options?.find((x) => x.id === value);
      return o ? <OptionTag option={o} /> : String(value);
    }
    case 'multi-select':
      return (
        <span className="cell-many">
          {(value as string[]).map((id) => (
            <OptionTag key={id} option={column.options?.find((x) => x.id === id) ?? { id, label: id }} />
          ))}
        </span>
      );
    case 'member':
      return <MemberChip member={column.members?.find((m) => m.id === value) ?? { id: String(value), name: String(value) }} />;
    case 'record':
      return isRecords(value) ? (
        <span className="cell-many">
          {value.items.map((e) => (
            <EntityChip key={e.id} entity={e} size={18} tabIndex={-1} picture="own" />
          ))}
          {value.more ? <span className="muted">+{value.more.toLocaleString('en-US')}</span> : null}
        </span>
      ) : null;
    case 'url': {
      const url = String(value);
      const href = isUrlLike(url) ? url : `https://${url}`;
      return (
        <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="cell-url" tabIndex={-1}>
          {host(url)}
        </a>
      );
    }
    default:
      return <span className="cell-text">{valueText(value)}</span>;
  }
}

export interface EditorProps {
  column: DataColumn;
  value: unknown;
  label: string;
  onCommit: (value: unknown) => void;
  onCancel: () => void;
}

/** Whether the editor opens under the cell instead of in it. */
export const opensUnder = (c: DataColumn) => c.type === 'select' || c.type === 'multi-select' || c.type === 'member' || c.type === 'record';

/** Typed into the cell itself. Enter and leaving the cell save, Escape does not. */
export function InlineEditor({ column, value, label, onCommit, onCancel }: EditorProps) {
  const numeric = isNumeric(column.type);
  const [text, setText] = useState(value === undefined || value === null ? '' : column.type === 'date' ? String(value).slice(0, 10) : String(value));
  const done = useRef(false);
  const commit = () => {
    if (done.current) return;
    done.current = true;
    const t = text.trim();
    if (!numeric) return onCommit(t || null);
    const n = Number(t.replace(/[^0-9.-]/g, ''));
    if (t && Number.isNaN(n)) return onCancel();
    onCommit(t ? n : null);
  };
  return (
    <input
      className="cell-input"
      autoFocus
      aria-label={label}
      type={column.type === 'date' ? 'date' : 'text'}
      inputMode={numeric ? 'decimal' : column.type === 'url' ? 'url' : undefined}
      value={text}
      onFocus={(e) => column.type !== 'date' && e.target.select()}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') {
          done.current = true;
          onCancel();
        }
      }}
    />
  );
}

interface Choice {
  id: string;
  text: string;
  node: ReactNode;
  value: unknown;
}

/** A searchable list of choices. One pick saves and closes; many-valued columns save on every tick. */
export function ListEditor({ column, value, label, onCommit, onCancel }: EditorProps) {
  const many = column.type === 'multi-select' || (column.type === 'record' && !column.single);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const [{ found, by }, setFound] = useState<{ found: EntityRef[]; by: string }>({ found: [], by: '' });
  const records = isRecords(value) ? value.items : [];
  const { search } = column;

  useEffect(() => {
    if (column.type !== 'record' || !search) return;
    let live = true;
    const t = setTimeout(() => void search(q.trim()).then((r) => live && setFound({ found: r, by: q.trim() }), () => {}), 120);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [column.type, search, q]);

  const match = (s: string) => s.toLowerCase().includes(q.trim().toLowerCase());
  const entity = (e: EntityRef): Choice => ({ id: e.id, text: displayName(e), value: e, node: <><Avatar entity={e} size={20} /> {displayName(e)}</> });
  const choices: Choice[] =
    column.type === 'record'
      ? [...records.filter((e) => match(displayName(e))).map(entity), ...found.filter((e) => !records.some((r) => r.id === e.id)).map(entity)]
      : column.type === 'member'
        ? (column.members ?? []).filter((m) => match(m.name)).map((m) => ({ id: m.id, text: m.name, value: m.id, node: <MemberChip member={m} /> }))
        : (column.options ?? []).filter((o) => match(o.label)).map((o) => ({ id: o.id, text: o.label, value: o.id, node: <OptionTag option={o} /> }));
  const picked = new Set(column.type === 'record' ? records.map((r) => r.id) : Array.isArray(value) ? (value as string[]) : isBlank(value) ? [] : [String(value)]);

  const { create } = column;
  // Only once the search has answered: adding too early would make a second one.
  if (create && q.trim() && by === q.trim()) choices.push({ id: 'new', text: q, value: null, node: <><Plus size={16} aria-hidden /> Add “{q.trim()}”</> });

  const pick = async (c: Choice | undefined) => {
    if (!c) return;
    if (c.id === 'new') {
      const made = await create!(q.trim());
      if (!made) return;
      c = entity(made);
      setQ('');
    }
    const on = !picked.has(c.id);
    if (!many) onCommit(on ? (column.type === 'record' ? { items: [c.value] } : c.value) : null);
    else if (column.type === 'record') onCommit({ items: on ? [...records, c.value as EntityRef] : records.filter((r) => r.id !== c.id) });
    else onCommit(on ? [...picked, c.id] : [...picked].filter((id) => id !== c.id));
  };
  const at = Math.min(active, Math.max(0, choices.length - 1));
  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((at + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % Math.max(1, choices.length));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      void pick(choices[at]);
    } else if (e.key === 'Escape') onCancel();
  };

  return (
    <div className="list-editor">
      <label className="list-editor-search">
        <Search size={14} aria-hidden />
        <input
          autoFocus
          aria-label={label}
          placeholder="Search"
          value={q}
          onKeyDown={onKeyDown}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
        />
      </label>
      <ul role="listbox" aria-label={label} aria-multiselectable={many}>
        {choices.map((c, i) => (
          <li key={c.id} role="option" aria-selected={picked.has(c.id)} data-highlighted={i === at || undefined} className="menu-item" onMouseMove={() => setActive(i)} onClick={() => void pick(c)}>
            <span className="menu-label">{c.node}</span>
            {picked.has(c.id) && <Check size={14} aria-hidden />}
          </li>
        ))}
        {choices.length === 0 && <li className="list-editor-none">{column.type === 'record' && !q ? 'Type a name' : 'Nothing found'}</li>}
      </ul>
    </div>
  );
}
