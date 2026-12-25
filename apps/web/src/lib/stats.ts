import type { Stats } from '../api';
import { KINDS } from './format';
import { useApi, useAsync, type Async } from './hooks';
import { useKinds } from './session';

export function useStats(): Async<Stats> {
  const client = useApi();
  return useAsync('stats', (signal) => client.stats({ signal }));
}

/** The graph's kinds with how many entries each has, the biggest first. */
export function useKindCounts(): { kind: string; count: number | undefined }[] {
  const kinds = useKinds(KINDS);
  const { data } = useStats();
  const rows = kinds.map((kind) => ({ kind, count: data ? (data.entities[kind] ?? 0) : undefined }));
  return data ? rows.filter((r) => r.count).sort((a, b) => b.count! - a.count!) : rows;
}
