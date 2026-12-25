import { useCallback, useEffect, useState } from 'react';
import type { Client } from '../../api';
import { useApi } from '../../lib/hooks';
import { sentence } from '../../lib/signin';

/** Reads something once, and again on `reload`, keeping what is shown while it does. */
export function useLoad<T>(read: (client: Client, signal?: AbortSignal) => Promise<T>) {
  const client = useApi();
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [fetcher] = useState(() => read);
  const reload = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setData(await fetcher(client, signal));
        setError(undefined);
      } catch (err) {
        if (!signal?.aborted) setError(sentence(err));
      }
    },
    [client, fetcher],
  );
  useEffect(() => {
    const ctl = new AbortController();
    void reload(ctl.signal);
    return () => ctl.abort();
  }, [reload]);
  return { data, error, setData, reload: () => reload() };
}
