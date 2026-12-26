/** A custom field's value: how it reads, and how it is changed in place. */
import { ArrowUpRight } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Client, EntityRef } from '../api';
import { useApi, useAsync } from '../lib/hooks';
import { Avatar, Checkbox, EntityChip, Input, ListEditor, Menu, OptionTag, Popover, Rating, type DataColumn, type MenuItem } from '../ui';
import { contactHref } from '../lib/format';
import type { Field, Person } from './client';
import { readNew } from './FindEntry';
import { dayText, moneyText, parseAmount } from './format';
import { attempt, personName, useCrm, usePeople, type ReadySpace } from './space';

export function PersonPic({ person, size = 20 }: { person: Person; size?: number }) {
  return <Avatar entity={{ id: person.id, kind: 'person', name: personName(person, person.id), avatar: person.avatar }} size={size} />;
}

export function PersonLabel({ id }: { id: string }) {
  const { find, nameOf } = usePeople();
  return (
    <span className="crm-person">
      <PersonPic person={find(id)} />
      <span>{nameOf(id)}</span>
    </span>
  );
}

const idsIn = (value: unknown): string[] => (Array.isArray(value) ? (value as string[]) : typeof value === 'string' ? [value] : []);

/** The entries that ids stand for, by name once it is known. */
function useEntries(ids: string[]): EntityRef[] {
  const client = useApi();
  const { data } = useAsync(ids.length ? `crm-refs:${ids.join()}` : null, (signal) => client.entities(ids, { signal }));
  return ids.map((id) => data?.find((e) => e.id === id) ?? { id, kind: id.split(':')[1]!, name: null });
}

/** How to look for entries of a kind, or of any, and add one that is not there: to a space, not to the graph. */
export const finderFor = (client: Client, { crm }: Pick<ReadySpace, 'crm'>, kind?: string | null): Pick<DataColumn, 'search' | 'create'> => ({
  search: (text) => (text ? client.search(text, { kind: kind ?? undefined, limit: 8 }) : Promise.resolve([])),
  ...(kind && {
    create: async (text) => {
      const entry = readNew(text, kind);
      const made = await attempt(() => crm.addEntry({ kind, ...entry }));
      return made && { id: made.id, kind, name: entry.name ?? text };
    },
  }),
});

/** Entries as chips, with a search to add and remove them. */
export function EditEntries({ label, entries, kind, single, onSave }: { label: string; entries: EntityRef[]; kind?: string | null; single?: boolean; onSave: (entries: EntityRef[]) => void }) {
  const client = useApi();
  const column: DataColumn = { id: 'entries', label, type: 'record', single, ...finderFor(client, useCrm(), kind) };
  return (
    <span className="crm-entries">
      {entries.map((e) => (
        <EntityChip key={e.id} entity={e} />
      ))}
      <Popover
        label={label}
        className="list-editor-pop"
        trigger={
          <button type="button" className="crm-value" aria-label={`${label}: change`}>
            <span className="crm-empty">{entries.length ? 'Edit' : 'Add'}</span>
          </button>
        }
      >
        {(close) => (
          <ListEditor
            column={column}
            value={{ items: entries }}
            label={label}
            onCancel={close}
            onCommit={(v) => {
              onSave((v as { items: EntityRef[] } | null)?.items ?? []);
              if (single) close();
            }}
          />
        )}
      </Popover>
    </span>
  );
}

function EntriesField({ field, value, onSave }: { field: Field; value: unknown; onSave: (value: unknown) => void }) {
  const single = field.type === 'entry';
  return (
    <EditEntries
      label={field.name}
      entries={useEntries(idsIn(value))}
      kind={field.target_kind}
      single={single}
      onSave={(entries) => onSave(!entries.length ? null : single ? entries[0]!.id : entries.map((e) => e.id))}
    />
  );
}

/** A value as text, a tag, a person or a link; nothing when it is empty. */
export function FieldValue({ field, value }: { field: Field; value: unknown }): ReactNode {
  const { currency } = useCrm();
  if (value === null || value === undefined) return null;
  switch (field.type) {
    case 'currency':
      return moneyText(Number(value), currency);
    case 'number':
    case 'percent':
      return Number(value).toLocaleString('en-US') + (field.type === 'percent' ? '%' : '');
    case 'date':
      return dayText(String(value));
    case 'checkbox':
      return value ? 'Yes' : 'No';
    case 'select':
    case 'multi_select': {
      const ids = Array.isArray(value) ? value : [value];
      return (
        <span className="crm-tags">
          {field.options.filter((o) => ids.includes(o.id)).map((o) => (
            <OptionTag key={o.id} option={o} />
          ))}
        </span>
      );
    }
    case 'member':
      return <PersonLabel id={String(value)} />;
    case 'url':
    case 'email':
      return <span className="crm-line">{String(value).replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}</span>;
    default:
      return String(value);
  }
}

