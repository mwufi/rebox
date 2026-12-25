/** The graph's own settings (CONTRACTS §17): the owner's choices over the server's environment. */
import type { Config } from './config.js';
import { NO_VIEW, type Db } from './db.js';

export type Writes = 'open' | 'reviewed' | 'closed';

export interface Settings {
  name: string;
  description: string | null;
  licence: string | null;
  contact: string | null;
  access: 'public' | 'private';
  /** REBOX_ACCESS=private: the server stays private whatever the owner sets. */
  access_locked: boolean;
  writes: Writes;
}

export interface SettingsCache {
  get(): Promise<Settings>;
  invalidate(): void;
}

/** Another API instance sees a change after at most this long. */
const TTL_MS = 2_000;

type Row = Pick<Settings, 'description' | 'licence' | 'contact' | 'writes'> & { name: string | null; access: 'public' | 'private' | null };

export function createSettings(db: Db, config: Config): SettingsCache {
  let cache: { at: number; value: Promise<Settings> } | null = null;

  async function load(): Promise<Settings> {
    const [row] = await db.withView(NO_VIEW, (tx) => tx<Row[]>`select name, description, licence, contact, access, writes from graph_setting`);
    const locked = config.access === 'private';
    return {
      name: row!.name ?? config.name,
      description: row!.description ?? config.description,
      licence: row!.licence,
      contact: row!.contact,
      access: locked ? 'private' : (row!.access ?? 'public'),
      access_locked: locked,
      writes: row!.writes,
    };
  }

  return {
    get() {
      if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
      const entry = { at: Date.now(), value: load() };
      cache = entry;
      entry.value.catch(() => {
        if (cache === entry) cache = null;
      });
      return entry.value;
    },
    invalidate() {
      cache = null;
    },
  };
}
