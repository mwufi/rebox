/** /review: what waits for a steward. For everyone else, the suggestions they made. */
import { useEffect, useState } from 'react';
import { SignIn } from '../components/SignIn';
import { useTitle } from '../lib/hooks';
import { useSession } from '../lib/session';
import { EmptyState, PageHeader, Tabs } from '../ui';
import { useLoad } from '../lib/load';
import { Duplicates } from './review/Duplicates';
import { Removals } from './review/Removals';
import { MySuggestions, Suggestions } from './review/Suggestions';

export function ReviewPage() {
  const { card, loading } = useSession();
  const you = card?.you;
  const steward = you?.can ? you.can.review : you?.role === 'admin';
  const title = steward || !you?.can?.suggest ? 'Review' : 'Your suggestions';
  useTitle(title);
  if (loading) return <PageHeader title="Review" />;
  if (steward) return <Queues />;
  return (
    <>
      <PageHeader title={title} />
      {you?.role === 'user' ? (
        <div className="wrap review">
          <MySuggestions />
        </div>
      ) : (
        <EmptyState title="Sign in to review" action={<SignIn />} />
      )}
    </>
  );
}

function Queues() {
  const { refresh, card } = useSession();
  const suggestions = useLoad((c, signal) => c.suggestions({ signal }));
  const duplicates = useLoad((c, signal) => c.review('open', { signal }));
  const removals = useLoad((c, signal) => c.removals({ signal }));
  const held = useLoad((c, signal) => c.removals({ status: 'held', signal }));
  const [picked, setPicked] = useState<string | null>(null);
  const [n, d, r] = [suggestions.data?.suggestions.length, duplicates.data?.length, (removals.data?.length ?? 0) + (held.data?.length ?? 0)];
  const loaded = [suggestions, duplicates, removals, held].every((q) => q.data || q.error);
  // Opens on the first queue that holds something, and stays there once it is cleared.
  const first = n ? 'suggestions' : d ? 'duplicates' : r ? 'removals' : 'suggestions';
  useEffect(() => {
    if (loaded) setPicked((now) => now ?? first);
  }, [loaded, first]);
  if (!loaded) return <PageHeader title="Review" />;
  const tabs = [
    {
      id: 'suggestions',
      label: 'Suggestions',
      count: suggestions.data?.next ? `${n}+` : n || undefined,
      content: <Suggestions error={suggestions.error} page={suggestions.data} onPage={suggestions.setData} onDecided={refresh} />,
    },
    {
      id: 'duplicates',
      label: 'Duplicates',
      count: d || undefined,
      content: <Duplicates error={duplicates.error} items={duplicates.data} onItems={duplicates.setData} onDecided={refresh} />,
    },
    {
      id: 'removals',
      label: 'Removals',
      count: r || undefined,
      content: (
        <Removals error={removals.error} items={removals.data} held={held.data ?? []} canRemove={!!card?.you.can?.remove} onItems={removals.setData} onHeld={held.setData} onDecided={refresh} />
      ),
    },
  ];
  return (
    <>
      <PageHeader title="Review" />
      <div className="wrap review">
        <Tabs label="Review" tabs={tabs} value={picked ?? first} onChange={setPicked} />
      </div>
    </>
  );
}
