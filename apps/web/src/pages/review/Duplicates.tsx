import { useEffect, useState } from 'react';
import { isRedirect, type EntityView, type Fact, type ReviewItem } from '../../api';
import { KEY_ATTRS, edgeTotal, labelOf } from '../../lib/facts';
import { displayName, relativeTime, valueText } from '../../lib/format';
import { clearCache, useApi, usePredicates } from '../../lib/hooks';
import { sentence } from '../../lib/signin';
import { Button, EmptyState, EntityChip, toast } from '../../ui';

const SHOWN = [...KEY_ATTRS, 'x_handle', 'github', 'hn_user', 'wikidata', 'location'];
const valuesOf = (view: EntityView | null | undefined, predicate: string) => (view?.facts ?? []).filter((f: Fact) => f.predicate === predicate && !f.object).map((f) => valueText(f.value));

function Pair({ item, onGone }: { item: ReviewItem; onGone: (item: ReviewItem) => void }) {
  const client = useApi();
  const { byId } = usePredicates();
  const [views, setViews] = useState<Record<string, EntityView | null>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const ctl = new AbortController();
    for (const c of item.candidates)
      client
        .entity(c.id, { signal: ctl.signal })
        .then((r) => setViews((v) => ({ ...v, [c.id]: isRedirect(r) ? r.entity : r })))
        .catch(() => !ctl.signal.aborted && setViews((v) => ({ ...v, [c.id]: null })));
    return () => ctl.abort();
  }, [client, item]);

  const act = async (run: () => Promise<void>) => {
    setBusy(true);
    try {
      await run();
      clearCache();
      onGone(item);
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
      setBusy(false);
    }
  };
  const keep = (into: string) =>
    act(async () => {
      const others = item.candidates.filter((c) => c.id !== into);
      let first = true;
      for (const c of others) {
        await client.merge({ from: c.id, into, review_id: first ? item.id : null });
        first = false;
      }
      toast('Merged', {
        action: {
          label: 'Undo',
          onClick: () =>
            void Promise.all(others.map((c) => client.split(c.id))).then(
              () => {
                clearCache();
                toast('Separate again');
              },
              (err: unknown) => toast(sentence(err), { tone: 'error' }),
            ),
        },
      });
    });
  const dismiss = () =>
    act(async () => {
      await client.dismiss(item.id);
      toast('Kept apart');
    });
  const rows = SHOWN.filter((p) => item.candidates.some((c) => valuesOf(views[c.id], p).length));
  const same = (p: string) => new Set(item.candidates.map((c) => valuesOf(views[c.id], p).join())).size === 1;

  return (
    <li aria-label={`Possible duplicate ${item.id}`}>
      <div className="queue-main">
        <p className="queue-by">
          <span className="reason-text">{item.reason}</span> <span className="muted">{relativeTime(item.created_at)}</span>
        </p>
        <div className="compare">
          <table>
            <thead>
              <tr>
                <td />
                {item.candidates.map((c) => (
                  <th key={c.id} scope="col">
                    <EntityChip entity={c} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p} className={same(p) ? 'same' : undefined}>
                  <th scope="row">{labelOf(p, byId)}</th>
                  {item.candidates.map((c) => (
                    <td key={c.id}>{valuesOf(views[c.id], p).join(', ')}</td>
                  ))}
                </tr>
              ))}
              <tr>
                <th scope="row">Links</th>
                {item.candidates.map((c) => (
                  <td key={c.id}>{views[c.id] ? edgeTotal(views[c.id]!) : ''}</td>
                ))}
              </tr>
              <tr className="compare-actions">
                <td />
                {item.candidates.map((c) => (
                  <td key={c.id}>
                    <Button size="sm" disabled={busy || item.candidates.length < 2} aria-label={`Merge into ${displayName(c)}, ${c.id}`} onClick={() => void keep(c.id)}>
                      Merge into this
                    </Button>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <div className="queue-actions">
        <Button disabled={busy} onClick={() => void dismiss()}>
          Not the same
        </Button>
      </div>
    </li>
  );
}

export function Duplicates({ items, error, onItems, onDecided }: { items?: ReviewItem[]; error?: string; onItems: (items: ReviewItem[]) => void; onDecided: () => void }) {
  if (!items) return <p className="settings-error">{error}</p>;
  if (!items.length) return <EmptyState title="No possible duplicates" />;
  return (
    <ul className="queue">
      {items.map((item) => (
        <Pair
          key={item.id}
          item={item}
          onGone={(gone) => {
            onItems(items.filter((x) => x !== gone));
            onDecided();
          }}
        />
      ))}
    </ul>
  );
}
