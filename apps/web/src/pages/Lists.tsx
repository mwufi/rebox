/** Your lists, from every server you are signed in to (CONTRACTS §16). */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon, KindGlyph, SkelRows, entityPath } from '../components/bits';
import { MissedShelves } from '../components/Notices';
import { NewList } from '../components/SaveToList';
import { displayName, plural } from '../lib/format';
import { useTitle } from '../lib/hooks';
import { createList, deleteList, removeItem, useLists, type ListItem, type MyList, type Shelf } from '../lib/lists';
import { HOME, hostLabel, serverHref } from '../lib/servers';
import { useSession } from '../lib/session';

function ItemLink({ item }: { item: ListItem }) {
  const { server } = useSession();
  const body = (
    <>
      <KindGlyph kind={item.kind} />
      <span className="elink-name">{displayName(item)}</span>
    </>
  );
  return item.server === server.key ? (
    <Link to={entityPath(item.id)} className="elink" data-kind={item.kind} title={item.id}>
      {body}
    </Link>
  ) : (
    <a href={serverHref(item.server, entityPath(item.id))} className="elink" data-kind={item.kind} title={item.id}>
      {body}
    </a>
  );
}

function ListCard({ list, onRemove, onDelete }: { list: MyList; onRemove: (item: ListItem) => void; onDelete: () => void }) {
  const { servers } = useSession();
  const [confirming, setConfirming] = useState(false);
  const nameOf = (key: string) => {
    const s = servers.find((e) => e.key === key);
    return s?.name ?? (s ? hostLabel(s, window.location.host) : key === HOME ? window.location.host : key);
  };
  return (
    <section className="list-card" aria-label={list.name}>
      <header>
        <h2>{list.name}</h2>
        <span className="list-meta">
          {plural(list.items.length, 'thing')} · kept on {list.shelf.name}
        </span>
        {confirming ? (
          <span className="list-confirm">
            Delete this list?
            <button type="button" className="btn sm" onClick={onDelete}>
              Delete
            </button>
            <button type="button" className="btn ghost sm" onClick={() => setConfirming(false)}>
              Keep
            </button>
          </span>
        ) : (
          <button type="button" className="btn ghost sm" onClick={() => setConfirming(true)}>
            Delete list
          </button>
        )}
      </header>
      {list.items.length === 0 ? (
        <p className="list-empty">Nothing saved yet. Open a page and press Save.</p>
      ) : (
        <ul className="list-items">
          {list.items.map((item) => (
            <li key={`${item.server}|${item.id}`}>
              <ItemLink item={item} />
              <span className="kind" data-kind={item.kind}>
                {item.kind}
              </span>
              {item.note && <span className="list-note">{item.note}</span>}
              {item.server !== list.shelf.server.key && <span className="server-tag">{nameOf(item.server)}</span>}
              {item.leaked && (
                <span className="server-tag" title={`${nameOf(item.server)} is private, and this copy of the name is kept on ${list.shelf.name}. Remove it here and save it to a list kept on ${nameOf(item.server)}.`}>
                  copied from a private graph
                </span>
              )}
              <button type="button" className="icon-btn" aria-label={`Remove ${displayName(item)} from ${list.name}`} title="Remove" onClick={() => onRemove(item)}>
                <Icon name="x" size={11} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function ListsPage() {
  useTitle('Your lists');
  const { servers } = useSession();
  const { shelves, missed, lists, loading, error, setLists } = useLists();
  const [failure, setFailure] = useState<string | null>(null);
  const same = (a: MyList, b: MyList) => a.id === b.id && a.shelf.server.key === b.shelf.server.key;

  const attempt = async (work: () => Promise<unknown>, apply: (all: MyList[]) => MyList[]) => {
    setFailure(null);
    try {
      await work();
      setLists(apply);
    } catch (err) {
      setFailure((err as Error).message);
    }
  };

  const create = async (shelf: Shelf, name: string) => {
    const list = await createList(shelf, name);
    setLists((all) => [...all, list].sort((a, b) => a.name.localeCompare(b.name)));
  };

  return (
    <div className="wrap lists-page">
      <header className="page-head">
        <p className="eyebrow">Only you see these</p>
        <h1 className="page-title">Your lists</h1>
        <p className="lede">
          A list is kept in your own layer on a server you are signed in to. It can hold things from that server and from any other server you browse.
        </p>
      </header>

      {!loading && <MissedShelves missed={missed} />}
      {loading ? (
        <SkelRows n={4} />
      ) : error ? (
        <p className="empty">Could not load your lists: {error.message}</p>
      ) : shelves.length === 0 ? (
        <p className="empty">You are not signed in to any server. Open the server menu at the top and sign in with the token its owner gave you.</p>
      ) : (
        <>
          <div className="list-new">
            <NewList shelves={shelves} onCreate={create} />
          </div>
          {failure && (
            <p className="server-error" role="alert">
              {failure}
            </p>
          )}
          {lists.length === 0 && <p className="empty">No lists yet. Name one above, or press Save on any page.</p>}
          {lists.map((list) => (
            <ListCard
              key={`${list.shelf.server.key}|${list.id}`}
              list={list}
              onRemove={(item) =>
                attempt(
                  () => removeItem(list, item, servers, window.location.origin),
                  (all) => all.map((l) => (same(l, list) ? { ...l, items: l.items.filter((i) => i !== item) } : l)),
                )
              }
              onDelete={() =>
                attempt(
                  () => deleteList(list),
                  (all) => all.filter((l) => !same(l, list)),
                )
              }
            />
          ))}
        </>
      )}
    </div>
  );
}
