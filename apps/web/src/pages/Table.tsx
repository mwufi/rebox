/** Every entry of one kind, as a table or a gallery. All of its state is in the address, so a link reopens it. */
import { Columns3, Download, Ellipsis, LayoutGrid, Link2, Pencil, Plus, Rows3, Save, Trash2, Upload, User, Users } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Filters, canFilter } from '../components/Filters';
import { Gallery } from '../components/Gallery';
import { KindGlyph } from '../components/bits';
import { useAddEntry } from '../components/AddEntry';
import { CopyMany } from '../components/CopyTo';
import { SaveMany } from '../components/SaveToList';
import { AddManyTo, useSpaceTable } from '../crm/table';
import { downloadCsv, toCsv } from '../lib/csv';
import { kindLabel, oneKind, titled } from '../lib/format';
import { useApi, usePredicates, useTitle } from '../lib/hooks';
import { MAX_FIELDS, defaultKeys, defaultSort, fieldsFor, tableQuery, toColumn, toRow, useRows, type Field } from '../lib/kindTable';
import { OWN_KINDS } from '../lib/kinds';
import { decodeRow, encodeRow, type Row } from '../lib/queryState';
import { useSession } from '../lib/session';
import { sentence } from '../lib/signin';
import { usePhone } from '../lib/useMedia';
import { findView, useViews, viewHref } from '../lib/views';
import { Button, ButtonLink, DataTable, Dialog, EmptyState, IconButton, Input, Menu, PageHeader, Popover, cellPhrase, cellText, toast, type DataRow, type MenuItem, type TableSort } from '../ui';

const COUNT_CAP = 10_000;
const EXPORT_CAP = 5_000;
const hrefOf = (row: DataRow) => `/e/${encodeURIComponent(row.id)}`;

/** Fields picked for a kind from its first page, so a second visit asks only for those. */
const picked = new Map<string, string[]>();
/** Kinds whose size field turned out empty, so they open by name. */
const sizeless = new Set<string>();
export const forgetPicked = () => {
  picked.clear();
  sizeless.clear();
};

const readWidths = (id: string): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(`rebox.widths:${id}`) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
};

/** The old query page's address, which older links still use. */
export function QueryRedirect() {
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  next.delete('find');
  const q = next.toString();
  return <Navigate to={`/t/${encodeURIComponent(params.get('find') ?? 'person')}${q ? `?${q}` : ''}`} replace />;
}

export function TablePage() {
  const { kind = '' } = useParams();
  return <KindTable key={kind} kind={kind} />;
}

