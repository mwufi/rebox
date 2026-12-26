/**
 * Bringing in a spreadsheet: pick a file, say what each column is, look at what will happen, import.
 * The file is read here and sent in batches, so a long one shows real progress and can be stopped.
 */
import { ChevronDown, FileUp } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { EntityRef } from '../api';
import { displayName, kindLabel, plural } from '../lib/format';
import { usePredicates, useTitle } from '../lib/hooks';
import { useKinds } from '../lib/session';
import { Button, ButtonLink, Checkbox, EntityChip, Menu, PageHeader, Select, toast, type MenuItem } from '../ui';
import { FIRST_FIELD_TYPES, type BatchResult, type Field, type FieldType, type ImportSpec, type ImportTarget, type Pipeline, type PreviewRow } from './client';
import { batches, parseCsv } from './csv';
import { choicesFor, dateOrder, fittingKind, fittingPipeline, guessMapping, guessType, hasKey, hasName, targetKey, type Choice, type Column } from './mapping';
import { attempt, spacePath, useCrm } from './space';
import { keptPath } from './table';
import { FIELD_TYPES } from './Settings';

/** Where the rows go: a space, or the graph itself. */
export interface ImportInto {
  pipelines: Pipeline[];
  fields: Field[];
  /** The types of field that a column without one can become; none when this person may not add fields. */
  newFields: readonly FieldType[];
  /** Everyone who reads the graph will see it. */
  publishes: boolean;
  preview: (spec: ImportSpec, rows: string[][]) => Promise<{ rows: PreviewRow[] }>;
  start: (spec: ImportSpec, filename: string) => Promise<{ id: string }>;
  rows: (id: string, spec: ImportSpec, offset: number, rows: string[][], decisions: Record<string, string>) => Promise<BatchResult>;
  finish: (id: string) => Promise<unknown>;
  undo: (id: string) => Promise<{ kept: number }>;
  /** What stayed after an undo, because someone has changed it since. */
  keptText: (n: number) => string;
  /** Where to look at what came in. */
  seeAt: (kind: string, pipeline: Pipeline | null) => string;
}

interface Sheet {
  name: string;
  header: string[];
  rows: string[][];
}

type Problem = BatchResult['problems'][number];

/** Rows as numbered in the file: the header is row 1. */
const rowNumber = (index: number) => index + 2;

function readSheet(name: string, text: string): Sheet | string {
  const [header, ...rows] = parseCsv(text);
  if (!header || rows.length === 0) return 'This file has no rows under its header.';
  if (header.length === 1 && /[^\x20-\x7e\s]/.test(text.slice(0, 20)) && text.startsWith('PK')) return 'This looks like an Excel file. Save it as CSV first.';
  return { name, header: header.map((h, i) => h.trim() || `Column ${i + 1}`), rows: rows.map((r) => header.map((_, i) => r[i] ?? '')) };
}

const SEEN = 'Everyone who can read this graph will see what you import.';

