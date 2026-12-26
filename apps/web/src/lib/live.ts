/** What changed in the graph since the page opened, for whoever is looking. */
import { useEffect, useRef } from 'react';
import type { Change, Client } from '../api';
import { useApi } from './hooks';

const EVERY = 4_000;
type Listener = (changes: Change[]) => void;

/** One reader for each client, however many parts of the page listen. */
const readers = new WeakMap<Client, Set<Listener>>();

function follow(client: Client, fn: Listener): () => void {
  const running = readers.get(client);
  const listeners = running ?? new Set<Listener>();
  listeners.add(fn);
  if (!running) {
    readers.set(client, listeners);
    let after: number | undefined;
    const read = async () => {
      if (listeners.size === 0) return void readers.delete(client);
      try {
        if (after === undefined) after = (await client.stats()).last_seq;
        else if (document.visibilityState !== 'hidden') {
          const { changes, next } = await client.changes({ after, limit: 1000 });
          after = next;
          if (changes.length) for (const l of [...listeners]) l(changes);
        }
      } catch {
        // The next turn asks again.
      }
      setTimeout(read, EVERY);
    };
    setTimeout(read, EVERY);
  }
  return () => void listeners.delete(fn);
}

/** Runs `fn` with what changed, a moment after it did. */
export function useLive(fn: (changes: Change[]) => void) {
  const client = useApi();
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => follow(client, (changes) => latest.current(changes)), [client]);
}
