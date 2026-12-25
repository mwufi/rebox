/** What the graph keeps: its kinds, and the fields on each. */
import { MoreHorizontal, Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { KindName, Predicate } from '../../api';
import { KindGlyph } from '../../components/bits';
import { CURRENCIES } from '../../crm/format';
import { incomingLabel, labelOf } from '../../lib/facts';
import { kindLabel, pluralOf, titled } from '../../lib/format';
import { clearCache, useApi, usePredicates } from '../../lib/hooks';
import { OWN_KINDS } from '../../lib/kinds';
import { useSession } from '../../lib/session';
import { sentence } from '../../lib/signin';
import { FIELD_TYPES, fieldType, fieldTypes, hasOptions, kindIdFor, newField, type FieldType } from '../../lib/vocabulary';
import { Button, Dialog, IconButton, Input, Labeled, Menu, Select, TextArea, toast } from '../../ui';

const ANY = { value: '*', label: 'Any entry' };
const linesOf = (text: string) => [...new Set(text.split('\n').map((l) => l.trim()).filter(Boolean))];
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function useSave(onDone: () => void) {
  const { refresh } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (what: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await what();
      clearCache();
      refresh();
      onDone();
    } catch (err) {
      setError(sentence(err));
    } finally {
      setBusy(false);
    }
  };
  return { save, busy, error, setError };
}

