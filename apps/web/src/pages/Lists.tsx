/** Your lists, from every graph you are signed in to (CONTRACTS §16), and one list opened. */
import { ChevronLeft, Download, Ellipsis, ListPlus, ListX, Plus, Table2, Trash2, Users } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { createClient, type EntityRef } from '../api';
import { MissedShelves } from '../components/Notices';
import { SkelRows, entityPath } from '../components/bits';
import { CopyToTeam, useSpaces } from '../crm';
import { ShareList } from './SharedList';
import { NewList } from '../components/SaveToList';
import { downloadCsv, toCsv } from '../lib/csv';
import { avatarOf, displayName, kindLabel, plural, titled } from '../lib/format';
import { useApi, useTitle } from '../lib/hooks';
import { createList, deleteList, removeItem, useLists, type ListItem, type MyList, type Shelf } from '../lib/lists';
import { encodeRow } from '../lib/queryState';
import { HOME, hostLabel, serverHref } from '../lib/servers';
import { useSession } from '../lib/session';
import { checkServer } from '../lib/trust';
import { Avatar, Button, ButtonLink, DataTable, Dialog, EmptyState, IconButton, Menu, PageHeader, Popover, cellText, toast, type DataColumn, type DataRow } from '../ui';

const keyOf = (i: Pick<ListItem, 'server' | 'id'>) => `${i.server}|${i.id}`;
const listPath = (l: MyList) => `/lists/${encodeURIComponent(l.id)}`;
const CHUNK = 100;

/** Pictures and present names of listed things, asked from the graph each one lives on. */
function useRefs(items: ListItem[]): ReadonlyMap<string, EntityRef> {
  const client = useApi();
  const { server, servers } = useSession();
  const [refs, setRefs] = useState<ReadonlyMap<string, EntityRef>>(new Map());
  const wanted = [...new Set(items.map(keyOf))].sort().join('\n');
  useEffect(() => {
    let live = true;
    const by = new Map<string, string[]>();
    for (const i of items) by.set(i.server, [...(by.get(i.server) ?? []), i.id]);
    for (const [key, ids] of by) {
      const at = servers.find((s) => s.key === key);
      if (key !== server.key && !at) continue;
      void (async () => {
        const from = key === server.key ? client : createClient({ base: at!.url, token: at!.token && (await checkServer(at!)) !== 'changed' ? at!.token : undefined });
        for (let n = 0; n < ids.length && live; n += CHUNK) {
          const found = await from.entities(ids.slice(n, n + CHUNK));
          if (live) setRefs((m) => new Map([...m, ...found.map((e) => [`${key}|${e.id}`, e] as const)]));
        }
      })().catch(() => {});
    }
    return () => {
      live = false;
    };
  }, [wanted, client, server.key, servers]);
  return refs;
}

export function ListsPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { servers } = useSession();
  const { shelves, missed, lists, loading, error, setLists } = useLists();
  const same = (a: MyList, b: MyList) => a.id === b.id && a.shelf.server.key === b.shelf.server.key;
  const list = id ? lists.find((l) => l.id === id) : undefined;
  useTitle(list?.name ?? 'Lists');

  if (id && list) {
    return (
      <OneList
        key={list.id}
        list={list}
        onRemove={async (items) => {
          for (const item of items) await removeItem(list, item, servers, window.location.origin);
          setLists((all) => all.map((l) => (same(l, list) ? { ...l, items: l.items.filter((i) => !items.includes(i)) } : l)));
        }}
        onDelete={async () => {
          await deleteList(list);
          setLists((all) => all.filter((l) => !same(l, list)));
          navigate('/lists', { replace: true });
        }}
      />
    );
  }

  const create = async (shelf: Shelf, name: string) => {
    const made = await createList(shelf, name);
    setLists((all) => [...all, made].sort((a, b) => a.name.localeCompare(b.name)));
  };
  const add = shelves.length > 0 && (
    <Popover label="New list" align="end" width={300} className="save-pop" trigger={<Button variant="primary" icon={<Plus size={15} />}>New list</Button>}>
      <NewList shelves={shelves} onCreate={create} />
    </Popover>
  );
  return (
    <div className="lists-page">
      <PageHeader title="Lists" count={lists.length || undefined} actions={lists.length > 0 && add} />
      {!loading && missed.length > 0 && (
        <div className="lists-missed">
          <MissedShelves missed={missed} />
        </div>
      )}
      {loading ? (
        <div className="lists-wait">
          <SkelRows n={4} h={48} />
        </div>
      ) : error ? (
        <EmptyState title="Could not load your lists">{error.message}</EmptyState>
      ) : id ? (
        <EmptyState title="This list is gone, or it is not yours" action={<ButtonLink to="/lists">Your lists</ButtonLink>} />
      ) : shelves.length === 0 ? (
        <EmptyState title="Sign in to keep lists" icon={<ListPlus size={22} />}>
          One list can hold entries from every graph you browse. Lists are private by default.
        </EmptyState>
      ) : lists.length === 0 ? (
        <EmptyState title="Keep what matters in a list" icon={<ListPlus size={22} />} action={add}>
          Press Save on any entry. Your lists are private until you share a snapshot.
        </EmptyState>
      ) : (
        <Cards lists={lists} shelves={shelves} />
      )}
    </div>
  );
}

