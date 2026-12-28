import { useCallback } from 'react';
import { ApiError, type Proposal } from '../api';
import { askAgain, updateCache, useApi, useAsync } from './hooks';
import { usePolled } from './monitors';
import { useSession } from './session';

const PROPOSALS = 'proposals';

/**
 * What this person's assistants propose and they have not decided on (CONTRACTS §30). It is theirs alone,
 * so it is not there while they look as somebody else. `off` = not here, or not for this reader.
 */
export function useProposals() {
  const client = useApi();
  const { card, lens } = useSession();
  const mine = lens === 'me' && card?.you.role === 'user';
  const { data, error } = useAsync(mine ? PROPOSALS : null, (signal) => client.proposals({ signal }).then((r) => r.proposals));
  const old = error instanceof ApiError && error.status === 404;
  usePolled(mine && !old ? PROPOSALS : null);
  const proposals = mine && !error ? data : undefined;
  /** Puts in what became of one, which leaves the list once nothing of it is open. */
  const change = useCallback(
    (p: Proposal) => updateCache(PROPOSALS, (proposals ?? []).flatMap((x) => (x.id !== p.id ? [x] : p.status === 'open' ? [p] : []))),
    [proposals],
  );
  return { proposals, error: mine && !old ? error : undefined, off: !mine || old, change, again: () => askAgain(PROPOSALS) };
}
