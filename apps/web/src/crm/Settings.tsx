/** Stages, fields, imports and exports of a space. */
import { ArrowDown, ArrowUp, MoreHorizontal, Plus, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { kindLabel, plural, titled } from '../lib/format';
import { useTitle } from '../lib/hooks';
import { useKinds } from '../lib/session';
import { Button, ButtonLink, Dialog, IconButton, Input, Labeled, Menu, OPTION_COLORS, PageHeader, Select, toast, type OptionColor } from '../ui';
import { saveFile } from './Board';
import { FIRST_FIELD_TYPES, type Field, type FieldType, type ImportInfo, type Pipeline, type StageInput } from './client';
import { dayOf, dayText } from './format';
import { attempt, fieldsOf, spacePath, useCrm, useLoaded, useMe, usePeople } from './space';

export const FIELD_TYPES: { value: FieldType; label: string }[] = [
  { value: 'text', label: 'Text' },
  { value: 'select', label: 'One of a list' },
  { value: 'multi_select', label: 'Several of a list' },
  { value: 'number', label: 'Number' },
  { value: 'currency', label: 'Money' },
  { value: 'percent', label: 'Percentage' },
  { value: 'rating', label: 'Rating, one to five stars' },
  { value: 'date', label: 'Date' },
  { value: 'checkbox', label: 'Yes or no' },
  { value: 'member', label: 'Person on the team' },
  { value: 'entry', label: 'One entry' },
  { value: 'entries', label: 'Several entries' },
  { value: 'url', label: 'Web address' },
  { value: 'email', label: 'Email address' },
  { value: 'phone', label: 'Phone number' },
];
const typeLabel = (t: FieldType) => FIELD_TYPES.find((x) => x.value === t)!.label;
const hasOptions = (t: FieldType) => t === 'select' || t === 'multi_select';
const holdsEntries = (t: FieldType) => t === 'entry' || t === 'entries';
const ANY = '*';

function ColorPicker({ color, onChange }: { color: OptionColor; onChange: (c: OptionColor) => void }) {
  return (
    <Menu
      label="Colour"
      trigger={
        <button type="button" className="crm-color" aria-label={`Colour: ${color}`}>
          <span className="crm-dot" data-color={color} />
        </button>
      }
      items={OPTION_COLORS.map((c) => ({ label: c, icon: <span className="crm-dot" data-color={c} />, checked: c === color, onSelect: () => onChange(c) }))}
    />
  );
}

interface Item {
  id?: string;
  label: string;
  color: OptionColor;
}

/** Rows with a colour and a name that can be added, removed and moved: stages, or a field's options. */
function ItemList<T extends Item>({ items, onChange, make, what, extra }: { items: T[]; onChange: (items: T[]) => void; make: (color: OptionColor) => T; what: string; extra?: (item: T, set: (item: T) => void) => ReactNode }) {
  const set = (i: number, item: T) => onChange(items.map((x, j) => (j === i ? item : x)));
  const swap = (i: number, j: number) => onChange(items.map((x, k) => (k === i ? items[j]! : k === j ? items[i]! : x)));
  return (
    <div className="crm-items">
      {items.map((item, i) => (
        <div key={item.id ?? `new-${i}`} className="crm-item">
          <ColorPicker color={item.color} onChange={(color) => set(i, { ...item, color })} />
          <Input aria-label={`${what} ${i + 1}`} value={item.label} autoFocus={!item.id && item.label === ''} onChange={(e) => set(i, { ...item, label: e.target.value })} />
          {extra?.(item, (x) => set(i, x))}
          <Menu
            align="end"
            trigger={<IconButton label={`${item.label || what} actions`} icon={<MoreHorizontal size={16} />} tooltip={false} />}
            items={[
              { label: 'Move up', icon: <ArrowUp size={14} />, disabled: i === 0, onSelect: () => swap(i, i - 1) },
              { label: 'Move down', icon: <ArrowDown size={14} />, disabled: i === items.length - 1, onSelect: () => swap(i, i + 1) },
              { label: 'Remove', icon: <Trash2 size={14} />, danger: true, onSelect: () => onChange(items.filter((_, j) => j !== i)) },
            ]}
          />
        </div>
      ))}
      <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={() => onChange([...items, make(OPTION_COLORS[items.length % OPTION_COLORS.length]!)])}>
        Add {what.toLowerCase()}
      </Button>
    </div>
  );
}

type FieldPlace = { kind: string } | { pipeline_id: string };

function FieldDialog({ field, place, onClose }: { field?: Field; place: FieldPlace; onClose: () => void }) {
  const { crm, field_types = FIRST_FIELD_TYPES } = useCrm();
  const kinds = useKinds(['company', 'person']);
  const [name, setName] = useState(field?.name ?? '');
  const [type, setType] = useState<FieldType>(field?.type ?? 'text');
  const [options, setOptions] = useState<Item[]>(field?.options ?? []);
  const [target, setTarget] = useState(field?.target_kind ?? ANY);
  const [inverse, setInverse] = useState(field?.inverse_name ?? '');
  // An older server does not know that a field has another side.
  const twoSided = holdsEntries(type) && field_types.includes('entries');
  const list = options.map((o) => ({ ...o, label: o.label.trim() })).filter((o) => o.label);
  const removed = field?.options.filter((o) => !list.some((x) => x.id === o.id)) ?? [];
  const save = async () => {
    const saved = field
      ? await attempt(() => crm.updateField(field.id, { name, ...(hasOptions(type) ? { options: list } : {}), ...(twoSided ? { inverse_name: inverse.trim() || null } : {}) }))
      : await attempt(() => crm.addField({ ...place, name, type, ...(hasOptions(type) ? { options: list } : {}), ...(twoSided ? { target_kind: target === ANY ? null : target, inverse_name: inverse.trim() || null } : {}) }));
    if (saved) onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={field ? field.name : 'New field'}
      actions={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!name.trim()} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <Labeled label="Name">{(id) => <Input id={id} autoFocus={!field} value={name} onChange={(e) => setName(e.target.value)} />}</Labeled>
      {!field && <Labeled label="Holds">{(id) => <Select id={id} label="Holds" value={type} onChange={(v) => setType(v as FieldType)} options={FIELD_TYPES.filter((t) => field_types.includes(t.value))} />}</Labeled>}
      {twoSided && !field && (
        <Labeled label="Of kind">{(id) => <Select id={id} label="Of kind" value={target} onChange={setTarget} options={[{ value: ANY, label: 'Any kind' }, ...kinds.map((k) => ({ value: k, label: titled(kindLabel(k)) }))]} />}</Labeled>
      )}
      {twoSided && (
        <Labeled label="Name on the other entry’s page">{(id) => <Input id={id} value={inverse} placeholder="Not shown there" onChange={(e) => setInverse(e.target.value)} />}</Labeled>
      )}
      {hasOptions(type) && <ItemList what="Option" items={options} onChange={setOptions} make={(color) => ({ label: '', color })} />}
      {removed.length > 0 && <p className="field-error">Removing {removed.map((o) => o.label).join(', ')} also clears it wherever it is chosen.</p>}
    </Dialog>
  );
}

function Fields({ title, fields, place }: { title: string; fields: Field[]; place: FieldPlace }) {
  const { crm, can_manage } = useCrm();
  const [editing, setEditing] = useState<Field | 'new' | null>(null);
  const [removing, setRemoving] = useState<Field | null>(null);
  return (
    <section className="crm-section" aria-label={title}>
      <h3>{title}</h3>
      <ul className="crm-list">
        {fields.map((f) => (
          <li key={f.id} className="crm-field-row">
            {can_manage ? (
              <button type="button" className="crm-value" onClick={() => setEditing(f)}>
                {f.name}
              </button>
            ) : (
              <span>{f.name}</span>
            )}
            <span className="muted">
              {typeLabel(f.type)}
              {hasOptions(f.type) && ` · ${plural(f.options.length, 'option')}`}
              {f.target_kind && ` · ${kindLabel(f.target_kind)}`}
              {f.inverse_name && ` · “${f.inverse_name}” on their page`}
            </span>
            {can_manage && <IconButton className="crm-reveal" size="sm" label={`Delete ${f.name}`} icon={<Trash2 size={14} />} onClick={() => setRemoving(f)} />}
          </li>
        ))}
      </ul>
      {can_manage && (
        <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={() => setEditing('new')}>
          Add field
        </Button>
      )}
      {editing && <FieldDialog place={place} field={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
      {removing && (
        <ConfirmDelete title={`Delete ${removing.name}?`} onClose={() => setRemoving(null)} onDelete={() => crm.removeField(removing.id)}>
          Everything entered in this field is deleted with it.
        </ConfirmDelete>
      )}
    </section>
  );
}

export function ConfirmDelete({ title, children, action = 'Delete', onClose, onDelete }: { title: string; children: ReactNode; action?: string; onClose: () => void; onDelete: () => Promise<unknown> }) {
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={title}
      actions={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={async () => {
              if (await attempt(() => onDelete().then(() => true))) onClose();
            }}
          >
            {action}
          </Button>
        </>
      }
    >
      <p>{children}</p>
    </Dialog>
  );
}

const STAGE_TYPES = [
  { value: 'open', label: 'In progress' },
  { value: 'won', label: 'Won' },
  { value: 'lost', label: 'Lost' },
];

type StageItem = Item & Pick<StageInput, 'type'>;

function PipelineEditor({ pipeline }: { pipeline: Pipeline }) {
  const space = useCrm();
  const { crm, can_manage } = space;
  const [name, setName] = useState(pipeline.name);
  const [stages, setStages] = useState<StageItem[]>(pipeline.stages.map((s) => ({ id: s.id, label: s.name, color: s.color, type: s.type })));
  const [removing, setRemoving] = useState(false);
  const next = stages.filter((s) => s.label.trim()).map(({ label, ...s }) => ({ ...s, name: label.trim() }));
  const same = name === pipeline.name && JSON.stringify(next.map((s) => [s.id, s.name, s.color, s.type])) === JSON.stringify(pipeline.stages.map((s) => [s.id, s.name, s.color, s.type]));
  const save = async () => {
    const saved = await attempt(() => crm.updatePipeline(pipeline.id, { name, stages: next }));
    if (!saved) return;
    setStages(saved.stages.map((s) => ({ id: s.id, label: s.name, color: s.color, type: s.type })));
    toast('Saved');
  };
  return (
    <div className="crm-pipeline-editor">
      {can_manage && (
        <section className="crm-section" aria-label="Stages">
          <Labeled label="Pipeline name">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} />}</Labeled>
          <h3>Stages</h3>
          <ItemList
            what="Stage"
            items={stages}
            onChange={setStages}
            make={(color) => ({ label: '', color, type: 'open' as const })}
            extra={(s, set) => <Select size="sm" label="Counts as" value={s.type} onChange={(v) => set({ ...s, type: v as StageItem['type'] })} options={STAGE_TYPES} />}
          />
          <div className="crm-row">
            <Button variant="primary" disabled={same || !name.trim() || next.length === 0} onClick={() => void save()}>
              Save
            </Button>
            <Button variant="danger" className="crm-end" onClick={() => setRemoving(true)}>
              Delete pipeline
            </Button>
          </div>
        </section>
      )}
      <Fields title={`Fields on every ${pipeline.name} card`} fields={fieldsOf(space, { pipeline: pipeline.id })} place={{ pipeline_id: pipeline.id }} />
      {removing && (
        <ConfirmDelete title={`Delete ${pipeline.name}?`} onClose={() => setRemoving(false)} onDelete={() => crm.removePipeline(pipeline.id)}>
          {pipeline.cards ? `Its ${plural(pipeline.cards, 'card')} and their fields are deleted. ` : ''}The entries stay, with their notes and tasks.
        </ConfirmDelete>
      )}
    </div>
  );
}

