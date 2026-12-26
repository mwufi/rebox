/**
 * Forms that change a graph: one fact, or a new entry. The person chooses who can see what they add:
 * everyone, where what they may do decides whether it is published or goes to a steward, their team, or
 * only they. The button says which. They render nothing for someone who may add for nobody.
 */
import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, type EditBody, type EntityRef, type Fact, type Format, type Predicate, type ServerCard } from '../api';
import { spaceKeeping, spaceOfId, type AddTo } from '../lib/audience';
import { labelOf } from '../lib/facts';
import { KINDS, POINT_IN_TIME, isUrlLike, kindLabel, oneKind, titled } from '../lib/format';
import { clearCache, useApi, usePredicates } from '../lib/hooks';
import { useKinds, useSession } from '../lib/session';
import { sentence } from '../lib/signin';
import { Button, Dialog, Input, Labeled, Rating, Select, TextArea, toast } from '../ui';
import { AudiencePicker } from './Audience';
import { EntityPicker } from './EntityPicker';

/** 'publish', 'suggest', or null when this person may not change the public graph. */
export function useMayEdit(): 'publish' | 'suggest' | null {
  const you = useSession().card?.you;
  if (you?.role !== 'user') return null;
  return you.can?.publish ? 'publish' : you.can?.suggest ? 'suggest' : null;
}

/** Who this person may add things for; to an entry that is private itself, only those who can see it. */
export function useAddTo(entry?: string): AddTo[] {
  const spaces = useSession().card?.you.spaces;
  const may = useMayEdit();
  const own = entry ? spaceOfId(entry) : null;
  return useMemo(() => [...(may && !own ? (['everyone'] as const) : []), ...(spaces ?? []).filter((s) => own !== 'me' || s === 'me')], [spaces, may, own]);
}

/** The last choice in this tab, so that adding ten things for the team takes one. */
let lastFor: AddTo | null = null;
function useChoice(options: AddTo[]): [AddTo, (to: AddTo) => void] {
  const [picked, setPicked] = useState(lastFor);
  return [
    picked && options.includes(picked) ? picked : (options[0] ?? 'everyone'),
    (to) => {
      lastFor = to;
      setPicked(to);
    },
  ];
}

const YES_NO = [
  { value: 'true', label: 'Yes' },
  { value: 'false', label: 'No' },
];
const INPUT_MODES: Partial<Record<Format, 'decimal' | 'email' | 'tel'>> = { percent: 'decimal', email: 'email', phone: 'tel' };
const LONG = new Set(['description']);
/** Only a bot has these. */
export const MACHINE_MADE = new Set(['x_id', 'x_followers', 'points', 'hn_story']);
/** Changed from elsewhere. */
const NOT_OFFERED = new Set([...MACHINE_MADE, 'name', 'avatar']);

/** What can be said about an entry of this kind on the public graph. */
export const editable = (list: readonly Predicate[], kind: string) =>
  list.filter((p) => !p.meta.private && !p.meta.hidden && !NOT_OFFERED.has(p.id) && (p.subject_kinds.includes(kind) || p.subject_kinds.includes('*')) && kind !== 'list');

/** "2023", "2023-05" or "2023-05-01" as a date; null when it is none of them. */
export function readDate(text: string): string | null {
  const m = /^(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?$/.exec(text.trim());
  return m ? `${m[1]}-${(m[2] ?? '1').padStart(2, '0')}-${(m[3] ?? '1').padStart(2, '0')}` : null;
}
const showDate = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).replace(/-01-01$/, '') : '');

