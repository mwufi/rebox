/** The space a page works in: its settings, shared by everything on screen, and the way to change them. */
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Client } from '../api';
import { useApi } from '../lib/hooks';
import { clearTableCache } from '../lib/kindTable';
import { useSession } from '../lib/session';
import { toast } from '../ui';
import { crmClient, type CrmClient, type Field, type Person, type Settings, type SpaceId } from './client';

interface Stored {
  settings?: Settings;
  error?: Error;
}

/** Settings of one space on one server. */
class SettingsStore {
  state: Stored = {};
  private waiting: Promise<void> | null = null;
  private listeners = new Set<() => void>();

  constructor(readonly crm: CrmClient) {}

  subscribe = (listener: () => void) => {
    if (this.listeners.size === 0) changes.settled.add(this.load);
    this.listeners.add(listener);
    if (!this.state.settings && !this.waiting) void this.load();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) changes.settled.delete(this.load);
    };
  };

  load = (): Promise<void> => {
    this.waiting = this.crm
      .settings()
      .then(
        (settings) => this.set({ settings }),
        (error: Error) => this.set({ settings: this.state.settings, error }),
      )
      .finally(() => (this.waiting = null));
    return this.waiting;
  };

  private set(state: Stored) {
    this.state = state;
    this.listeners.forEach((l) => l());
  }
}

const stores = new WeakMap<Client, Partial<Record<SpaceId, SettingsStore>>>();

function storeOf(client: Client, space: SpaceId): SettingsStore {
  const mine = stores.get(client) ?? {};
  stores.set(client, mine);
  return (mine[space] ??= new SettingsStore(crmClient(client, space)));
}

export interface Space extends Partial<Settings> {
  id: SpaceId;
  crm: CrmClient;
  error?: Error;
}

const never = () => () => {};

/** `on: false` for a space the person may not have: nothing is asked for. */
export function useSpace(id: SpaceId, on = true): Space {
  const client = useApi();
  const store = storeOf(client, id);
  const state = useSyncExternalStore(on ? store.subscribe : never, () => store.state);
  return useMemo(() => ({ ...state.settings, id, crm: store.crm, error: state.error }), [state, store, id]);
}

export type ReadySpace = Settings & Pick<Space, 'id' | 'crm'>;
export const ready = (s: Space): s is Space & ReadySpace => s.pipelines !== undefined;

const SpaceContext = createContext<ReadySpace | null>(null);
export const SpaceProvider = ({ space, children }: { space: ReadySpace; children: ReactNode }) => <SpaceContext.Provider value={space}>{children}</SpaceContext.Provider>;

export function useCrm(): ReadySpace {
  const space = useContext(SpaceContext);
  if (!space) throw new Error('useCrm needs a SpaceProvider');
  return space;
}

/** The spaces this person has here: none when signed out, or signed in as a bot. */
export function useSpaces(): SpaceId[] {
  const { card } = useSession();
  const you = card?.you;
  if (you?.role !== 'user' || !you.can) return [];
  // Seen with the team's eyes, one's own space is not there (lib/see.ts).
  const own: SpaceId[] = you.seeing ? [] : ['me'];
  return you.can.team ? ['team', ...own] : own;
}

export const useMe = () => useSession().card?.you.id ?? '';

export const SPACE_NAME: Record<SpaceId, string> = { team: 'Team', me: 'Only me' };
export const spacePath = (space: SpaceId, path = '') => `/crm/${space}${path}`;

export const personName = (p: Person | undefined, id: string) => p?.name || p?.id || id;

export function usePeople(): { people: Person[]; nameOf: (id: string) => string; find: (id: string) => Person } {
  const { people, former_people } = useCrm();
  return useMemo(() => {
    const all = new Map([...people, ...former_people].map((p) => [p.id, p]));
    const find = (id: string) => all.get(id) ?? { id, name: null, avatar: null };
    return { people, find, nameOf: (id: string) => personName(all.get(id), id) };
  }, [people, former_people]);
}

export const fieldsOf = (space: Pick<Settings, 'fields'>, of: { kind: string } | { pipeline: string }): Field[] =>
  space.fields.filter((f) => ('kind' in of ? f.kind === of.kind : f.pipeline_id === of.pipeline));

/**
 * Changes under way. Whatever is on screen loads again when the last one ends, and an answer that set
 * out before a change began is dropped, so it cannot undo what the person just did.
 */
const changes = { started: 0, pending: 0, settled: new Set<() => void>() };

/** Makes a change and says so when it fails. The result, or undefined when it failed. */
export async function attempt<T>(change: () => Promise<T>): Promise<T | undefined> {
  changes.started++;
  changes.pending++;
  try {
    return await change();
  } catch (e) {
    toast((e as Error).message, { tone: 'error' });
    return undefined;
  } finally {
    changes.pending--;
    clearTableCache();
    if (changes.pending === 0) changes.settled.forEach((reload) => reload());
  }
}

export interface Loaded<T> {
  data: T | undefined;
  error: Error | undefined;
  /** Shows a change before the server has confirmed it. */
  setData: (change: (data: T) => T) => void;
}

/** Data that stays current: loaded when `key` changes, after every change, and when the window gets focus. */
export function useLoaded<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>): Loaded<T> {
  const [state, setState] = useState<{ key: string | null; data?: T; error?: Error }>({ key });
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    if (key === null) return;
    let ctl = new AbortController();
    const run = async () => {
      ctl.abort();
      const { signal } = (ctl = new AbortController());
      const before = changes.started;
      const current = () => !signal.aborted && before === changes.started;
      try {
        const data = await loadRef.current(signal);
        if (current()) setState({ key, data });
      } catch (error) {
        if (current()) setState((s) => ({ key, data: s.key === key ? s.data : undefined, error: error as Error }));
      }
    };
    void run();
    changes.settled.add(run);
    window.addEventListener('focus', run);
    return () => {
      ctl.abort();
      changes.settled.delete(run);
      window.removeEventListener('focus', run);
    };
  }, [key]);
  const now = state.key === key ? state : undefined;
  return {
    data: now?.data,
    error: now?.error,
    setData: (change) => setState((s) => (s.data === undefined ? s : { ...s, data: change(s.data) })),
  };
}