/** Text that turns into an input when clicked. Enter or leaving saves, Escape puts it back. */
export function EditText({
  label,
  value,
  shown,
  empty = 'Add',
  type = 'text',
  multiline,
  onSave,
}: {
  label: string;
  value: string;
  shown?: ReactNode;
  empty?: string;
  type?: 'text' | 'date';
  multiline?: boolean;
  /** `was` is the text when editing began: the value may have been loaded again since. */
  onSave: (value: string, was: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const was = useRef(value);
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const editing = draft !== null;
  useEffect(() => {
    if (editing) ref.current?.focus();
  }, [editing]);

  if (!editing) {
    return (
      <button type="button" className="crm-value" aria-label={`${label}: ${value || 'empty'}`} 
        onClick={() => {
          was.current = value;
          setDraft(value);
        }}
      >
        {shown || value || <span className="crm-empty">{empty}</span>}
      </button>
    );
  }
  const done = (save: boolean) => {
    setDraft(null);
    if (save && draft.trim() !== was.current) onSave(draft.trim(), was.current);
  };
  const props = {
    ref,
    value: draft,
    'aria-label': label,
    onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
    onBlur: () => done(true),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        done(false);
      } else if (e.key === 'Enter' && !(multiline && e.shiftKey)) {
        e.preventDefault();
        done(true);
      }
    },
  };
  return multiline ? <textarea className="field area crm-edit" rows={3} {...props} /> : <Input className="crm-edit" type={type} {...props} />;
}

export function PersonPicker({ label, value, onChange, children }: { label: string; value: string | null; onChange: (id: string | null) => void; children?: ReactNode }) {
  const { people } = useCrm();
  const items: MenuItem[] = [
    ...people.map((p) => ({ label: personName(p, p.id), icon: <PersonPic person={p} size={16} />, checked: p.id === value, onSelect: () => onChange(p.id) })),
    'separator',
    { label: 'Nobody', checked: value === null, onSelect: () => onChange(null) },
  ];
  return (
    <Menu
      label={label}
      items={items}
      trigger={
        <button type="button" className="crm-value" aria-label={label}>
          {children ?? (value ? <PersonLabel id={value} /> : <span className="crm-empty">Nobody</span>)}
        </button>
      }
    />
  );
}

/** A field's value with the right way to change it. `onSave(null)` clears it; `was` is what it was when typing began. */
export function FieldEditor({ field, value, onSave }: { field: Field; value: unknown; onSave: (value: unknown, was?: unknown) => void }) {
  const typed = (v: string, was: string) => onSave(v || null, was || null);
  const shown = <FieldValue field={field} value={value} />;
  const has = value !== null && value !== undefined;
  const open = (
    <button type="button" className="crm-value" aria-label={`${field.name}: change`}>
      {has ? shown : <span className="crm-empty">Add</span>}
    </button>
  );
  switch (field.type) {
    case 'checkbox':
      return (
        <span className="crm-value">
          <Checkbox checked={value === true} label={field.name} onChange={(v) => onSave(v)} />
        </span>
      );
    case 'member':
      return <PersonPicker label={`${field.name}: change`} value={(value as string) ?? null} onChange={(v) => onSave(v)} />;
    case 'select':
      return (
        <Menu
          label={field.name}
          trigger={open}
          items={[
            ...field.options.map((o) => ({ label: <OptionTag option={o} />, checked: value === o.id, onSelect: () => onSave(o.id) })),
            ...(has ? (['separator', { label: 'Clear', onSelect: () => onSave(null) }] as MenuItem[]) : []),
          ]}
        />
      );
    case 'multi_select': {
      const ids = Array.isArray(value) ? (value as string[]) : [];
      const flip = (id: string) => {
        const next = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
        onSave(next.length ? next : null);
      };
      return <Menu label={field.name} trigger={open} items={field.options.map((o) => ({ label: <OptionTag option={o} />, checked: ids.includes(o.id), onSelect: () => flip(o.id) }))} />;
    }
    case 'entry':
    case 'entries':
      return <EntriesField field={field} value={value} onSave={(v) => onSave(v)} />;
    case 'rating':
      return (
        <span className="crm-value">
          <Rating value={(value as number) ?? null} label={field.name} onChange={(v) => onSave(v)} />
        </span>
      );
    case 'date':
      return <EditText type="date" label={field.name} value={(value as string) ?? ''} shown={has && shown} onSave={typed} />;
    case 'url':
    case 'email':
    case 'phone': {
      const href = field.type === 'url' ? String(value) : contactHref(field.type, String(value));
      return (
        <span className="crm-entry-value">
          <EditText label={field.name} value={(value as string) ?? ''} shown={has && shown} onSave={typed} />
          {has && (
            <a className="icon-btn sm" href={href} {...(field.type === 'url' ? { target: '_blank', rel: 'noopener noreferrer nofollow' } : {})} aria-label={`Open ${field.name}`}>
              <ArrowUpRight size={14} />
            </a>
          )}
        </span>
      );
    }
    case 'number':
    case 'currency':
    case 'percent':
      return <EditText label={field.name} value={has ? String(value) : ''} shown={has && shown} onSave={(v, was) => onSave(v ? (parseAmount(v) ?? v) : null, was ? Number(was) : null)} />;
    default:
      return <EditText label={field.name} multiline={field.type === 'text'} value={has ? String(value) : ''} shown={has && shown} onSave={typed} />;
  }
}

/** An amount someone types: "1.2M" is fine. Calls back with null when emptied, not at all when it makes no sense. */
export function EditMoney({ label, value, onSave }: { label: string; value: number | null; onSave: (value: number | null, was: number | null) => void }) {
  const { currency } = useCrm();
  return (
    <EditText
      label={label}
      value={value === null ? '' : String(value)}
      shown={value !== null && moneyText(value, currency)}
      onSave={(v, was) => {
        const n = v ? parseAmount(v) : null;
        if (!v || n !== null) onSave(n, was ? Number(was) : null);
      }}
    />
  );
}