function useSend(to: AddTo, onDone?: () => void) {
  const client = useApi();
  const mayPublic = useMayEdit();
  const may = to === 'everyone' ? mayPublic : 'publish';
  const { refresh } = useSession();
  const [error, setError] = useState<ReactNode>(null);
  const [busy, setBusy] = useState(false);
  /** What the person was warned about: sending the same once more means yes. */
  const warned = useRef('');
  const send = async (body: EditBody, from: string) => {
    const source = from.trim();
    if (may === 'suggest' && !source) {
      setError('Say where this comes from, so a steward can check it.');
      return null;
    }
    setBusy(true);
    setError(null);
    const asked = JSON.stringify(body);
    try {
      const done = await client.edit({ ...body, ...(warned.current === asked && { taken_down: true }), ...(source ? (/^https?:\/\/\S+$/.test(source) ? { source } : { note: source }) : {}) }, to === 'everyone' ? undefined : to);
      clearCache();
      refresh();
      toast(!done.published ? 'Sent to the stewards' : body.changes.every((c) => c.op === 'remove') ? 'Removed' : to === 'team' ? 'Only your team can see it' : to === 'me' ? 'Only you can see it' : 'Published');
      onDone?.();
      return done;
    } catch (err) {
      if (err instanceof ApiError && err.body?.error === 'taken_down') {
        warned.current = asked;
        setError(`${sentence(err).replace(/\.?$/, '.')} To add it anyway, press the button again.`);
        return null;
      }
      const there = err instanceof ApiError && err.body?.error === 'exists' ? Object.values(err.body.entities ?? {})[0] : undefined;
      setError(there ? <>That is already here: <Link to={`/e/${encodeURIComponent(there.id)}`}>{there.name ?? there.id}</Link></> : sentence(err));
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { may, send, busy, error, setError };
}

function Source({ value, onChange, needed }: { value: string; onChange: (v: string) => void; needed: boolean }) {
  return (
    <Labeled label={needed ? 'Where this comes from' : 'Where this comes from (optional)'}>
      {(id) => <Input id={id} maxLength={1000} placeholder="A link, or how you know" value={value} onChange={(e) => onChange(e.target.value)} />}
    </Labeled>
  );
}

/** What the button does, in full: nobody should have to look elsewhere to know who will see it. */
const addFor = (to: AddTo, card: ServerCard | undefined) => (to === 'team' ? 'Add for the team' : to === 'me' ? 'Add for only me' : card?.access === 'private' ? 'Add for all members' : 'Publish to everyone');

const problem = (error: ReactNode) =>
  error && (
    <p className="field-error" role="alert">
      {error}
    </p>
  );

export interface EditFactProps {
  entity: Pick<EntityRef, 'id' | 'kind' | 'name'>;
  /** Left out, the person first picks what to add. */
  predicate?: string;
  /** The fact to change; left out, a new one is added. */
  fact?: Fact;
  onDone?: () => void;
}

export function EditFact({ entity, predicate: given, fact, onDone }: EditFactProps) {
  const all = useAddTo(entity.id);
  const kept = fact && spaceKeeping(fact.layer);
  const options = fact ? all.filter((to) => to === (kept ?? 'everyone')) : all;
  const { list, byId } = usePredicates();
  const [picked, setPicked] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  if (!options.length) return null;
  const id = given ?? fact?.predicate ?? picked;
  const predicate = id ? byId.get(id) : undefined;
  const fields = editable(list, entity.kind).map((p) => ({ value: p.id, label: p.object_kind || p.id !== 'founded_year' ? labelOf(p.id, byId) : 'Year founded' }));
  return (
    <div className="edit-fact" ref={box}>
      {!given && !fact && (
        <Labeled label="Add">{(fieldId) => <Select id={fieldId} label="What to add" placeholder="Choose what to add" value={picked} onChange={setPicked} options={fields} next={() => box.current?.querySelector<HTMLElement>('form :is(input, textarea, .select)')} />}</Labeled>
      )}
      {predicate && <FactForm key={predicate.id} entity={entity} predicate={predicate} fact={fact} options={options} onDone={onDone} />}
    </div>
  );
}

function FactForm({ entity, predicate, fact, options, onDone }: { entity: EditFactProps['entity']; predicate: Predicate; fact?: Fact; options: AddTo[]; onDone?: () => void }) {
  const [to, setTo] = useChoice(options);
  const { may, send, busy, error, setError } = useSend(to, onDone);
  const { byId } = usePredicates();
  const { card } = useSession();
  const label = labelOf(predicate.id, byId);
  const edge = predicate.object_kind !== null;
  const details = Object.entries(predicate.meta.props ?? {}).filter(([, type]) => type === 'text' || type === 'url');
  const record = typeof fact?.value === 'object' && fact.value !== null && !Array.isArray(fact.value) ? (fact.value as Record<string, unknown>) : null;
  const [value, setValue] = useState(fact && !record && fact.value !== null ? String(fact.value) : '');
  const [props, setProps] = useState<Record<string, string>>(() => Object.fromEntries(details.map(([k]) => [k, typeof record?.[k] === 'string' ? (record[k] as string) : ''])));
  const [object, setObject] = useState(fact?.object?.id ?? '');
  const [typed, setTyped] = useState('');
  const [fresh, setFresh] = useState<string | null>(null);
  const [from, setFrom] = useState(showDate(fact?.valid_from));
  const [until, setUntil] = useState(showDate(fact?.valid_to));
  const [source, setSource] = useState('');
  const [removing, setRemoving] = useState(false);
  const [period, setPeriod] = useState('');
  const [former, setFormer] = useState(record?.status === 'past');
  const number = predicate.meta.value_type === 'int' || predicate.meta.value_type === 'number';
  const bool = predicate.meta.value_type === 'bool';
  const { format, currency } = predicate.meta;
  const choices = bool ? YES_NO : predicate.meta.options?.map((o) => ({ value: o, label: o }));
  const structured = !edge && details.length > 0;
  const dated = edge || structured;
  const once = POINT_IN_TIME.has(predicate.id);
  const [showDates, setShowDates] = useState(once || !!fact?.valid_from || !!fact?.valid_to);
  const subject = { id: entity.id };
  const old = fact && !period && { op: 'remove' as const, subject, predicate: predicate.id,
    ...(fact.object ? { object: { id: fact.object.id }, ...(record?.episode ? { value: { episode: record.episode } } : {}) } : { value: fact.value }) };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (removing && old) return void (await send({ changes: [old] }, source));
    const [start, end] = [readDate(from), readDate(until)];
    const written = predicate.meta.value_type !== 'date' || !!readDate(value);
    if (!written || (from.trim() && !start) || (until.trim() && !end)) return setError('Write a date as 2023, 2023-05 or 2023-05-01.');
    if (start && end && start > end) return setError('The end needs to be on or after the start.');
    if (period && !start && !end) return setError('Give this period a start or end date.');
    const filled = Object.fromEntries(Object.entries(props).flatMap(([k, v]) => (v.trim() ? [[k, v.trim()]] : [])));
    const extra: Record<string, unknown> = { ...(period ? { episode: period } : record ?? {}), ...Object.fromEntries(details.map(([k]) => [k, filled[k]])) };
    if (edge && !once && (former || record?.status === 'past')) {
      if (!end && former) extra.status = 'past';
      else delete extra.status;
    }
    const kept = Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== undefined));
    const said = structured || edge ? (Object.keys(kept).length ? kept : null) : number && !format ? Number(value) : bool ? value === 'true' : value.trim();
    const target = fresh !== null ? { new: 'it' } : { id: object };
    const same = JSON.stringify(said) === JSON.stringify(fact?.value ?? null);
    await send(
      {
        ...(fresh !== null ? { new: { it: { kind: predicate.object_kind! } } } : {}),
        changes: [
          ...(old && (edge ? fact.object!.id !== object || fresh !== null : predicate.cardinality === 'many' && !same) ? [old] : []),
          ...(fresh !== null ? [{ op: 'set' as const, subject: { new: 'it' }, predicate: 'name', value: fresh.trim() }] : []),
          { op: 'set', subject, predicate: predicate.id, ...(edge ? { object: target } : {}), ...(said === null ? {} : { value: said }), ...(dated ? { valid_from: start, valid_to: once ? null : end } : {}) },
        ],
      },
      source,
    );
  };
  const ready = removing || (edge ? !!object || !!fresh?.trim() : structured ? Object.values(props).some((v) => v.trim()) : value.trim() !== '' && (!number || !!format || Number.isFinite(Number(value))));
  const kind = predicate.object_kind === '*' ? undefined : (predicate.object_kind ?? undefined);

  return (
    <form className="edit-form" onSubmit={submit}>
      {removing ? (
        <p>
          Remove <b>{fact!.object ? (fact!.object.name ?? fact!.object.id) : value || label}</b> from {label.toLowerCase()}?
        </p>
      ) : (
        <>
          {edge && fresh === null && (
            <div className="labeled">
              <span className="labeled-name">{label}</span>
              <EntityPicker label={label} kind={kind} value={object} onChange={setObject} onType={setTyped} placeholder={kind ? `Find ${oneKind(kind)}` : 'Find an entry'} />
              {!object && kind && (
                <button type="button" className="link-btn" onClick={() => setFresh(typed.trim())}>
                  Not here yet? Add it
                </button>
              )}
            </div>
          )}
          {fresh !== null && (
            <Labeled label={`Name of the new ${kindLabel(kind!, 1)}`}>{(id) => <Input id={id} autoFocus maxLength={200} value={fresh} onChange={(e) => setFresh(e.target.value)} />}</Labeled>
          )}
          {!edge && !structured && (
            <Labeled label={label}>
              {(id) =>
                choices ? (
                  <Select id={id} label={label} placeholder="Choose one" value={value || null} onChange={setValue} options={choices} />
                ) : format === 'rating' ? (
                  <Rating value={Number(value) || null} label={label} onChange={(n) => setValue(n ? String(n) : '')} />
                ) : LONG.has(predicate.id) ? (
                  <TextArea id={id} autoFocus rows={4} maxLength={2000} value={value} onChange={(e) => setValue(e.target.value)} />
                ) : (
                  <Input id={id} autoFocus inputMode={INPUT_MODES[format!] ?? (number ? 'numeric' : undefined)} placeholder={predicate.meta.value_type === 'date' ? '2023-05-01' : format === 'percent' ? '12.5%' : currency} maxLength={1000} value={value} onChange={(e) => setValue(e.target.value)} />
                )
              }
            </Labeled>
          )}
          {details.map(([k]) => (
            <Labeled key={k} label={k.charAt(0).toUpperCase() + k.slice(1)}>
              {(id) => <Input id={id} maxLength={500} value={props[k]} onChange={(e) => setProps({ ...props, [k]: e.target.value })} />}
            </Labeled>
          ))}
          {edge && !once && fact && !period && (
            <button type="button" className="link-btn" onClick={() => {
              setPeriod(crypto.randomUUID());
              setFrom(''); setUntil(''); setProps(Object.fromEntries(details.map(([k]) => [k, ''])));
              setFormer(false); setShowDates(true); setError(null);
            }}>Add another period</button>
          )}
          {period && <p className="muted">This adds a separate period and keeps the earlier dates.</p>}
          {dated && !showDates && (
            <button type="button" className="link-btn" onClick={() => setShowDates(true)}>
              Add dates
            </button>
          )}
          {dated && showDates && (
            <div className="edit-dates">
              <Labeled label={once ? 'When' : 'From'}>{(id) => <Input id={id} placeholder="2023" value={from} onChange={(e) => setFrom(e.target.value)} />}</Labeled>
              {!once && <Labeled label="Until">{(id) => <Input id={id} placeholder="now" value={until} onChange={(e) => setUntil(e.target.value)} />}</Labeled>}
            </div>
          )}
          {edge && !once && !until && (showDates || former) && (
            <label className="edit-former">
              <input type="checkbox" checked={former} onChange={(e) => setFormer(e.target.checked)} />
              Ended, date unknown
            </label>
          )}
        </>
      )}
      {!fact && <AudiencePicker value={to} options={options} onChange={setTo} />}
      <Source value={source} onChange={setSource} needed={may === 'suggest'} />
      {problem(error)}
      <div className="edit-actions">
        {fact && !period && !removing && predicate.id !== 'name' && (
          <Button variant="ghost" onClick={() => setRemoving(true)}>
            Remove
          </Button>
        )}
        {removing && (
          <Button variant="ghost" onClick={() => setRemoving(false)}>
            Back
          </Button>
        )}
        <Button type="submit" variant={removing ? 'danger' : 'primary'} disabled={busy || !ready}>
          {removing ? (may === 'publish' ? 'Remove' : 'Suggest removing') : may !== 'publish' ? 'Suggest' : period ? 'Add period' : fact || options.length < 2 ? 'Save' : addFor(to, card)}
        </Button>
      </div>
    </form>
  );
}

