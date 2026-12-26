import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { entityPath, SkelRows } from '../components/bits';
import { SaveMany } from '../components/SaveToList';
import { dayText, displayName, kindLabel, plural } from '../lib/format';
import { useApi, useAsync, useTitle } from '../lib/hooks';
import type { MyList } from '../lib/lists';
import { useSession } from '../lib/session';
import { Button, Dialog, EmptyState, PageHeader, toast } from '../ui';

export function ShareList({ list }: { list: MyList }) {
  const [open, setOpen] = useState(false);
  const [round, setRound] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const { client } = list.shelf;
  const preview = useAsync(open ? `share:${list.id}:${round}` : null, (signal) => client.listPreview(list.id, { signal }), { cache: false });
  const data = preview.data;
  const url = data?.token ? `${list.shelf.server.url || window.location.origin}/shared#list=${data.token}` : '';
  const change = async (revoke = false) => {
    if (!data || pending) return;
    setPending(true);
    setError('');
    try {
      if (revoke) await client.revokeList(list.id);
      else await client.shareList(list.id, data.revision);
      setRound((n) => n + 1);
      toast(revoke ? 'Link revoked' : data.token ? 'Shared list updated' : 'Read-only link created');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast('Link copied');
    } catch {
      setError('Select the link and copy it manually.');
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setError('');
        setOpen(next);
      }}
      trigger={<Button>Share</Button>}
      title={`Share ${list.name}`}
      actions={
        data && (
          <>
            {url && (
              <Button variant="ghost" disabled={pending} onClick={() => void change(true)}>
                Revoke link
              </Button>
            )}
            {(!url || data.changed) && (
              <Button variant="primary" disabled={pending || !data.entries.length} onClick={() => void change()}>
                {url ? 'Update snapshot' : 'Create link'}
              </Button>
            )}
            {url && !data.changed && (
              <Button variant="primary" onClick={() => void copy()}>
                Copy link
              </Button>
            )}
          </>
        )
      }
    >
      {preview.error && <p role="alert">{preview.error.message}</p>}
      {preview.loading && <SkelRows n={3} h={36} />}
      {data && (
        <div className="share-review">
          <p>
            {data.access === 'private' ? 'Members with the link' : 'Anyone with the link'} can read the list title and open these entries. Your notes
            stay private.
          </p>
          {url && <input className="field" aria-label="Read-only link" readOnly value={url} onFocus={(e) => e.target.select()} />}
          {data.changed && <p className="share-warning">The link still shows the earlier snapshot. Update it to share these changes.</p>}
          <ul aria-label="Entries to share">
            {data.entries.map((e) => (
              <li key={e.id}>
                <span>{displayName(e)}</span>
                <span className="muted">{kindLabel(e.kind, 1)}</span>
              </li>
            ))}
          </ul>
          {!data.entries.length && <p>Add a public entry from {list.shelf.name} to create a snapshot.</p>}
          {data.omitted > 0 && <p className="muted">{plural(data.omitted, 'private or external entry', 'private or external entries')} excluded.</p>}
          {!!data.entries.length && !data.changed && <p className="muted">Later additions stay private until you update the snapshot.</p>}
        </div>
      )}
      {error && (
        <p role="alert" className="server-error">
          {error}
        </p>
      )}
    </Dialog>
  );
}

export function SharedPage() {
  const client = useApi();
  const { hash } = useLocation();
  const { card, lens } = useSession();
  const token = new URLSearchParams(hash.slice(1)).get('list');
  const [refresh, setRefresh] = useState(0);
  const { data, loading } = useAsync(token ? `snapshot:${token}:${refresh}` : null, (signal) => client.sharedList(token!, { signal }), {
    cache: false,
  });
  useTitle(data?.title ?? 'Shared list');
  useEffect(() => {
    const again = () => setRefresh((n) => n + 1);
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, []);
  if (loading) return <SkelRows n={5} h={48} />;
  if (!data) return <EmptyState title="This list is unavailable">Check the link or ask the owner for a new one.</EmptyState>;
  return (
    <div className="shared-list">
      <PageHeader
        title={data.title}
        count={data.entries.length}
        actions={
          card?.you.role === 'user' &&
          lens === 'me' &&
          data.entries.length > 0 && <SaveMany inline ids={new Set(data.entries.map((e) => e.id))} onDone={() => {}} />
        }
      />
      <p className="muted">Read-only snapshot{data.shared_at && ` from ${dayText(data.shared_at)}`}</p>
      <ul>
        {data.entries.map((e) => (
          <li key={e.id}>
            <Link to={entityPath(e.id)}>
              <span>{displayName(e)}</span>
              <span className="muted">{kindLabel(e.kind, 1)}</span>
            </Link>
          </li>
        ))}
      </ul>
      {!data.entries.length && <EmptyState title="No entries are available" />}
    </div>
  );
}