function KindDialog({ id, kinds, onClose }: { id?: string; kinds: string[]; onClose: (made?: string) => void }) {
  const client = useApi();
  const [one, setOne] = useState(id ? titled(kindLabel(id, 1)) : '');
  const [many, setMany] = useState<string | null>(id ? titled(kindLabel(id)) : null);
  const [made] = useState<{ id?: string }>({});
  const { save, busy, error, setError } = useSave(() => onClose(made.id));
  const plural = many ?? pluralOf(one.trim());
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (kinds.some((k) => k !== id && same(kindLabel(k, 1), one))) return setError(`There is already a kind called ${one.trim()}.`);
    made.id = id ?? kindIdFor(one, [...kinds, ...OWN_KINDS]);
    void save(() => client.saveKind({ id: made.id!, one: one.trim(), many: plural.trim() }));
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={id ? `Rename ${kindLabel(id)}` : 'Add a kind'} width={400}>
      <form className="edit-form" onSubmit={submit}>
        <Labeled label="Name">{(x) => <Input id={x} autoFocus maxLength={60} placeholder="Board game" value={one} onChange={(e) => setOne(e.target.value)} />}</Labeled>
        <Labeled label="Several of them">{(x) => <Input id={x} maxLength={60} placeholder="Board games" value={plural} onChange={(e) => setMany(e.target.value)} />}</Labeled>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="edit-actions">
          <Button type="submit" variant="primary" disabled={busy || !one.trim() || !plural.trim()}>
            {id ? 'Save' : 'Add'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function FieldDialog({ field, kind, kinds, preds, onClose }: { field?: Predicate; kind: string; kinds: string[]; preds: Predicate[]; onClose: () => void }) {
  const client = useApi();
  const byId = new Map(preds.map((p) => [p.id, p]));
  const [label, setLabel] = useState(field ? labelOf(field.id, byId) : '');
  const [type, setType] = useState<FieldType>(field ? fieldType(field) : 'text');
  const [options, setOptions] = useState(field?.meta.options?.join('\n') ?? '');
  const [inverse, setInverse] = useState(field?.meta.inverse ?? '');
  const [currency, setCurrency] = useState('USD');
  const { card } = useSession();
  const [to, setTo] = useState(kinds.find((k) => k !== kind) ?? '*');
  const { save, busy, error, setError } = useSave(onClose);
  const list = linesOf(options);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (preds.some((p) => p.id !== field?.id && p.subject_kinds.includes(kind) && same(labelOf(p.id, byId), label))) return setError(`${titled(kindLabel(kind))} already have a field called ${label.trim()}.`);
    const next = field
      ? { ...field, meta: { ...field.meta, label: label.trim(), ...(hasOptions(type) ? { options: list } : {}), ...(type === 'link' && card?.field_formats ? { inverse: inverse.trim() || undefined } : {}) } }
      : newField({ kind, label: label.trim(), type, options: list, to, currency, inverse: inverse.trim() }, preds);
    void save(() => client.savePredicates([next]));
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={field ? labelOf(field.id, byId) : `Add a field to ${kindLabel(kind)}`} width={400}>
      <form className="edit-form" onSubmit={submit}>
        <Labeled label="Name">{(x) => <Input id={x} autoFocus maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />}</Labeled>
        {!field && <Labeled label="Holds">{(x) => <Select id={x} label="Holds" value={type} onChange={(v) => setType(v as FieldType)} options={fieldTypes(card?.field_formats)} />}</Labeled>}
        {!field && type === 'currency' && <Labeled label="Currency">{(x) => <Select id={x} label="Currency" value={currency} onChange={setCurrency} options={CURRENCIES.map((c) => ({ value: c, label: c }))} />}</Labeled>}
        {!field && type === 'link' && (
          <Labeled label="Links to">{(x) => <Select id={x} label="Links to" value={to} onChange={setTo} options={[...kinds.map((k) => ({ value: k, label: titled(kindLabel(k)) })), ANY]} />}</Labeled>
        )}
        {type === 'link' && card?.field_formats && (
          <Labeled label="Name on the other entry’s page">{(x) => <Input id={x} maxLength={60} placeholder={field ? incomingLabel(field.id, byId) : label.trim() ? `${label.trim()} by` : 'Wrote is Written by'} value={inverse} onChange={(e) => setInverse(e.target.value)} />}</Labeled>
        )}
        {hasOptions(type) && <Labeled label="Options, one on each line">{(x) => <TextArea id={x} rows={5} value={options} onChange={(e) => setOptions(e.target.value)} />}</Labeled>}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="edit-actions">
          <Button type="submit" variant="primary" disabled={busy || !label.trim() || (hasOptions(type) && !list.length)}>
            {field ? 'Save' : 'Add'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

type Asked = { what: 'kind'; id?: string } | { what: 'field'; field?: Predicate };

export function FieldSettings() {
  const client = useApi();
  const { card, refresh } = useSession();
  const { list: preds, byId } = usePredicates();
  const [params, setParams] = useSearchParams();
  const picked = params.get('kind');
  const setPicked = (kind: string) => setParams({ kind }, { replace: true });
  const [asked, setAsked] = useState<Asked | null>(null);
  const names = card?.kind_names;
  const hidden = (k: string) => !!names?.[k]?.hidden;
  const kinds = (card?.kinds ?? []).filter((k) => !OWN_KINDS.has(k)).sort((a, b) => Number(hidden(a)) - Number(hidden(b)) || kindLabel(a).localeCompare(kindLabel(b)));
  const kind = kinds.find((k) => k === picked) ?? kinds[0];
  const fields = preds
    .filter((p) => kind && !p.meta.private && p.id !== 'name' && p.id !== 'avatar' && p.subject_kinds.includes(kind))
    .sort((a, b) => Number(!!a.meta.hidden) - Number(!!b.meta.hidden) || labelOf(a.id, byId).localeCompare(labelOf(b.id, byId)));

  const change = async (what: () => Promise<unknown>) => {
    try {
      await what();
      clearCache();
      refresh();
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
    }
  };
  const nameOf = (k: string): KindName => names?.[k] ?? { one: titled(kindLabel(k, 1)), many: titled(kindLabel(k)) };
  const hideKind = (k: string) => change(() => client.saveKind({ id: k, one: nameOf(k).one, many: nameOf(k).many, hidden: !hidden(k) }));
  const hideField = (p: Predicate) => change(() => client.savePredicates([{ ...p, meta: { ...p.meta, hidden: !p.meta.hidden } }]));
  const holds = (p: Predicate) =>
    p.object_kind
      ? `Links to ${p.object_kind === '*' ? 'any entry' : kindLabel(p.object_kind)}`
      : p.meta.options
        ? `${p.cardinality === 'many' ? 'Several of ' : ''}${p.meta.options.join(', ')}`
        : `${FIELD_TYPES.find((t) => t.value === fieldType(p))!.label}${p.meta.currency ? ` in ${p.meta.currency}` : ''}`;
  const sharedWith = (p: Predicate) => p.subject_kinds.filter((k) => k !== kind && kinds.includes(k) && !hidden(k));

  return (
    <div className="settings-body wide">
      <p className="muted">Everyone who can read this graph sees these names.</p>
      <div className="vocab">
        <div className="vocab-kinds">
          <ul aria-label="Kinds">
            {kinds.map((k) => (
              <li key={k}>
                <button type="button" aria-current={k === kind || undefined} className={hidden(k) ? 'off' : undefined} onClick={() => setPicked(k)}>
                  <KindGlyph kind={k} />
                  <span>{titled(kindLabel(k))}</span>
                </button>
              </li>
            ))}
          </ul>
          {kind && (
            <div className="vocab-pick">
              <Select label="Kind" value={kind} onChange={setPicked} options={kinds.map((k) => ({ value: k, label: titled(kindLabel(k)) }))} />
            </div>
          )}
          {names && (
            <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={() => setAsked({ what: 'kind' })}>
              Add a kind
            </Button>
          )}
        </div>
        {kind && (
          <section aria-label={titled(kindLabel(kind))}>
            <div className="settings-head">
              <h2>
                {titled(kindLabel(kind))}
                {hidden(kind) && <span className="muted"> hidden</span>}
              </h2>
              {names && (
                <Menu
                  align="end"
                  trigger={<IconButton label={`${titled(kindLabel(kind))} actions`} icon={<MoreHorizontal size={16} />} tooltip={false} />}
                  items={[
                    { label: 'Rename', onSelect: () => setAsked({ what: 'kind', id: kind }) },
                    { label: hidden(kind) ? 'Show' : 'Hide', onSelect: () => void hideKind(kind) },
                  ]}
                />
              )}
            </div>
            <ul className="settings-list">
              {fields.map((p) => (
                <li key={p.id} className={p.meta.hidden ? 'off' : undefined}>
                  <span className="vocab-field">
                    <b>{labelOf(p.id, byId)}</b>
                    <span className="muted">
                      {[p.meta.hidden && 'Hidden', holds(p), sharedWith(p).length > 0 && `also on ${sharedWith(p).map((k) => kindLabel(k)).join(', ')}`].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <Menu
                    align="end"
                    trigger={<IconButton size="sm" label={`${labelOf(p.id, byId)} actions`} icon={<MoreHorizontal size={16} />} tooltip={false} />}
                    items={[
                      { label: p.meta.options ? 'Edit' : 'Rename', onSelect: () => setAsked({ what: 'field', field: p }) },
                      ...(names ? [{ label: p.meta.hidden ? 'Show' : 'Hide', onSelect: () => void hideField(p) }] : []),
                    ]}
                  />
                </li>
              ))}
            </ul>
            <Button icon={<Plus size={16} />} onClick={() => setAsked({ what: 'field' })}>
              Add a field
            </Button>
          </section>
        )}
      </div>
      {asked?.what === 'kind' && (
        <KindDialog
          id={asked.id}
          kinds={kinds}
          onClose={(made) => {
            setAsked(null);
            if (made) setPicked(made);
          }}
        />
      )}
      {asked?.what === 'field' && kind && <FieldDialog field={asked.field} kind={kind} kinds={kinds} preds={preds} onClose={() => setAsked(null)} />}
    </div>
  );
}