function KindTable({ kind }: { kind: string }) {
  const client = useApi();
  const navigate = useNavigate();
  const { server, card, lens } = useSession();
  const { list: preds, byId, loading: predsLoading } = usePredicates();
  const [params, setParams] = useSearchParams();
  const place = `${server.key}/${kind}`;
  const [widths, setWidths] = useState(() => readWidths(place));
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [starting, setStarting] = useState<string | null>(null);
  const [naming, setNaming] = useState<'new' | 'rename' | null>(null);

  const adding = useAddEntry();
  const mayImport = card?.you?.can?.team && !OWN_KINDS.has(kind);
  const phone = usePhone();

  const team = useSpaceTable(kind);
  const fields = useMemo(() => [...team.fields, ...fieldsFor(preds, kind)], [team.fields, preds, kind]);
  const filters = useMemo(() => params.getAll('w').flatMap((w) => decodeRow(w) ?? []), [params]);
  const [byName, setByName] = useState(() => sizeless.has(place));
  const fallback = useMemo<TableSort>(() => (byName ? { id: 'name', order: 'asc' } : defaultSort(fields)), [fields, byName]);
  const sort = useMemo<TableSort>(() => {
    const [id = '', order] = (params.get('s') ?? '').split('~');
    return id === 'name' || fields.some((f) => f.key === id) ? { id, order: order === 'desc' ? 'desc' : 'asc' } : fallback;
  }, [params, fields, fallback]);
  const cols = params.get('cols');
  const asked = useMemo<Field[]>(() => {
    const keys = cols !== null ? cols.split(',') : picked.get(place);
    return keys ? fields.filter((f) => keys.includes(f.key) || f.key === sort.id) : fields;
    // The next filter or order asks only for the fields picked meanwhile.
  }, [cols, fields, place, filters, sort]);

  const query = useMemo(() => (predsLoading || team.loading ? null : tableQuery(kind, filters, asked, sort, byId)), [predsLoading, team.loading, kind, filters, asked, sort, byId]);
  const { rows: results, count, loading, error, hasMore, loadMore } = useRows(query);

  const unsized = !loading && !byName && sort === fallback && sort.id !== 'name' && results.length > 0 && filters.length === 0 && asked.slice(0, MAX_FIELDS).some((f) => f.key === sort.id) && !results.some((r) => r.cells?.[sort.id]);
  useEffect(() => {
    if (!unsized) return;
    sizeless.add(place);
    setByName(true);
  }, [unsized, place]);

  if (cols === null && !unsized && !picked.has(place) && !loading && results.length >= 10 && filters.length === 0) picked.set(place, defaultKeys(fields, results, fallback));
  const keys = cols !== null ? cols.split(',').filter(Boolean) : (picked.get(place) ?? defaultKeys(fields, results, fallback));
  const shown = keys.flatMap((k) => fields.find((f) => f.key === k) ?? []);
  const shownKeys = keys.join();
  const rows = useMemo(() => results.map((r) => toRow(fields, r)), [results, fields]);
  const columns = useMemo(() => shown.map((f) => toColumn(f, widths[f.key])), [shownKeys, fields, widths]);

  const set = (change: Record<string, string | string[] | null>) =>
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        for (const [k, v] of Object.entries(change)) {
          next.delete(k);
          for (const x of Array.isArray(v) ? v : v === null ? [] : [v]) next.append(k, x);
        }
        return next;
      },
      { replace: true },
    );
  const setFilters = (next: Row[]) => {
    setSelected(new Set());
    set({ w: next.map(encodeRow) });
  };
  const setKeys = (next: string[]) => set({ cols: next.join(',') });
  const gallery = params.get('as') === 'gallery';

  // ── Views ──
  const { views, loading: viewsLoading, save, remove, share } = useViews();
  const viewId = params.get('view');
  const found = findView(views, viewId);
  const view = found?.kind === kind ? found : undefined;
  const current = useMemo(() => {
    const p = new URLSearchParams(params);
    p.delete('view');
    return p.toString();
  }, [params]);
  const changed = view ? view.params !== current : current !== '' && !(viewId && viewsLoading);
  const attempt = async (what: () => Promise<void>) => {
    try {
      await what();
    } catch (err) {
      toast(`That did not save. ${(err as Error).message}`, { tone: 'error' });
    }
  };
  const keep = (name: string) =>
    attempt(async () => {
      const next = await save(naming === 'new' || !view ? { kind, name, params: current } : { ...view, name, params: naming === 'rename' ? view.params : current });
      setNaming(null);
      if (next.id !== viewId) navigate(viewHref(next), { replace: true });
    });

  const title = view?.name ?? titled(kindLabel(kind));
  useTitle(title);

  const exportRows = async (only?: ReadonlySet<string>) => {
    let all = rows;
    try {
      if (!only && query) {
        const everything = [];
        let cursor: string | null = null;
        do {
          const page = await client.query({ ...query, limit: 200, cursor });
          everything.push(...page.results);
          cursor = page.next;
        } while (cursor && everything.length < EXPORT_CAP);
        all = everything.map((r) => toRow(fields, r));
        if (cursor) toast(`Exported the first ${EXPORT_CAP.toLocaleString('en-US')} rows`);
      }
    } catch (err) {
      return toast(`Could not export. ${(err as Error).message}`, { tone: 'error' });
    }
    const chosen = only ? all.filter((r) => only.has(r.id)) : all;
    downloadCsv(`${title}.csv`, toCsv([['Name', ...columns.map((c) => c.label), 'Id'], ...chosen.map((r) => [r.entity.name ?? '', ...columns.map((c) => cellText(c, r.values[c.id])), r.id])]));
  };

  const copyLink = async () => {
    await navigator.clipboard.writeText(window.location.href).catch(() => {});
    toast('Link copied');
  };

  const more: MenuItem[] = [
    ...(phone ? [{ label: 'Copy link', icon: <Link2 size={15} />, onSelect: () => void copyLink() }] : []),
    ...(mayImport ? [{ label: 'Import CSV', icon: <Upload size={15} />, onSelect: () => navigate(`/import?kind=${kind}`) }] : []),
    { label: 'Export CSV', icon: <Download size={15} />, onSelect: () => void exportRows() },
    ...(view
      ? ([
          'separator',
          ...(share
            ? [
                {
                  label: view.shared ? 'Keep to myself' : 'Share with the team',
                  icon: view.shared ? <User size={15} /> : <Users size={15} />,
                  onSelect: () =>
                    void attempt(async () => {
                      const next = await share(view, !view.shared);
                      navigate(viewHref(next), { replace: true });
                      toast(next.shared ? `The team has ${view.name}` : `Only you have ${view.name}`);
                    }),
                },
              ]
            : []),
          { label: 'Rename view', icon: <Pencil size={15} />, onSelect: () => setNaming('rename') },
          {
            label: 'Delete view',
            icon: <Trash2 size={15} />,
            danger: true,
            onSelect: () =>
              void attempt(async () => {
                await remove(view);
                navigate(`/t/${kind}`, { replace: true });
                toast(`Deleted ${view.name}`, { action: { label: 'Undo', onClick: () => void attempt(async () => void (await save(view))) } });
              }),
          },
        ] satisfies MenuItem[])
      : []),
  ];

  const valuesOf = (predicate: string) => [...new Set(results.flatMap((r) => r.cells?.[predicate]?.items.map((i) => String(i.value ?? '')) ?? []))].filter((v) => v && v.length < 60).sort();
  const known = !predsLoading && (fields.length > 0 || preds.some((p) => p.subject_kinds.includes(kind)));

  if (!predsLoading && !known) return <EmptyState title={`No ${kindLabel(kind)} in this graph`} />;

  return (
    <div className="table-page">
      <PageHeader
        title={title}
        icon={<KindGlyph kind={kind} />}
        count={count === undefined ? undefined : `${count.toLocaleString('en-US')}${count >= COUNT_CAP ? '+' : ''}`}
        actions={
          <>
            {changed && lens === 'me' && (
              <Button variant={view ? 'default' : 'ghost'} size="sm" icon={<Save size={15} />} onClick={() => (view ? void keep(view.name) : setNaming('new'))}>
                {phone ? 'Save' : view ? 'Save changes' : 'Save view'}
              </Button>
            )}
            {!phone && <IconButton label="Copy link" icon={<Link2 size={16} />} onClick={() => void copyLink()} />}
            <Menu label="More" align="end" items={more} trigger={<IconButton label="More" icon={<Ellipsis size={16} />} tooltip={false} />} />
            {adding && (
              <Button variant="primary" size="sm" icon={<Plus size={15} />} onClick={() => adding.add({ kind })}>
                Add
              </Button>
            )}
          </>
        }
      />
      <div className="table-bar">
        <Filters kind={kind} rows={filters} preds={preds} byId={byId} space={team.space} onChange={setFilters} valuesOf={valuesOf} starting={starting} onStart={setStarting} />
        <span className="spacer" />
        <Popover
          label="Fields"
          align="end"
          width={260}
          className="fields-pop"
          trigger={
            <Button variant="ghost" size="sm" icon={<Columns3 size={15} />}>
              Fields
            </Button>
          }
        >
          <FieldList fields={fields} keys={keys} onChange={setKeys} />
          {card?.you.can?.vocabulary && (
            <ButtonLink variant="ghost" size="sm" icon={<Plus size={14} />} className="fields-add" to={`/settings/fields?kind=${kind}`}>
              Add a field
            </ButtonLink>
          )}
        </Popover>
        <div className="toggle" role="group" aria-label="Show as">
          <button type="button" aria-pressed={!gallery} aria-label="Table" onClick={() => set({ as: null })}>
            <Rows3 size={15} />
          </button>
          <button type="button" aria-pressed={gallery} aria-label="Gallery" onClick={() => set({ as: 'gallery' })}>
            <LayoutGrid size={15} />
          </button>
        </div>
      </div>
      {error ? (
        <EmptyState title="This table did not load" action={sort.id !== 'name' && <Button onClick={() => set({ s: 'name~asc' })}>Sort by name</Button>}>
          {sentence(error)}
        </EmptyState>
      ) : gallery && rows.length > 0 ? (
        <Gallery
          label={title}
          rows={rows}
          loading={loading}
          hasMore={hasMore}
          onLoadMore={loadMore}
          hrefOf={hrefOf}
          subtitle={(row) => {
            const has = (x: (typeof columns)[number]) => cellText(x, row.values[x.id]) !== '';
            const c = columns.find((x) => x.id.startsWith('in:') && has(x)) ?? columns.find((x) => x.type === 'record' && has(x)) ?? columns.find(has);
            return c ? cellPhrase(c, row.values[c.id]) : '';
          }}
        />
      ) : (
        <DataTable
          label={title}
          rows={rows}
          columns={columns}
          nameWidth={widths.name}
          total={count}
          loading={loading}
          hasMore={hasMore}
          onLoadMore={loadMore}
          sort={sort}
          onSortChange={(s) => set({ s: s ? `${s.id}~${s.order}` : null })}
          onFilter={(key) => (canFilter(key, byId) ? setStarting(key) : toast('This field cannot be filtered'))}
          onHide={(key) => setKeys(keys.filter((k) => k !== key))}
          onReorder={setKeys}
          onResize={(id, width) =>
            setWidths((w) => {
              const next = { ...w, [id]: width };
              try {
                localStorage.setItem(`rebox.widths:${place}`, JSON.stringify(next));
              } catch {
                // storage unavailable: the width lasts for this page view
              }
              return next;
            })
          }
          hrefOf={hrefOf}
          selected={selected}
          onSelectedChange={setSelected}
          onEdit={team.space ? team.save : undefined}
          selectionActions={(ids, clear) => (
            <>
              {team.space && <AddManyTo space={team.space} kind={kind} ids={ids} onDone={clear} />}
              <SaveMany ids={ids} onDone={clear} />
              <CopyMany ids={ids} />
              <Button variant="frame" size="sm" icon={<Download size={15} />} onClick={() => void exportRows(ids)}>
                Export
              </Button>
            </>
          )}
          empty={
            <EmptyState
              title={filters.length ? 'Nothing matches these filters' : `No ${kindLabel(kind)} yet`}
              action={filters.length ? <Button onClick={() => setFilters([])}>Clear filters</Button> : adding ? <Button variant="primary" onClick={() => adding.add({ kind })}>{`Add ${oneKind(kind)}`}</Button> : undefined}
            />
          }
        />
      )}
      <NameDialog key={naming} mode={naming} initial={naming === 'rename' ? (view?.name ?? '') : ''} onClose={() => setNaming(null)} onSave={(name) => void keep(name)} />
    </div>
  );
}