function Cards({ lists, shelves }: { lists: MyList[]; shelves: Shelf[] }) {
  const first = useMemo(() => lists.flatMap((l) => l.items.slice(0, 8)), [lists]);
  const refs = useRefs(first);
  return (
    <ul className="list-cards" aria-label="Your lists">
      {lists.map((l) => {
        const faces = l.items
          .slice(0, 8)
          .map((i): { key: string; entity: EntityRef } => ({ key: keyOf(i), entity: refs.get(keyOf(i)) ?? i }))
          .sort((a, b) => Number(Boolean(avatarOf(b.entity))) - Number(Boolean(avatarOf(a.entity))))
          .slice(0, 4);
        return (
          <li key={`${l.shelf.server.key}|${l.id}`}>
            <Link to={listPath(l)}>
              <span className="list-faces" data-n={faces.length} aria-hidden="true">
                {faces.map((f) => (
                  <Avatar key={f.key} entity={f.entity} size={56} />
                ))}
              </span>
              <span className="list-name">{l.name}</span>
              <span className="muted">
                {plural(l.items.length, 'entry', 'entries')}
                {shelves.length > 1 && `, on ${l.shelf.name}`}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function OneList({ list, onRemove, onDelete }: { list: MyList; onRemove: (items: ListItem[]) => Promise<void>; onDelete: () => Promise<void> }) {
  const { server, servers } = useSession();
  const refs = useRefs(list.items);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [sort, setSort] = useState<{ id: string; order: 'asc' | 'desc' } | null>(null);
  const [asking, setAsking] = useState(false);
  const [copying, setCopying] = useState(false);
  const team = useSpaces().includes('team');
  const nameOf = (key: string) => {
    const s = servers.find((e) => e.key === key);
    return s?.name ?? (s ? hostLabel(s, window.location.host) : key === HOME ? window.location.host : key);
  };
  const leaked = list.items.filter((i) => i.leaked);
  const mixed = new Set([...list.items.map((i) => i.server), list.shelf.server.key]).size > 1;
  const columns: DataColumn[] = [
    { id: 'kind', label: 'Kind', type: 'text', width: 130, sortable: true },
    ...(list.items.some((i) => i.note) ? [{ id: 'note', label: 'Note', type: 'text', width: 320, sortable: true } as DataColumn] : []),
    ...(mixed ? [{ id: 'graph', label: 'Graph', type: 'text', width: 180, sortable: true } as DataColumn] : []),
  ];
  const rows: DataRow[] = list.items.map((i) => {
    const now = refs.get(keyOf(i));
    return {
      id: keyOf(i),
      entity: { id: i.id, kind: i.kind, name: now?.name ?? i.name, ...(now?.avatar ? { avatar: now.avatar } : {}) },
      values: { kind: titled(kindLabel(i.kind, 1)), note: i.note, graph: nameOf(i.server) },
    };
  });
  const text = (r: DataRow, id: string) => (id === 'name' ? displayName(r.entity) : String(r.values[id] ?? ''));
  const sorted = sort ? [...rows].sort((a, b) => text(a, sort.id).localeCompare(text(b, sort.id)) * (sort.order === 'asc' ? 1 : -1)) : rows;
  const itemOf = (rowId: string) => list.items.find((i) => keyOf(i) === rowId)!;

  // A list kept here can narrow this graph's own tables, which have every field.
  const here = list.shelf.server.key === server.key;
  const kinds = here ? [...new Set(list.items.filter((i) => i.server === server.key).map((i) => i.kind))] : [];
  const tableOf = (kind: string) => `/t/${encodeURIComponent(kind)}?${new URLSearchParams({ w: encodeRow({ type: 'edge', predicate: 'includes', dir: 'in', to: list.id, from: '', until: '' }) })}`;

  const attempt = (work: Promise<void>) => work.catch((e: Error) => void toast(e.message, { tone: 'error' }));
  return (
    <div className="table-page">
      <PageHeader
        title={list.name}
        count={list.items.length}
        icon={
          <ButtonLink to="/lists" variant="ghost" size="sm" className="list-back" aria-label="Your lists">
            <ChevronLeft size={16} />
          </ButtonLink>
        }
        actions={
          <>
            <ShareList list={list} />
            {kinds.map((k) => (
              <ButtonLink key={k} to={tableOf(k)} variant="ghost" icon={<Table2 size={15} />}>
                {titled(kindLabel(k))}
              </ButtonLink>
            ))}
            <Menu
              label="More"
              align="end"
              trigger={<IconButton label="More" icon={<Ellipsis size={16} />} tooltip={false} />}
              items={[
                {
                  label: 'Download CSV',
                  icon: <Download size={15} />,
                  onSelect: () => downloadCsv(`${list.name}.csv`, toCsv([['Name', ...columns.map((c) => c.label), 'Id'], ...sorted.map((r) => [displayName(r.entity), ...columns.map((c) => cellText(c, r.values[c.id])), r.entity.id])])),
                },
                ...(here && team && list.items.length ? [{ label: 'Copy to your team', icon: <Users size={15} />, onSelect: () => setCopying(true) }] : []),
                { label: 'Delete list', icon: <Trash2 size={15} />, danger: true, onSelect: () => setAsking(true) },
              ]}
            />
          </>
        }
      />
      {leaked.length > 0 && (
        <p className="notice lists-missed" role="note">
          {plural(leaked.length, 'entry', 'entries')} here came from a private graph, and a copy of {leaked.length === 1 ? 'its name is' : 'their names is'} kept on {list.shelf.name}. Remove {leaked.length === 1 ? 'it' : 'them'} here and save to a list on{' '}
          {[...new Set(leaked.map((i) => nameOf(i.server)))].join(' or ')}.
        </p>
      )}
      <DataTable
        label={list.name}
        rows={sorted}
        columns={columns}
        total={rows.length}
        sort={sort}
        onSortChange={setSort}
        hrefOf={(r) => entityPath(r.entity.id)}
        awayOf={(r) => (itemOf(r.id).server === server.key ? undefined : serverHref(itemOf(r.id).server, entityPath(r.entity.id)))}
        selected={selected}
        onSelectedChange={setSelected}
        selectionActions={(ids, clear) => (
          <Button
            variant="frame"
            size="sm"
            icon={<ListX size={15} />}
            onClick={() => {
              void attempt(onRemove([...ids].map(itemOf)));
              clear();
            }}
          >
            Remove from list
          </Button>
        )}
        empty={<EmptyState title="Nothing here yet">Press Save on any entry to add it.</EmptyState>}
      />
      {copying && <CopyToTeam list={list} onClose={() => setCopying(false)} />}
      <Dialog
        open={asking}
        onOpenChange={setAsking}
        title={`Delete ${list.name}?`}
        actions={
          <>
            <Button onClick={() => setAsking(false)}>Keep</Button>
            <Button
              variant="danger"
              onClick={() => {
                setAsking(false);
                void attempt(onDelete());
              }}
            >
              Delete
            </Button>
          </>
        }
      >
        The {plural(list.items.length, 'entry', 'entries')} in it stay where they are.
      </Dialog>
    </div>
  );
}
