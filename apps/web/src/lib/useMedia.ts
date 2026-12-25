import { useSyncExternalStore } from 'react';

const query = (q: string) => (typeof window.matchMedia === 'function' ? window.matchMedia(q) : null);

export function useMedia(q: string): boolean {
  return useSyncExternalStore(
    (changed) => {
      const m = query(q);
      m?.addEventListener('change', changed);
      return () => m?.removeEventListener('change', changed);
    },
    () => query(q)?.matches ?? false,
  );
}

/** Narrow enough that the sidebar becomes a drawer and tables become lists. */
export const usePhone = () => useMedia('(max-width: 860px)');