function PickFile({ onSheet, children }: { onSheet: (sheet: Sheet) => void; children?: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const read = async (file: File | undefined) => {
    if (!file) return;
    const sheet = /\.(xlsx?|numbers)$/i.test(file.name) ? 'Save this file as CSV first, then choose it here.' : readSheet(file.name, await file.text());
    if (typeof sheet === 'string') setError(sheet);
    else onSheet(sheet);
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void read(e.dataTransfer.files[0]);
  };
  return (
    <div
      className="crm-drop-file"
      data-over={over || undefined}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
    >
      <FileUp size={24} aria-hidden />
      <h2>Drop a CSV file here</h2>
      <p className="muted">An export from Attio, Affinity, Airtable or any spreadsheet. The first row names the columns.</p>
      {children}
      <Button variant="primary" onClick={() => input.current?.click()}>
        Choose a file
      </Button>
      <input ref={input} type="file" accept=".csv,.tsv,.txt,text/csv" hidden aria-label="CSV file" onChange={(e) => void read(e.target.files?.[0])} />
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function TargetPicker({ column, target, choices, newFields, onChange }: { column: Column; target: ImportTarget | null; choices: Choice[]; newFields: readonly FieldType[]; onChange: (t: ImportTarget | null) => void }) {
  const type = useMemo(() => guessType(column, newFields), [column, newFields]);
  const chosen = choices.find((c) => targetKey(c.target) === targetKey(target));
  const text = target?.to === 'new_field' ? `New field: ${target.name}` : (chosen?.label ?? 'Leave out');
  const items: MenuItem[] = [
    { label: 'Leave out', checked: target === null, onSelect: () => onChange(null) },
    ...(newFields.length
      ? [{ label: `New field “${column.name}”`, hint: FIELD_TYPES.find((t) => t.value === type)!.label, checked: target?.to === 'new_field', onSelect: () => onChange({ to: 'new_field', name: column.name.slice(0, 100), type }) }]
      : []),
    ...choices.flatMap((c, i): MenuItem[] => [
      ...(c.group === choices[i - 1]?.group ? [] : [{ heading: c.group }]),
      { label: c.label, checked: c === chosen, onSelect: () => onChange(c.target) },
    ]),
  ];
  return (
    <Menu
      label={`What ${column.name} is`}
      items={items}
      trigger={
        <button type="button" className="select" data-off={target === null || undefined} aria-label={`${column.name} becomes ${text}`}>
          <span className="crm-clip">{text}</span>
          <ChevronDown size={14} aria-hidden />
        </button>
      }
    />
  );
}

/** Changes one column's target; a target only one column may have moves over. */
export function assign(mapping: readonly (ImportTarget | null)[], at: number, target: ImportTarget | null, many: boolean): (ImportTarget | null)[] {
  return mapping.map((m, i) => (i === at ? target : m && !many && targetKey(m) === targetKey(target) ? null : m));
}

interface Checked {
  rows: PreviewRow[];
}

function useImport(into: ImportInto, sheet: Sheet | null, spec: ImportSpec) {
  const [progress, setProgress] = useState<{ done: number; of: number } | null>(null);
  const stop = useRef(false);
  // Only the columns in use are sent.
  const kept = spec.mapping.flatMap((m, i) => (m ? [i] : []));
  const small: ImportSpec = { ...spec, mapping: kept.map((i) => spec.mapping[i]!) };
  const groups = useMemo(() => (sheet ? batches(sheet.rows.map((r) => kept.map((i) => r[i]!))) : []), [sheet, kept.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  async function each<T>(send: (batch: { offset: number; rows: string[][] }) => Promise<T>, from = 0): Promise<T[]> {
    const out: T[] = [];
    stop.current = false;
    const total = sheet!.rows.length;
    try {
      for (const batch of groups) {
        if (batch.offset < from) continue;
        if (stop.current) break;
        setProgress({ done: batch.offset, of: total });
        out.push(await send(batch));
      }
    } finally {
      setProgress(null);
    }
    return out;
  }
  return {
    progress,
    stop: () => (stop.current = true),
    preview: async (takenDown: boolean): Promise<Checked> => ({ rows: (await each(({ rows }) => into.preview({ ...small, options: { ...small.options, ...(takenDown && { taken_down: true }) } }, rows))).flatMap((r) => r.rows) }),
    start: () => into.start(small, sheet!.name),
    send: (id: string, offset: number, rows: string[][], decisions: Record<string, string>) => into.rows(id, small, offset, rows, decisions),
    each,
  };
}

function Progress({ value, children, onStop }: { value: { done: number; of: number }; children: ReactNode; onStop?: () => void }) {
  return (
    <div className="crm-progress">
      <p role="status">
        {children} {value.done.toLocaleString('en-US')} of {value.of.toLocaleString('en-US')} rows
      </p>
      <progress value={value.done} max={value.of} aria-label="Progress" />
      {onStop && (
        <Button size="sm" variant="ghost" onClick={onStop}>
          Stop
        </Button>
      )}
    </div>
  );
}

function Problems({ problems }: { problems: Problem[] }) {
  const [all, setAll] = useState(false);
  if (!problems.length) return null;
  const shown = all ? problems.slice(0, 1000) : problems.slice(0, 5);
  return (
    <section className="crm-section" aria-label="Cells left out">
      <h3>{plural(problems.length, 'cell')} will not fit</h3>
      <p className="muted">These cells are left out. The rest of their rows is imported.</p>
      <ul className="crm-list">
        {shown.map((p, i) => (
          <li key={i} className="crm-field-row">
            <span className="muted">Row {rowNumber(p.row)}</span>
            <span>{p.message}</span>
          </li>
        ))}
      </ul>
      {problems.length > shown.length && !all && (
        <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
          Show all
        </Button>
      )}
    </section>
  );
}

function Doubts({ rows, decisions, onDecide }: { rows: { row: number; name: string | null; others: EntityRef[]; conflict?: boolean }[]; decisions: Record<string, string>; onDecide: (d: Record<string, string>) => void }) {
  if (!rows.length) return null;
  return (
    <section className="crm-section" aria-label="Possible matches">
      <div className="crm-section-head">
        <h3>Is this the same one?</h3>
        <Button size="sm" variant="ghost" onClick={() => onDecide({ ...decisions, ...Object.fromEntries(rows.filter((r) => !r.conflict && r.others.length === 1).map((r) => [r.row, r.others[0]!.id])) })}>
          Yes to all with one match
        </Button>
      </div>
      <p className="muted">{rows.some((r) => r.conflict) ? 'Rows with conflicting identifiers stay out unless you choose an entry.' : 'These names already appear in the graph. Choose a match only if you’re sure.'}</p>
      <ul className="crm-list">
        {rows.slice(0, 200).map((r) => (
          <li key={r.row} className="crm-doubt">
            <span>
              {r.name} <span className="muted">row {rowNumber(r.row)}{r.conflict && ' · Conflicting identifiers'}</span>
            </span>
            <EntityChip entity={r.others[0]!} />
            <Select
              size="sm"
              label={`${r.name}, row ${rowNumber(r.row)}`}
              value={decisions[r.row] ?? (r.conflict ? 'skip' : 'new')}
              onChange={(v) => onDecide({ ...decisions, [r.row]: v })}
              options={[...(r.conflict ? [] : [{ value: 'new', label: 'No, add a new one' }]), ...r.others.map((o) => ({ value: o.id, label: r.others.length > 1 ? `Yes, ${displayName(o)} (${o.id.split(':').pop()})` : 'Yes, the same' })), { value: 'skip', label: 'Leave this row out' }]}
            />
          </li>
        ))}
      </ul>
      {rows.length > 200 && <p className="muted">And {(rows.length - 200).toLocaleString('en-US')} more. Unresolved conflicts will be skipped.</p>}
    </section>
  );
}

function TakenDown({ names, added, onChange }: { names: { kind: string; name: string }[]; added: boolean; onChange: (added: boolean) => void }) {
  const distinct = [...new Set(names.map((n) => n.name))];
  if (!distinct.length) return null;
  const one = distinct.length === 1;
  const add = one ? 'Add it anyway' : 'Add them anyway';
  return (
    <section className="crm-section" aria-label="Taken down before">
      <h3>{one ? `${distinct[0]} was` : `${distinct.length.toLocaleString('en-US')} names were`} taken down before</h3>
      <p className="muted">
        {!one && `${distinct.slice(0, 20).join(', ')}${distinct.length > 20 ? ` and ${(distinct.length - 20).toLocaleString('en-US')} more` : ''}. `}
        {one ? 'An entry with this name was removed for good. Leave it out unless you know this is not the same one.' : 'Entries with these names were removed for good. Leave them out unless you know these are not the same ones.'}
      </p>
      <label className="crm-check">
        <Checkbox checked={added} onChange={onChange} label={add} /> {add}
      </label>
    </section>
  );
}

const EXISTING = [
  { value: 'keep', label: 'Keep what is there' },
  { value: 'replace', label: 'Use the file' },
];
const ORDERS = [
  { value: 'mdy', label: '3/14/2026' },
  { value: 'dmy', label: '14/3/2026' },
];

export function ImportPage() {
  const { crm, space, pipelines, fields, can_manage, field_types = FIRST_FIELD_TYPES } = useCrm();
  return (
    <Import
      to={{
        pipelines,
        fields,
        newFields: can_manage ? field_types : [],
        publishes: false,
        preview: crm.previewImport,
        start: crm.startImport,
        rows: (id, _spec, offset, rows, decisions) => crm.importRows(id, offset, rows, decisions),
        finish: crm.finishImport,
        undo: crm.undoImport,
        keptText: (n) => `${plural(n, 'entry', 'entries')} someone has worked on since stayed.`,
        seeAt: (kind, pipeline) => (pipeline ? spacePath(space, `/p/${pipeline.id}`) : keptPath(space, kind)),
      }}
    />
  );
}

export function Import({ to }: { to: ImportInto }) {
  const { pipelines, fields } = to;
  const [params] = useSearchParams();
  const predicates = usePredicates();
  const named = useMemo(() => new Set(predicates.byId.get('name')?.subject_kinds ?? []), [predicates]);
  const kinds = useKinds(['company', 'person']).filter((k) => named.has(k));
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [chosen, setInto] = useState(params.get('pipeline'));
  const [plainKind, setKind] = useState(params.get('kind') ?? '');
  const [mapping, setMapping] = useState<(ImportTarget | null)[]>([]);
  const [replace, setReplace] = useState(false);
  const [byName, setByName] = useState(false);
  const [order, setOrder] = useState<'mdy' | 'dmy'>('mdy');
  const [checked, setChecked] = useState<Checked | null>(null);
  const [takenDown, setTakenDown] = useState(false);
  const [decisions, setDecisions] = useState<Record<string, string>>({});
  const [run, setRun] = useState<{ id: string; next: number; results: BatchResult[]; state: 'running' | 'failed' | 'done' | 'undone'; kept?: number } | null>(null);
  useTitle('Import');

  const columns = useMemo<Column[]>(() => (sheet ? sheet.header.map((name, i) => ({ name, cells: sheet.rows.slice(0, 500).map((r) => r[i]!.trim()).filter(Boolean) })) : []), [sheet]);
  const fitting = useMemo(() => fittingKind(columns, kinds, predicates.list), [columns, kinds.join(), predicates.list]); // eslint-disable-line react-hooks/exhaustive-deps
  const rowKind = kinds.includes(plainKind) ? plainKind : fitting;
  const into = useMemo(() => chosen ?? fittingPipeline(columns, pipelines.filter((p) => p.kind === rowKind))?.id ?? '', [chosen, columns, pipelines, rowKind]);
  const pipeline = pipelines.find((p) => p.id === into) ?? null;
  const kind = pipeline?.kind ?? rowKind;
  const choices = useMemo(() => choicesFor(kind, pipeline, fields, predicates.list, to.publishes), [kind, pipeline, fields, predicates.list, to.publishes]);
  const dates = useMemo(() => dateOrder(columns), [columns]);

  // A new file, or another kind of thing in it, needs a new guess.
  const guessFor = `${sheet?.name}|${sheet?.rows.length}|${kind}|${into}|${predicates.list.length}`;
  useEffect(() => {
    if (!sheet) return;
    const guess = guessMapping(columns, kind, choices);
    setMapping(guess);
    setByName(!hasKey(guess, predicates.byId));
    setOrder(dates === 'dmy' ? 'dmy' : 'mdy');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fields the import itself adds must not start it over
  }, [guessFor]);

  const spec: ImportSpec = { kind, pipeline_id: pipeline?.id ?? null, mapping, options: { overwrite: replace, match_names: byName, date_order: order, ...(takenDown && { taken_down: true }) } };
  const job = useImport(to, sheet, spec);
  const busy = run?.state === 'running';
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  const check = async (withTakenDown: boolean) => {
    const result = await attempt(() => job.preview(withTakenDown));
    if (!result) return;
    setTakenDown(withTakenDown);
    setChecked(result);
  };

  /** Sends batches from row `from` on; sending one twice is harmless, so a failed import goes on where it stopped. */
  const send = async (id: string, from: number, before: BatchResult[]) => {
    const results = [...before];
    let next = from;
    setRun({ id, next, results, state: 'running' });
    const ok = await attempt(async () => {
      await job.each(async ({ offset, rows }) => {
        const mine = Object.fromEntries(Object.entries(decisions).filter(([row]) => Number(row) >= offset && Number(row) < offset + rows.length));
        results.push(await job.send(id, offset, rows, mine));
        next = offset + rows.length;
      }, from);
      await to.finish(id);
      return true;
    });
    setRun({ id, next, results, state: ok ? 'done' : 'failed' });
  };
  const start = async () => {
    const made = await attempt(job.start);
    if (made) await send(made.id, 0, []);
  };
  const undo = async () => {
    const undone = await attempt(() => to.undo(run!.id));
    if (undone) {
      setRun({ ...run!, state: 'undone', kept: undone.kept });
      toast('Import undone');
    }
  };
  const again = () => {
    setSheet(null);
    setChecked(null);
    setRun(null);
  };

  if (!sheet) {
    return (
      <div className="crm-page">
        <PageHeader title="Import a CSV" />
        <PickFile onSheet={setSheet}>{to.publishes && <p className="muted">{SEEN}</p>}</PickFile>
      </div>
    );
  }

  if (run) {
    const sum = (k: 'created' | 'updated' | 'skipped') => run.results.reduce((n, r) => n + r[k], 0);
    const problems = run.results.flatMap((r) => r.problems);
    return (
      <div className="crm-page">
        <PageHeader title={sheet.name} />
        <div className="crm-page-body crm-import">
          {run.state === 'running' && (
            <Progress value={{ done: run.results.length ? (job.progress?.done ?? run.next) : 0, of: sheet.rows.length }} onStop={job.stop}>
              Importing
            </Progress>
          )}
          {run.state === 'failed' && (
            <>
              <p role="alert">The import stopped at row {rowNumber(run.next)}. Everything before it is in.</p>
              <div className="crm-row">
                <Button variant="primary" onClick={() => void send(run.id, run.next, run.results)}>
                  Go on
                </Button>
                <Button onClick={() => void undo()}>Undo what is in</Button>
              </div>
            </>
          )}
          {run.state === 'undone' && (
            <>
              <p>Everything this import added is out again.{run.kept ? ` ${to.keptText(run.kept)}` : ''}</p>
              <Button onClick={again}>Start over</Button>
            </>
          )}
          {run.state === 'done' && (
            <>
              <p className="crm-result" role="status">
                {plural(sum('created'), `new ${kindLabel(kind, 1)}`, `new ${kindLabel(kind)}`)}
                {sum('updated') > 0 && `, ${sum('updated').toLocaleString('en-US')} matched to one already here`}
                {sum('skipped') > 0 && `, ${sum('skipped').toLocaleString('en-US')} left out`}.
              </p>
              <div className="crm-row">
                <ButtonLink variant="primary" to={to.seeAt(kind, pipeline)}>
                  See them
                </ButtonLink>
                <Button onClick={() => void undo()}>Undo</Button>
              </div>
              <Problems problems={problems} />
            </>
          )}
        </div>
      </div>
    );
  }

  if (checked) {
    const decided = checked.rows.map((r, row) => {
      const pick = decisions[row];
      if (!pick) return r;
      return { ...r, action: pick === 'skip' ? 'skip' : pick === 'new' ? 'create' : 'update', key: pick === 'new' ? r.key : pick };
    });
    const kinds = (action: PreviewRow['action']) => new Set(decided.filter((r) => r.action === action).map((r) => r.key)).size;
    const skipped = decided.filter((r) => r.action === 'skip').length;
    const doubts = checked.rows.flatMap((r, row) => ((r.action === 'create' || r.conflict) && r.others.length ? [{ row, name: r.name, others: r.others, conflict: r.conflict }] : []));
    const linked = new Map<string, Set<string>>();
    for (const a of checked.rows.flatMap((r) => r.adds ?? [])) linked.set(a.kind, (linked.get(a.kind) ?? new Set()).add(a.name.toLowerCase()));
    const problems = checked.rows.flatMap((r, row) => (r.action === 'skip' ? [] : r.problems.map((message) => ({ row, message }))));
    return (
      <div className="crm-page">
        <PageHeader title={sheet.name} />
        <div className="crm-page-body crm-import">
          <dl className="crm-counts">
            <div>
              <dd>{kinds('create').toLocaleString('en-US')}</dd>
              <dt>new {kindLabel(kind, kinds('create'))}</dt>
            </div>
            <div>
              <dd>{kinds('update').toLocaleString('en-US')}</dd>
              <dt>already here</dt>
            </div>
            {[...linked].map(([k, names]) => (
              <div key={k}>
                <dd>{names.size.toLocaleString('en-US')}</dd>
                <dt>
                  new {kindLabel(k, names.size)}
                  {k === kind && ' they link to'}
                </dt>
              </div>
            ))}
            {skipped > 0 && (
              <div>
                <dd>{skipped.toLocaleString('en-US')}</dd>
                <dt>{skipped === 1 ? 'row' : 'rows'} left out</dt>
              </div>
            )}
          </dl>
          <div className="crm-row">
            <Button variant="primary" onClick={() => void start()}>
              Import {plural(sheet.rows.length - skipped, 'row')}
            </Button>
            <Button variant="ghost" onClick={() => setChecked(null)}>
              Back
            </Button>
          </div>
          {to.publishes && <p className="muted">{SEEN}</p>}
          <TakenDown names={checked.rows.flatMap((r) => r.taken_down ?? [])} added={takenDown} onChange={(on) => void check(on)} />
          <Doubts rows={doubts} decisions={decisions} onDecide={setDecisions} />
          <Problems problems={problems} />
        </div>
      </div>
    );
  }

  const left = columns.flatMap((c, i) => (!mapping[i] && c.cells.length ? [i] : []));
  const usable = hasName(mapping) || hasKey(mapping, predicates.byId);
  return (
    <div className="crm-page">
      <PageHeader title={sheet.name} count={plural(sheet.rows.length, 'row')} />
      <div className="crm-page-body crm-import">
        <div className="crm-form-row">
          <label className="labeled">
            <span>Each row is a</span>
            <Select label="Each row is a" value={kind} disabled={pipeline !== null} onChange={setKind} options={kinds.map((k) => ({ value: k, label: kindLabel(k, 1) }))} />
          </label>
          {pipelines.length > 0 && (
            <label className="labeled">
              <span>Put them on</span>
              <Select label="Put them on" value={into} onChange={setInto} options={[{ value: '', label: 'No pipeline' }, ...pipelines.map((p) => ({ value: p.id, label: p.name }))]} />
            </label>
          )}
          <label className="labeled">
            <span>Where there is a value already</span>
            <Select label="Where there is a value already" value={replace ? 'replace' : 'keep'} onChange={(v) => setReplace(v === 'replace')} options={EXISTING} />
          </label>
          {dates === 'both' && (
            <label className="labeled">
              <span>Dates look like</span>
              <Select label="Dates look like" value={order} onChange={(v) => setOrder(v as 'mdy' | 'dmy')} options={ORDERS} />
            </label>
          )}
        </div>
        <table className="crm-columns">
          <thead>
            <tr>
              <th>In the file</th>
              <th>Becomes</th>
            </tr>
          </thead>
          <tbody>
            {columns.map((c, i) => (
              <tr key={i}>
                <td>
                  <strong>{c.name}</strong>
                  <span className="crm-clip muted">{[...new Set(c.cells)].slice(0, 3).join(', ') || 'Empty'}</span>
                </td>
                <td>
                  <TargetPicker
                    column={c}
                    target={mapping[i] ?? null}
                    choices={choices}
                    newFields={to.newFields}
                    onChange={(t) => setMapping((m) => assign(m, i, t, choices.find((x) => targetKey(x.target) === targetKey(t))?.many ?? false))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {to.newFields.length > 0 && left.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setMapping((m) => m.map((t, i) => (left.includes(i) ? { to: 'new_field', name: columns[i]!.name.slice(0, 100), type: guessType(columns[i]!, to.newFields) } : t)))}>
            Keep the other {plural(left.length, 'column')} as new fields
          </Button>
        )}
        {hasName(mapping) && (
          <label className="crm-check">
            <Checkbox checked={byName} onChange={setByName} label="Match by name" />
            Match rows that have only a name, when exactly one {kindLabel(kind, 1)} here has that name
          </label>
        )}
        {job.progress ? (
          <Progress value={job.progress} onStop={undefined}>
            Checking
          </Progress>
        ) : (
          <div className="crm-row">
            <Button variant="primary" disabled={!usable} onClick={() => (setDecisions({}), void check(false))}>
              Check it
            </Button>
            <Button variant="ghost" onClick={again}>
              Another file
            </Button>
            {!usable && <span className="muted">One column has to be the name, or something like a web address.</span>}
          </div>
        )}
      </div>
    </div>
  );
}