function Imports() {
  const { crm, space, can_manage } = useCrm();
  const me = useMe();
  const { nameOf } = usePeople();
  const [undoing, setUndoing] = useState<ImportInfo | null>(null);
  const { data } = useLoaded(`${space}:imports`, (signal) => crm.imports(signal));
  const list = data?.imports.filter((i) => i.counts.rows) ?? [];
  if (!list.length) return null;
  return (
    <section className="crm-section" aria-label="Past imports">
      <h3>Past imports</h3>
      <ul className="crm-list">
        {list.map((i) => (
          <li key={i.id} className="crm-field-row">
            <span>{i.filename ?? 'Import'}</span>
            <span className="muted">
              {plural(i.counts.created ?? 0, 'new entry', 'new entries')}, {(i.counts.updated ?? 0).toLocaleString('en-US')} updated · {nameOf(i.created_by)}, {dayText(dayOf(i.created_at))}
            </span>
            {i.status === 'undone' ? (
              <span className="muted">Undone</span>
            ) : (
              (can_manage || i.created_by === me) && (
                <Button size="sm" variant="ghost" onClick={() => setUndoing(i)}>
                  Undo
                </Button>
              )
            )}
          </li>
        ))}
      </ul>
      {undoing && (
        <ConfirmDelete title={`Undo ${undoing.filename ?? 'this import'}?`} action="Undo import" onClose={() => setUndoing(null)} onDelete={() => crm.undoImport(undoing.id).then((r) => toast(r.kept ? `Undone. ${plural(r.kept, 'entry', 'entries')} someone has worked on since stayed.` : 'Undone'))}>
          What it added is taken out, and values it replaced come back. Entries someone has written about since stay.
        </ConfirmDelete>
      )}
    </section>
  );
}

