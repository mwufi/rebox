import { SearchX } from 'lucide-react';
import { useTitle } from '../lib/hooks';
import { ButtonLink, EmptyState } from '../ui';

export function NotFound({ what = 'There is nothing at this address.' }: { what?: string }) {
  useTitle('Not found');
  return (
    <EmptyState
      title="Not in the graph"
      icon={<SearchX size={28} />}
      action={
        <ButtonLink to="/search" variant="primary">
          Search
        </ButtonLink>
      }
    >
      {what}
    </EmptyState>
  );
}
