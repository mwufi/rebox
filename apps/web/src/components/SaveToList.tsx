/** "Save" on an entity page: tick the lists it belongs in, or start a new one. */
import { Bookmark } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { addItem, addMany, createList, holds, publicView, removeItem, useLists, type MyList, type Shelf, type Target } from '../lib/lists';
import { useSession } from '../lib/session';
import { plural } from '../lib/format';
import { Button, Popover, toast } from '../ui';

export function NewList({ shelves, onCreate, cta = 'Create' }: { shelves: Shelf[]; onCreate: (shelf: Shelf, name: string) => Promise<void>; cta?: string }) {
  const { server } = useSession();
  const [name, setName] = useState('');
  const [at, setAt] = useState(() => Math.max(0, shelves.findIndex((s) => s.server.key === server.key)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shelf = shelves[at] ?? shelves[0];
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!shelf || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onCreate(shelf, name);
      setName('');
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  };
  return (
    <form className="server-form" onSubmit={submit}>
      <input className="field" placeholder="New list" aria-label="New list name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
      {shelves.length > 1 && (
        <select className="field list-shelf" aria-label="Keep it on" value={at} onChange={(e) => setAt(Number(e.target.value))}>
          {shelves.map((s, i) => (
            <option key={s.server.key} value={i}>
              on {s.name}
            </option>
          ))}
        </select>
      )}
      <button type="submit" className="btn sm" disabled={busy || !name.trim()}>
        {cta}
      </button>
      {error && (
        <p className="server-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** `saved` is what the page already knows (the entity shows the lists that include it) before the lists load. */
export function SaveToList({ entity, saved: hint = false }: { entity: Omit<Target, 'server'>; saved?: boolean }) {
  const { server, servers } = useSession();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { shelves, lists, loading, error: loadError, setLists } = useLists(open);
  const target: Target = { ...entity, server: server.key };
  const saved = loading ? hint : lists.some((l) => holds(l, target));
  const [shut, setShut] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void publicView({ server: server.key, id: entity.id }, servers, window.location.origin).then((seen) => live && setShut(seen === null));
    return () => {
      live = false;
    };
  }, [open, server.key, entity.id, servers]);
  const elsewhere = (shelf: Shelf) => shelf.server.key !== server.key;
  const blocked = (l: MyList) => shut && elsewhere(l.shelf) && !holds(l, target);

  const put = (list: MyList, on: boolean) =>
    setLists((all) =>
      all.map((l) => (l.id !== list.id || l.shelf !== list.shelf ? l : { ...l, items: on ? [...l.items, target] : l.items.filter((i) => !(i.server === target.server && i.id === target.id)) })),
    );

  const toggle = async (list: MyList) => {
    const on = !holds(list, target);
    setError(null);
    put(list, on);
    try {
      await (on ? addItem : removeItem)(list, target, servers, window.location.origin);
    } catch (err) {
      put(list, !on);
      setError((err as Error).message);
    }
  };

  const create = async (shelf: Shelf, name: string) => {
    const list = await createList(shelf, name);
    await addItem(list, target, servers, window.location.origin);
    setLists((all) => [...all, { ...list, items: [target] }]);
  };

  return (
    <Popover
      label="Save to a list"
      align="end"
      width={300}
      className="save-pop"
      open={open}
      onOpenChange={setOpen}
      trigger={<Button icon={<Bookmark size={15} fill={saved ? 'currentColor' : 'none'} />}>{saved ? 'Saved' : 'Save'}</Button>}
    >
      {loading ? (
        <p className="save-note">Loading…</p>
      ) : loadError ? (
        <p className="server-error" role="alert">
          {loadError.message}
        </p>
      ) : shelves.length === 0 ? (
        <p className="save-note">Sign in to a graph to keep lists. One list can hold entries from every graph you browse.</p>
      ) : (
        <>
          {lists.length > 0 && (
            <ul className="save-lists">
              {lists.map((l) => (
                <li key={`${l.shelf.server.key}|${l.id}`}>
                  <label className="menu-item">
                    <input type="checkbox" checked={holds(l, target)} disabled={blocked(l)} onChange={() => toggle(l)} />
                    <span className="menu-label">{l.name}</span>
                    {shelves.length > 1 && <span className="menu-hint">{l.shelf.name}</span>}
                  </label>
                </li>
              ))}
            </ul>
          )}
          {shut && shelves.some(elsewhere) && (
            <p className="save-note">This is private to {server.name ?? 'this graph'}, so it can only be saved to a list kept there. Nothing private is copied to another graph.</p>
          )}
          <NewList shelves={shut ? shelves.filter((s) => !elsewhere(s)) : shelves} onCreate={create} cta="Create and save" />
          {error && (
            <p className="server-error" role="alert">
              {error}
            </p>
          )}
          {lists.length > 0 && (
            <Link to="/lists" className="save-all">
              Your lists
            </Link>
          )}
        </>
      )}
    </Popover>
  );
}

/** Puts every ticked row in one list kept on this graph. */
export function SaveMany({ ids, onDone, inline = false }: { ids: ReadonlySet<string>; onDone: () => void; inline?: boolean }) {
  const { server, card } = useSession();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const { shelves, lists, loading, error } = useLists(open);
  if (card?.you.role !== 'user') return null;
  const here = shelves.filter((s) => s.server.key === server.key);
  const save = async (list: MyList) => {
    const fresh = [...ids].filter((id) => !holds(list, { server: server.key, id }));
    try {
      await addMany(list, fresh);
    } catch (err) {
      return void toast(`Not saved. ${(err as Error).message}`, { tone: 'error' });
    }
    setOpen(false);
    toast(fresh.length ? `${plural(fresh.length, 'entry', 'entries')} added to ${list.name}` : `Already in ${list.name}`, {
      action: { label: 'Open', onClick: () => navigate(`/lists/${encodeURIComponent(list.id)}`) },
    });
    onDone();
  };
  return (
    <Popover
      label="Save to a list"
      side="top"
      width={300}
      className="save-pop"
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button variant={inline ? 'primary' : 'frame'} size="sm" icon={<Bookmark size={15} />}>
          {inline ? 'Save to list' : 'Save'}
        </Button>
      }
    >
      {loading ? (
        <p className="save-note">Loading…</p>
      ) : error ? (
        <p className="server-error" role="alert">
          {error.message}
        </p>
      ) : (
        <>
          <ul className="save-lists">
            {lists
              .filter((l) => l.shelf.server.key === server.key)
              .map((l) => (
                <li key={l.id}>
                  <button type="button" className="menu-item" onClick={() => void save(l)}>
                    <span className="menu-label">{l.name}</span>
                    <span className="menu-hint">{l.items.length}</span>
                  </button>
                </li>
              ))}
          </ul>
          <NewList shelves={here} onCreate={async (shelf, name) => save(await createList(shelf, name))} cta="Create and save" />
        </>
      )}
    </Popover>
  );
}
