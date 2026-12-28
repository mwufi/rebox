/** Everything that happened to one entry, newest first (CONTRACTS §19), with a way to take a change back. */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, type HistoryEvent } from '../api';
import { relativeTime, sourceName } from '../lib/format';
import { clearCache, useAgain, useApi } from '../lib/hooks';
import { useSession } from '../lib/session';
import { sentence } from '../lib/signin';
import { Button, toast } from '../ui';
import { Changes, Thing } from './Changes';
import { Skel } from './bits';

const PEOPLE = 'public/people';
/** A whole file, of which this entry is a part. */
const isImport = (e: HistoryEvent) => e.type === 'edit' && e.id.startsWith('import-');

export function History({ id, onChange }: { id: string; onChange?: () => void }) {
  const client = useApi();
  const navigate = useNavigate();
  const you = useSession().card?.you;
  const [events, setEvents] = useState<HistoryEvent[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const read = useCallback(
    async (before: string | null, signal?: AbortSignal) => {
      setBusy(true);
      try {
        const page = await client.history(id, { before, signal });
        setEvents((now) => (before && now ? [...now, ...page.events] : page.events));
        setNext(page.next);
        setError(null);
      } catch (err) {
        if (!signal?.aborted) setError(sentence(err));
      }
      setBusy(false);
    },
    [client, id],
  );
  useEffect(() => {
    const ctl = new AbortController();
    setEvents(null);
    void read(null, ctl.signal);
    return () => ctl.abort();
  }, [read]);

  useAgain(() => void read(null));

  const mayUndo = (e: HistoryEvent) => {
    if (e.type === 'merge') return !e.undone && you?.can?.review;
    if (e.type !== 'edit' || e.undone) return false;
    return e.layer === PEOPLE ? you?.role === 'user' && (you.can?.review || (you.can?.publish && e.by.id === you.id)) : e.layer.startsWith('firm/') && you?.can?.team;
  };
  const undo = async (e: HistoryEvent) => {
    setBusy(true);
    try {
      if (e.type === 'edit') await client.undo(e.id);
      else if (e.type === 'merge') await client.split(e.from.id);
      // Undoing what made this entry can remove it; its table is a better place to be than its empty page.
      const gone = await client.entity(id).then(
        () => false,
        (err) => err instanceof ApiError && err.status === 404,
      );
      if (gone) navigate(`/t/${id.split(':')[1]}`, { replace: true });
      clearCache();
      onChange?.();
      toast('Undone');
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
    }
    setBusy(false);
  };

  if (error && !events) return <p className="muted">{error}</p>;
  if (!events)
    return (
      <div className="history" aria-busy="true">
        <Skel h={14} w="60%" />
        <Skel h={14} w="80%" />
      </div>
    );
  if (!events.length) return <p className="muted">Nothing has changed yet.</p>;
  return (
    <div className="history">
      <ol>
        {events.map((e, i) => (
          <li key={i} className={e.type !== 'bot' && e.type !== 'split' && e.undone ? 'undone' : undefined}>
            <div className="history-head">
              <span>
                {e.type === 'bot' ? (
                  <>
                    <b>{sourceName(e.source)}</b> found {e.facts === 1 ? 'a fact' : `${e.facts} facts`}
                  </>
                ) : e.type === 'edit' ? (
                  <>
                    <b>{e.by.name ?? e.by.id}</b>
                    {e.via && <span className="muted"> with {e.via}</span>}
                    {e.undoes && ' took back a change'}
                    {e.layer !== PEOPLE && ' in the Team space'}
                    {e.approved_by && <span className="muted"> approved by {e.approved_by.name ?? e.approved_by.id}</span>}
                  </>
                ) : (
                  <>
                    <b>{e.by.name ?? e.by.id}</b> {e.type === 'merge' ? 'merged in' : 'split off'} <Thing entity={e.from} />
                  </>
                )}
              </span>
              <time dateTime={e.at} title={new Date(e.at).toLocaleString('en-US')} className="muted">
                {relativeTime(e.at)}
              </time>
              {(e.type === 'edit' || e.type === 'merge') && e.undone && <span className="muted">undone</span>}
              {mayUndo(e) && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void undo(e)}>
                  {isImport(e) ? 'Undo the whole import' : 'Undo'}
                </Button>
              )}
            </div>
            {e.type === 'edit' && <Changes lines={e.changes} about={id} />}
            {e.type === 'edit' && (e.total ?? 0) > e.changes.length && <p className="muted">And {(e.total! - e.changes.length).toLocaleString('en-US')} more</p>}
            {e.type === 'edit' && e.note && <p className="note">{e.note}</p>}
          </li>
        ))}
      </ol>
      {next && (
        <Button size="sm" disabled={busy} onClick={() => void read(next)}>
          Older
        </Button>
      )}
    </div>
  );
}
