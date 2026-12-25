/** /e/:id/history: who changed an entry, and when. */
import { useParams } from 'react-router-dom';
import { ApiError, isRedirect } from '../api';
import { ErrorBox } from '../components/bits';
import { EntryHeader } from '../components/EntryHeader';
import { History } from '../components/History';
import { displayName } from '../lib/format';
import { useApi, useAsync, useTitle } from '../lib/hooks';
import { EntrySkeleton } from './Entity';
import { NotFound } from './NotFound';

export function HistoryPage() {
  const { id = '' } = useParams();
  const client = useApi();
  const r = useAsync(`entity:${id}`, (signal) => client.entity(id, { signal }));
  const view = r.data && (isRedirect(r.data) ? r.data.entity : r.data);
  useTitle(view && `History of ${displayName(view)}`);
  if (r.error instanceof ApiError && r.error.status === 404) return <NotFound what={`No entry with id ${id}.`} />;
  if (r.error && !view) return <ErrorBox error={r.error} />;
  if (!view) return <EntrySkeleton />;
  return (
    <div className="entry-page">
      <EntryHeader view={view} tab="history" />
      <div className="wrap entry-history">
        <History id={view.id} />
      </div>
    </div>
  );
}
