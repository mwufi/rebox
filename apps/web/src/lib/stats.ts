import type { Stats } from '../api';
import { KINDS } from './format';
import { useApi, useAsync, type Async } from './hooks';
import { useKinds, useSession } from './session';

export function useStats(): Async<Stats> {
  const client = useApi();
  return useAsync('stats', (signal) => client.stats({ signal }));
}

/** The graph's kinds with how many entries each has, the biggest first. Empty ones are left out, except those somebody named here. */
export function useKindCounts(): { kind: string; count: number | undefined }[] {
  const kinds = useKinds(KINDS);
  const named = useSession().card?.kind_names;
  const { data } = useStats();
  const rows = kinds.map((kind) => ({ kind, count: data ? (data.entities[kind] ?? 0) : undefined }));
  if (!rows.some((r) => r.count)) return rows;
  return rows.filter((r) => r.count || named?.[r.kind]).sort((a, b) => b.count! - a.count!);
}
