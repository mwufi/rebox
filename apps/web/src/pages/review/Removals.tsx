import { useState } from 'react';
import type { Removal } from '../../api';
import { TakeDown } from '../../components/EntryActions';
import { hostOf, oneKind, relativeTime, titled } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { sentence } from '../../lib/signin';
import { Button, EmptyState, EntityChip, toast } from '../../ui';
import { useLoad } from '../../lib/load';

interface Props {
  items?: Removal[];
  held: Removal[];
  error?: string;
  canRemove: boolean;
  onItems: (items: Removal[]) => void;
  onHeld: (held: Removal[]) => void;
  onDecided: () => void;
}

export function Removals({ items, held, error, canRemove, onItems, onHeld, onDecided }: Props) {
  const client = useApi();
  const past = useLoad((c, signal) => c.removals({ status: 'done', signal }));
  const [taking, setTaking] = useState<Removal | null>(null);
  if (!items) return <p className="settings-error">{error}</p>;
  const failed = (err: unknown) => toast(sentence(err), { tone: 'error' });
  const dismiss = async (r: Removal) => {
    try {
      await client.dismissRemoval(r.id);
      onItems(items.filter((x) => x !== r));
      onDecided();
      toast('Kept');
    } catch (err) {
      failed(err);
    }
  };
  const lift = async (r: Removal) => {
    try {
      await client.liftRemoval(r.id);
      past.setData(past.data?.filter((x) => x !== r));
      toast('It can be added again');
    } catch (err) {
      failed(err);
    }
  };
  const decide = async (r: Removal, same: boolean) => {
    try {
      await (same ? client.keepOut(r.id) : client.liftRemoval(r.id));
      onHeld(held.filter((x) => x !== r));
      onDecided();
      if (same) void past.reload();
      toast(same ? 'Kept out' : 'It will be added when the bot finds it again');
    } catch (err) {
      failed(err);
    }
  };
  return (
    <>
      {items.length + held.length === 0 && <EmptyState title="Nobody has asked for a removal" />}
      {items.length + held.length > 0 && (
        <ul className="queue">
          {held.map((r) => (
            <li key={r.id} aria-label={`Held entry ${r.id}`}>
              <div className="queue-main">
                <b>{titled(oneKind(r.entity.kind))} with the name of one that was taken down</b>
                <p className="note">Taken down because: {r.reason}</p>
                <p className="queue-by muted">
                  {r.found_by?.worker} found it {relativeTime(r.requested_at)}
                  {r.found_by?.url && (
                    <>
                      {' '}
                      on <a className="text-link" href={r.found_by.url} target="_blank" rel="noreferrer">{hostOf(r.found_by.url)}</a>
                    </>
                  )}
                  {!canRemove && '. An owner decides'}
                </p>
              </div>
              {canRemove && (
                <div className="queue-actions">
                  <Button onClick={() => void decide(r, false)}>Not the same</Button>
                  <Button variant="danger" onClick={() => void decide(r, true)}>
                    Keep out
                  </Button>
                </div>
              )}
            </li>
          ))}
          {items.map((r) => (
            <li key={r.id} aria-label={`Removal request ${r.id}`}>
              <div className="queue-main">
                <EntityChip entity={r.entity} />
                <p className="note">{r.reason}</p>
                <p className="queue-by muted">
                  {r.requested_by?.name ?? r.requested_by?.id ?? 'Someone'} asked {relativeTime(r.requested_at)}
                  {!canRemove && '. An owner can take it down'}
                </p>
              </div>
              <div className="queue-actions">
                <Button onClick={() => void dismiss(r)}>Keep it</Button>
                {canRemove && (
                  <Button variant="danger" onClick={() => setTaking(r)}>
                    Take down
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {canRemove && !!past.data?.length && (
        <section className="taken-down">
          <h2>Taken down</h2>
          <ul className="settings-list">
            {past.data.map((r) => (
              <li key={r.id}>
                <span className="grow">
                  {titled(oneKind(r.entity.kind))} <span className="muted">{[r.reason, r.decided_at && relativeTime(r.decided_at)].filter(Boolean).join(' · ')}</span>
                </span>
                <Button size="sm" variant="ghost" onClick={() => void lift(r)}>
                  Allow again
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {taking && (
        <TakeDown
          entity={taking.entity}
          onClose={() => setTaking(null)}
          onDone={() => {
            onItems(items.filter((x) => x.entity.id !== taking.entity.id));
            setTaking(null);
            void past.reload();
          }}
        />
      )}
    </>
  );
}
