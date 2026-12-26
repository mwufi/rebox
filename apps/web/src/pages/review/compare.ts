/** What a review compares: the entries it is about, side by side. */
import { useEffect, useState } from 'react';
import { isRedirect, type EntityRef, type EntityView, type Fact } from '../../api';
import { KEY_ATTRS } from '../../lib/facts';
import { valueText } from '../../lib/format';
import { useApi } from '../../lib/hooks';

export const SHOWN = [...KEY_ATTRS, 'x_handle', 'github', 'hn_user', 'wikidata', 'location'];

export const valuesOf = (view: EntityView | null | undefined, predicate: string) =>
  (view?.facts ?? []).filter((f: Fact) => f.predicate === predicate && !f.object).map((f) => valueText(f.value));

/** Each entry by id; null when it could not be read. */
export function useViews(entries: EntityRef[]): Record<string, EntityView | null> {
  const client = useApi();
  const [views, setViews] = useState<Record<string, EntityView | null>>({});
  useEffect(() => {
    const ctl = new AbortController();
    for (const c of entries)
      client
        .entity(c.id, { signal: ctl.signal })
        .then((r) => setViews((v) => ({ ...v, [c.id]: isRedirect(r) ? r.entity : r })))
        .catch(() => !ctl.signal.aborted && setViews((v) => ({ ...v, [c.id]: null })));
    return () => ctl.abort();
  }, [client, entries]);
  return views;
}
