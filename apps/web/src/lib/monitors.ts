import { useEffect, useMemo, useState } from 'react';
import { choices, makeQuestion } from './explore';
import { useApi, useAsync } from './hooks';
import { useSession } from './session';
import { GRAPH_VIEW, type View } from './views';

/** Refresh saved monitors one at a time while the app is visible. The open
 * monitor refreshes its own results. Keep only counts, never private facts. */
export function useMonitorCounts(views: View[], open?: View) {
  const client = useApi();
  const { card, lens } = useSession();
  const watching = useMemo(
    () => views.filter((v) => v !== open && v.kind === GRAPH_VIEW && !v.shared && new URLSearchParams(v.params).get('op') === 'monitor'),
    [views, open],
  );
  const enabled = watching.length > 0 && lens === 'me' && !!card;
  const { data } = useAsync(enabled ? 'predicates' : null, (signal) => client.predicates({ signal }));
  const queue = useMemo(
    () => (enabled && data && card ? { vocabulary: choices(data, card.kinds), watching, client } : null),
    [enabled, data, card, watching, client],
  );
  const [state, set] = useState<{ queue: typeof queue; counts: Map<View, string> }>();
  useEffect(() => {
    if (!queue) return;
    const ctl = new AbortController();
    const counts = new Map<View, string>();
    let i = 0;
    let pending = false;
    const poll = async () => {
      if (pending || document.visibilityState === 'hidden') return;
      const view = queue.watching[i++ % queue.watching.length]!;
      const { question } = makeQuestion(Object.fromEntries(new URLSearchParams(view.params)), queue.vocabulary);
      if (question?.op !== 'monitor') return;
      pending = true;
      try {
        const answer = await queue.client.graph(question, { signal: ctl.signal });
        const n = answer.results.length;
        if (n) counts.set(view, String(n) + (answer.truncated ? '+' : ''));
        else counts.delete(view);
      } catch {
        counts.delete(view);
      } finally {
        pending = false;
        if (!ctl.signal.aborted) set({ queue, counts: new Map(counts) });
      }
    };
    void poll();
    const timer = window.setInterval(poll, Math.max(5000, 60_000 / queue.watching.length));
    document.addEventListener('visibilitychange', poll);
    return () => {
      ctl.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [queue]);
  return state?.queue === queue ? state.counts : undefined;
}