const firstIdentity = (kind: string, byId: ReadonlyMap<string, Predicate>) =>
  (kind === 'person' ? ['x_handle', 'website', 'url'] : ['domain', 'website', 'url', 'x_handle'])
    .map((p) => byId.get(p))
    .find((p) => p && (p.subject_kinds.includes(kind) || p.subject_kinds.includes('*')));

/** Kinds that can be told apart by name, which is what a person adding one types. */
export function useNamedKinds(): string[] {
  const kinds = useKinds(KINDS);
  const { byId } = usePredicates();
  return useMemo(() => {
    const named = byId.get('name')?.subject_kinds ?? [];
    return kinds.filter((k) => named.includes(k) || named.includes('*'));
  }, [kinds, byId]);
}

export interface Asked {
  /** Left out, the person picks. */
  kind?: string;
  name?: string;
}

/** A dialog that adds an entry and opens it. Without a kind, the person picks one. */
export function NewEntry({ kind, name, open, onClose }: Asked & { open: boolean; onClose: () => void }) {
  if (!useAddTo().length) return null;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title={kind ? `Add ${oneKind(kind)}` : 'Add an entry'} width={400}>
      <NewEntryForm kind={kind} name={name} onDone={onClose} />
    </Dialog>
  );
}

function NewEntryForm({ kind: given, name: called = '', onDone }: Asked & { onDone: () => void }) {
  const options = useAddTo();
  const [to, setTo] = useChoice(options);
  const { may, send, busy, error } = useSend(to);
  const { card } = useSession();
  const { byId } = usePredicates();
  const navigate = useNavigate();
  const kinds = useNamedKinds();
  const [picked, setPicked] = useState<string | null>(null);
  const [name, setName] = useState(called);
  const [key, setKey] = useState('');
  const [source, setSource] = useState('');
  const kind = given ?? picked;
  const nameField = useRef<HTMLInputElement>(null);
  const identity = kind ? firstIdentity(kind, byId) : undefined;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!kind) return;
    const it = { new: 'it' };
    const done = await send(
      {
        new: { it: { kind } },
        changes: [
          { op: 'set', subject: it, predicate: 'name', value: name.trim() },
          ...(identity && key.trim() ? [{ op: 'set' as const, subject: it, predicate: identity.id, value: key.trim() }] : []),
        ],
      },
      source || (key.trim() && isUrlLike(key.trim()) ? key.trim() : ''),
    );
    if (!done) return;
    onDone();
    if (done.published) navigate(`/e/${encodeURIComponent(done.entities.it!)}`);
  };
  return (
    <form className="edit-form" onSubmit={submit}>
      {!given && (
        <Labeled label="Kind">{(id) => <Select id={id} label="Kind" placeholder="Choose a kind" value={kind} onChange={setPicked} options={kinds.map((k) => ({ value: k, label: titled(kindLabel(k, 1)) }))} next={() => nameField.current} />}</Labeled>
      )}
      <Labeled label="Name">{(id) => <Input ref={nameField} id={id} required autoFocus={!!given} maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />}</Labeled>
      {identity && <Labeled label={identity.id === 'x_handle' ? 'X handle' : labelOf(identity.id, byId)}>{(id) => <Input id={id} maxLength={500} value={key} onChange={(e) => setKey(e.target.value)} />}</Labeled>}
      <AudiencePicker value={to} options={options} onChange={setTo} />
      <Source value={source} onChange={setSource} needed={may === 'suggest'} />
      {problem(error)}
      <div className="edit-actions">
        <Button type="submit" variant="primary" disabled={busy || !kind || !name.trim()}>
          {may !== 'publish' ? 'Suggest' : options.length < 2 ? 'Add' : addFor(to, card)}
        </Button>
      </div>
    </form>
  );
}