function NameDialog({ mode, initial, onClose, onSave }: { mode: 'new' | 'rename' | null; initial: string; onClose: () => void; onSave: (name: string) => void }) {
  const [name, setName] = useState(initial);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) onSave(name.trim());
  };
  return (
    <Dialog
      open={mode !== null}
      onOpenChange={(o) => !o && onClose()}
      title={mode === 'rename' ? 'Rename view' : 'Save view'}
      width={400}
      actions={
        <Button variant="primary" type="submit" form="view-name" disabled={!name.trim()}>
          Save
        </Button>
      }
    >
      <form id="view-name" onSubmit={submit}>
        <Input autoFocus aria-label="View name" placeholder="Name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} style={{ width: '100%' }} />
      </form>
    </Dialog>
  );
}

function FieldList({ fields, keys, onChange }: { fields: Field[]; keys: string[]; onChange: (keys: string[]) => void }) {
  const [q, setQ] = useState('');
  const match = fields.filter((f) => f.label.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <>
      <Input aria-label="Find a field" placeholder="Find a field" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="fields-list">
        {match.map((f) => (
          <li key={f.key}>
            <label className="menu-item">
              <input type="checkbox" checked={keys.includes(f.key)} onChange={(e) => onChange(e.target.checked ? [...keys, f.key] : keys.filter((k) => k !== f.key))} />
              <span className="menu-label">{f.label}</span>
            </label>
          </li>
        ))}
      </ul>
    </>
  );
}
