import type { Stats } from '../api';
import { KINDS } from './format';
import { useApi, useAsync, type Async } from './hooks';
import { useKinds } from './session';

export function useStats(): Async<Stats> {
  const client = useApi();
  return useAsync('stats', (signal) => client.stats({ signal }));
}

/** The graph's kinds with how many entries each has, the biggest first. Kinds with none are left out, unless all are empty or `empty` asks for them. */
export function useKindCounts(empty = false): { kind: string; count: number | undefined }[] {
  const kinds = useKinds(KINDS);
  const { data } = useStats();
  const rows = kinds.map((kind) => ({ kind, count: data ? (data.entities[kind] ?? 0) : undefined }));
  const used = rows.filter((r) => r.count);
  return used.length ? (empty ? rows : used).sort((a, b) => b.count! - a.count!) : rows;
}
