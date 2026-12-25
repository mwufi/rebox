/** Saved views: a table's filters, order and fields under a name, kept in this browser. */
import { useSyncExternalStore } from 'react';

export interface View {
  id: string;
  /** Key of the graph it belongs to. */
  server: string;
  kind: string;
  name: string;
  /** The table's address after `?`, without the view's own id. */
  params: string;
}

const STORE = 'rebox.views';
const listeners = new Set<() => void>();
let raw: string | null = null;
let views: View[] = [];

const isView = (v: unknown): v is View => ['id', 'server', 'kind', 'name', 'params'].every((k) => typeof (v as Record<string, unknown> | null)?.[k] === 'string');

export function readViews(): View[] {
  let now: string | null = null;
  try {
    now = localStorage.getItem(STORE);
  } catch {
    return views;
  }
  if (now === raw) return views;
  raw = now;
  try {
    const parsed = JSON.parse(now ?? '[]') as unknown;
    views = Array.isArray(parsed) ? parsed.filter(isView) : [];
  } catch {
    views = [];
  }
  return views;
}

function write(next: View[]) {
  try {
    localStorage.setItem(STORE, JSON.stringify(next));
  } catch {
    views = next;
  }
  listeners.forEach((l) => l());
}

/** Adds a view, or replaces the one with its id. */
export function saveView(view: View) {
  const all = readViews();
  write(all.some((v) => v.id === view.id) ? all.map((v) => (v.id === view.id ? view : v)) : [...all, view]);
}

export const deleteView = (id: string) => write(readViews().filter((v) => v.id !== id));

export const newViewId = () => Math.random().toString(36).slice(2, 10);

export const viewHref = (v: Pick<View, 'id' | 'kind' | 'params'>) => `/t/${v.kind}?${v.params}${v.params ? '&' : ''}view=${v.id}`;

function subscribe(changed: () => void) {
  listeners.add(changed);
  window.addEventListener('storage', changed);
  return () => {
    listeners.delete(changed);
    window.removeEventListener('storage', changed);
  };
}

export function useViews(server: string): View[] {
  const all = useSyncExternalStore(subscribe, readViews);
  return all.filter((v) => v.server === server);
}
