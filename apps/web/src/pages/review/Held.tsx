/** A person from a source's record that Rebox would not guess at: a steward says who it is. */
import { useState } from 'react';
import type { HeldPerson, ReviewItem } from '../../api';
import { labelOf } from '../../lib/facts';
import { displayName, relativeTime } from '../../lib/format';
import { clearCache, useApi, usePredicates } from '../../lib/hooks';
import { sentence } from '../../lib/signin';
import { Button, EntityChip, toast } from '../../ui';
import { SHOWN, useViews, valuesOf } from './compare';

export function Held({ item, person, onChange, onGone }: { item: ReviewItem; person: HeldPerson; onChange: (p: HeldPerson) => void; onGone: () => void }) {
  const client = useApi();
  const { byId } = usePredicates();
  const views = useViews(item.candidates);
  const [busy, setBusy] = useState(false);
  const name = person.name ?? 'Somebody without a name';
  const mine = (p: string) => person.keys.filter((k) => k.predicate === p).map((k) => k.value);
  const rows = [...new Set([...person.keys.map((k) => k.predicate), ...SHOWN.filter((p) => item.candidates.some((c) => valuesOf(views[c.id], p).length))])];

  const act = async (run: () => Promise<void>) => {
    setBusy(true);
    try {
      await run();
      clearCache();
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
    }
    setBusy(false);
  };
  const say = (entity: string | null) =>
    act(async () => {
      onChange(await client.settleHeld(person.id, entity));
      toast('Saved');
    });
  const leave = () =>
    act(async () => {
      await client.dismiss(item.id);
      toast('Left out');
      onGone();
    });

  const adding = person.status === 'adding';
  const chosen = person.entity && item.candidates.find((c) => c.id === person.entity);
  return (
    <li aria-label={`Held person ${person.id}`}>
      <div className="queue-main">
        <p className="queue-by">
          Who is <b>{name}</b> from {person.source}? <span className="muted">{relativeTime(person.created_at)}</span>
        </p>
        {person.note && <p className="muted">{person.note}</p>}
        {person.status === 'failed' && <p className="settings-error">The facts could not be added. Choose again to retry.</p>}
        <div className="compare">
          <table>
            <thead>
              <tr>
                <td />
                <th scope="col">New record</th>
                {item.candidates.map((c) => (
                  <th key={c.id} scope="col">
                    <EntityChip entity={c} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p}>
                  <th scope="row">{labelOf(p, byId)}</th>
                  <td>{mine(p).join(', ')}</td>
                  {item.candidates.map((c) => (
                    <td key={c.id}>{valuesOf(views[c.id], p).join(', ')}</td>
                  ))}
                </tr>
              ))}
              {!adding && (
                <tr className="compare-actions">
                  <td />
                  <td>
                    <Button size="sm" disabled={busy} onClick={() => void say(null)}>
                      Somebody new
                    </Button>
                  </td>
                  {item.candidates.map((c) => (
                    <td key={c.id}>
                      <Button size="sm" disabled={busy} aria-label={`It is ${displayName(c)}, ${c.id}`} onClick={() => void say(c.id)}>
                        This one
                      </Button>
                    </td>
                  ))}
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {adding && <p role="status">{chosen ? `Adding the facts to ${displayName(chosen)}` : 'Adding the facts to a new entry'}</p>}
      </div>
      {!adding && (
        <div className="queue-actions">
          <Button disabled={busy} onClick={() => void leave()}>
            Leave out
          </Button>
        </div>
      )}
    </li>
  );
}
