import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, type FollowQuestion, type GraphQuestion, type Monitor } from '../api';
import { choices, makeQuestion } from './explore';
import { askAgain, updateCache, useApi, useAsync } from './hooks';
import { useSession } from './session';
import { GRAPH_VIEW, type View } from './views';

const MONITORS = 'monitors';
const EVERY = 60_000;

const polled = new Map<string, number>();
let timer: number | undefined;
const pollAll = () => {
  if (document.visibilityState !== 'hidden') for (const key of [...polled.keys()]) askAgain(key);
};

/** Asks again for an answer once a minute while the app is looked at: the live stream does not say what the server found. */
export function usePolled(key: string | null) {
  useEffect(() => {
    if (!key) return;
    if (!polled.size) {
      timer = window.setInterval(pollAll, EVERY);
      document.addEventListener('visibilitychange', pollAll);
    }
    polled.set(key, (polled.get(key) ?? 0) + 1);
    return () => {
      const left = polled.get(key)! - 1;
      if (left) polled.set(key, left);
      else polled.delete(key);
      if (polled.size) return;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', pollAll);
    };
  }, [key]);
}

/**
 * What the server follows for this person (CONTRACTS §29). After a failure nothing of the last answer
 * is given: it may say what they may no longer see. `off` = not here, or not for this reader.
 */
export function useFollowed() {
  const client = useApi();
  const { card, lens } = useSession();
  const mine = lens === 'me' && card?.you.role === 'user';
  const { data, error, loading } = useAsync(mine ? MONITORS : null, (signal) => client.monitors({ signal }).then((r) => r.monitors));
  const old = error instanceof ApiError && error.status === 404;
  usePolled(mine && !old ? MONITORS : null);
  const monitors = mine && !error ? data : undefined;
  const change = useCallback((next: (all: Monitor[]) => Monitor[]) => updateCache(MONITORS, next(monitors ?? [])), [monitors]);
  return { monitors, error: mine ? error : undefined, loading, off: !mine || old, change, again: () => askAgain(MONITORS) };
}

export const replaced = (m: Monitor) => (all: Monitor[]) => (all.some((x) => x.id === m.id) ? all.map((x) => (x.id === m.id ? m : x)) : [...all, m]);

/** "3", or "3+" when there may be more; empty when there is nothing to say. */
export function unreadText(monitors: Monitor[] = []): string {
  const n = monitors.reduce((sum, m) => sum + (m.unread ?? 0), 0);
  return n ? n.toLocaleString('en-US') + (monitors.some((m) => m.answer === 'partial') ? '+' : '') : '';
}

const FIXED = /^\d{4}-\d\d-\d\d/;
/** What the server would follow of a question, or why it cannot. The start date is left for the person to confirm. */
export function followable(q: GraphQuestion): { question: Omit<FollowQuestion, 'during'>; from: string; to?: string } | { why: string } {
  if (q.op !== 'monitor' || !('list' in q.network)) return { why: 'To follow changes while Rebox is closed, watch a saved list.' };
  if (q.event === 'updated') return { why: 'To follow changes while Rebox is closed, choose Ended or Started.' };
  const fixed = (d: string | null | undefined) => (d && FIXED.test(d) ? d.slice(0, 10) : undefined);
  if (q.during?.to && !fixed(q.during.to)) return { why: 'To follow changes while Rebox is closed, use a fixed end date.' };
  return {
    question: { op: 'monitor', network: { list: q.network.list }, predicate: q.predicate, event: q.event },
    from: fixed(q.during?.from) ?? new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10),
    to: fixed(q.during?.to),
  };
}

/** The monitor on the same list and change, whatever its dates; one with the same dates first. */
export function followedBy(q: GraphQuestion | undefined, monitors: Monitor[] = []): Monitor | undefined {
  if (q?.op !== 'monitor' || !('list' in q.network)) return;
  const { list } = q.network;
  const same = monitors.filter(({ question: m }) => m.network.list === list && m.predicate === q.predicate && m.event === q.event);
  return same.find((m) => m.question.during.from === q.during?.from) ?? same[0];
}

/** Refresh saved monitors one at a time while the app is visible. The open
 * monitor refreshes its own results. Keep only counts, never private facts. */
export function useMonitorCounts(views: View[], open?: View, monitors: Monitor[] = []) {
  const inInbox = useRef(monitors);
  inInbox.current = monitors;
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
      // The inbox counts what the server follows.
      if (followedBy(question, inInbox.current)?.state === 'active') {
        if (counts.delete(view)) set({ queue, counts: new Map(counts) });
        return;
      }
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