const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'INR', 'JPY', 'SGD', 'BRL', 'ILS', 'SEK'];

export function CrmSettingsPage() {
  const space = useCrm();
  const { crm, pipelines, currency, can_manage } = space;
  const kinds = useKinds(['company', 'person']);
  const [params, setParams] = useSearchParams();
  const [shown, setShown] = useState<string[]>([]);
  useTitle('Fields and data');
  const pipeline = pipelines.find((p) => p.id === params.get('pipeline')) ?? pipelines[0];
  const withFields = kinds.filter((k) => fieldsOf(space, { kind: k }).length || pipelines.some((p) => p.kind === k) || shown.includes(k));
  const others = kinds.filter((k) => !withFields.includes(k));
  const day = new Date().toISOString().slice(0, 10);
  return (
    <div className="crm-page">
      <PageHeader
        title="Fields and data"
        actions={
          <>
            <Menu
              align="end"
              trigger={<IconButton label="Import and export" icon={<MoreHorizontal size={16} />} tooltip={false} />}
              items={[
                { label: 'Import a CSV', to: spacePath(space.space, '/import') },
                'separator',
                ...withFields.map((k) => ({ label: `Export ${kindLabel(k)} (CSV)`, onSelect: () => void saveFile(() => crm.exportCsv({ kind: k }), `${kindLabel(k)}-${day}.csv`) })),
                { label: 'Export everything (JSON)', onSelect: () => void saveFile(() => crm.exportJson(), `crm-${day}.json`) },
              ]}
            />
            {can_manage && (
              <ButtonLink icon={<Plus size={16} />} to={spacePath(space.space, '/start')}>
                New pipeline
              </ButtonLink>
            )}
          </>
        }
      />
      <div className="crm-page-body crm-settings">
        {pipeline && (
          <>
            {pipelines.length > 1 && (
              <Select label="Pipeline" value={pipeline.id} onChange={(id) => setParams({ pipeline: id }, { replace: true })} options={pipelines.map((p) => ({ value: p.id, label: p.name }))} />
            )}
            <PipelineEditor key={pipeline.id} pipeline={pipeline} />
          </>
        )}
        {withFields.map((k) => (
          <Fields key={k} title={`Fields on ${kindLabel(k)}`} fields={fieldsOf(space, { kind: k })} place={{ kind: k }} />
        ))}
        {can_manage && others.length > 0 && (
          <Menu
            trigger={
              <Button size="sm" variant="ghost" icon={<Plus size={14} />}>
                Fields on something else
              </Button>
            }
            items={others.map((k) => ({ label: kindLabel(k), onSelect: () => setShown((s) => [...s, k]) }))}
          />
        )}
        {can_manage && (
          <section className="crm-section" aria-label="Currency">
            <h3>Currency</h3>
            <Select label="Currency" value={currency} onChange={(c) => void attempt(() => crm.setCurrency(c))} options={[...new Set([currency, ...CURRENCIES])].map((c) => ({ value: c, label: c }))} />
          </section>
        )}
        <Imports />
      </div>
    </div>
  );
}
