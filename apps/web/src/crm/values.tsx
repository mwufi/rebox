/** A custom field's value: how it reads, and how it is changed in place. */
import { ArrowUpRight, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { EntityRef } from '../api';
import { useApi, useAsync } from '../lib/hooks';
import { Avatar, Checkbox, EntityChip, IconButton, Input, Menu, OptionTag, Popover, type MenuItem } from '../ui';
import type { Field, Person } from './client';
import { FindEntry } from './FindEntry';
import { dayText, moneyText, parseMoney } from './format';
import { personName, useCrm, usePeople } from './space';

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

/** The entry an id stands for, by name. */
function EntryById({ id }: { id: string }) {
  const client = useApi();
  const { data } = useAsync(`crm-ref:${id}`, async (signal) => (await client.entities([id], { signal }))[0] ?? null);
  const ref: EntityRef = data ?? { id, kind: id.split(':')[1]!, name: null };
  return <EntityChip entity={ref} />;
}

/** A value as text, a tag, a person or a link; nothing when it is empty. */
export function FieldValue({ field, value }: { field: Field; value: unknown }): ReactNode {
  const { currency } = useCrm();
  if (value === null || value === undefined) return null;
  switch (field.type) {
    case 'currency':
      return moneyText(Number(value), currency);
    case 'number':
      return Number(value).toLocaleString('en-US');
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
    case 'entry':
      return <EntryById id={String(value)} />;
    case 'url':
      return String(value).replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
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
  onSave: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const editing = draft !== null;
  useEffect(() => {
    if (editing) ref.current?.focus();
  }, [editing]);

  if (!editing) {
    return (
      <button type="button" className="crm-value" aria-label={`${label}: ${value || 'empty'}`} onClick={() => setDraft(value)}>
        {shown || value || <span className="crm-empty">{empty}</span>}
      </button>
    );
  }
  const done = (save: boolean) => {
    setDraft(null);
    if (save && draft.trim() !== value) onSave(draft.trim());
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

/** A field's value with the right way to change it. `onSave(null)` clears it. */
export function FieldEditor({ field, value, onSave }: { field: Field; value: unknown; onSave: (value: unknown) => void }) {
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
          <Checkbox checked={value === true} label={field.name} onChange={onSave} />
        </span>
      );
    case 'member':
      return <PersonPicker label={`${field.name}: change`} value={(value as string) ?? null} onChange={onSave} />;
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
      return (
        <span className="crm-entry-value">
          {has && shown}
          <Popover label={field.name} trigger={has ? <IconButton size="sm" label={`Change ${field.name}`} icon={<ArrowUpRight size={14} />} /> : open}>
            {(close) => (
              <>
                <FindEntry
                  label={field.name}
                  onPick={(e) => {
                    onSave(e.id);
                    close();
                  }}
                />
                {has && (
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => {
                      onSave(null);
                      close();
                    }}
                  >
                    <X size={14} /> Clear
                  </button>
                )}
              </>
            )}
          </Popover>
        </span>
      );
    case 'date':
      return <EditText type="date" label={field.name} value={(value as string) ?? ''} shown={has && shown} onSave={(v) => onSave(v || null)} />;
    case 'url':
      return (
        <span className="crm-entry-value">
          <EditText label={field.name} value={(value as string) ?? ''} shown={has && shown} onSave={(v) => onSave(v || null)} />
          {has && (
            <a className="icon-btn sm" href={String(value)} target="_blank" rel="noopener noreferrer nofollow" aria-label={`Open ${field.name}`}>
              <ArrowUpRight size={14} />
            </a>
          )}
        </span>
      );
    default:
      return <EditText label={field.name} multiline={field.type === 'text'} value={has ? String(value) : ''} shown={has && shown} onSave={(v) => onSave(v || null)} />;
  }
}

/** An amount someone types: "1.2M" is fine. Calls back with null when emptied, not at all when it makes no sense. */
export function EditMoney({ label, value, onSave }: { label: string; value: number | null; onSave: (value: number | null) => void }) {
  const { currency } = useCrm();
  return (
    <EditText
      label={label}
      value={value === null ? '' : String(value)}
      shown={value !== null && moneyText(value, currency)}
      onSave={(v) => {
        const n = v ? parseMoney(v) : null;
        if (!v || n !== null) onSave(n);
      }}
    />
  );
}
