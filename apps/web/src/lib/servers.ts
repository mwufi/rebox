/**
 * The Rebox servers this explorer knows (CONTRACTS §15). The server that serves the explorer is
 * "home" and lives at /; any other server is browsed under /s/<host>/, so a link carries its server.
 */

export interface ServerEntry {
  key: string;
  url: string;
  /** The server's permanent id (`rbxs_…` on its card), which stays the same when its address changes. */
  id?: string;
  /** Addresses this server was saved under before it moved. */
  was?: string[];
  name?: string;
  /** From its card: whether it lets anyone read it. */
  access?: 'public' | 'private';
  /** Also kept in the person's account on the home server (lib/follow.ts). */
  synced?: boolean;
  token?: string;
  /** The public key the server proved when its token was first used (lib/trust.ts). */
  pin?: string;
}

export const HOME = '@home';
const STORE = 'rebox.servers';
const KEY_RE = /^[a-z0-9.-]+(:\d{1,5})?$/;
const LOCAL_RE = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.localhost)(:\d+)?$/;

export const isKey = (key: string) => KEY_RE.test(key);

/** The origin a key stands for: plain http only for a server on this machine. */
export const urlOfKey = (key: string) => `${LOCAL_RE.test(key) ? 'http' : 'https'}://${key}`;

/** Parses what a person typed into {key, url}; null when it is not a server address. */
export function parseServerUrl(input: string, homeOrigin: string): { key: string; url: string } | null {
  const text = input.trim();
  if (!text) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : urlOfKey(text.replace(/\/.*$/, ''));
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.origin === homeOrigin) return { key: HOME, url: '' };
  return isKey(u.host) ? { key: u.host, url: u.origin } : null;
}

export function readServers(): ServerEntry[] {
  let saved: ServerEntry[] = [];
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) ?? '[]') as unknown;
    if (Array.isArray(raw)) {
      saved = raw.filter(
        (e): e is ServerEntry => typeof e?.key === 'string' && typeof e?.url === 'string' && (e.key === HOME || isKey(e.key)),
      );
    }
  } catch {
    saved = [];
  }
  const home = saved.find((e) => e.key === HOME) ?? { key: HOME, url: '' };
  return [{ ...home, url: '' }, ...saved.filter((e) => e.key !== HOME)];
}

function writeServers(list: ServerEntry[]) {
  try {
    localStorage.setItem(STORE, JSON.stringify(list));
  } catch {
    // storage unavailable: the list lasts for this page view
  }
}

/** Adds a server or updates the one with the same key; `token: undefined` forgets its token. */
export function saveServer(entry: ServerEntry): ServerEntry[] {
  const list = readServers();
  const i = list.findIndex((e) => e.key === entry.key);
  const clean: ServerEntry = { key: entry.key, url: entry.key === HOME ? '' : entry.url };
  if (entry.id) clean.id = entry.id;
  if (entry.was?.length) clean.was = entry.was.filter((k) => k !== entry.key);
  if (entry.name) clean.name = entry.name;
  if (entry.access) clean.access = entry.access;
  if (entry.synced) clean.synced = true;
  if (entry.token) clean.token = entry.token;
  if (entry.token && entry.pin) clean.pin = entry.pin;
  if (i >= 0) list[i] = clean;
  else list.push(clean);
  const next = list.map((e) => (e !== clean && e.was?.includes(clean.key) ? { ...e, was: e.was.filter((k) => k !== clean.key) } : e));
  writeServers(next);
  return next;
}

export function pinServer(key: string, pin: string) {
  const list = readServers();
  const entry = list.find((e) => e.key === key);
  if (!entry?.token) return;
  entry.pin = pin;
  writeServers(list);
}

/**
 * Re-points a saved server at its new address, keeping its name, token and pin. An entry already
 * saved at the new address keeps its own sign-in.
 */
export function moveServer(from: string, to: { key: string; url: string }, pin?: string): ServerEntry {
  const list = readServers();
  const old = list.find((e) => e.key === from);
  const there = list.find((e) => e.key === to.key);
  const moved: ServerEntry = { ...old, key: to.key, url: to.url };
  if (from !== HOME) moved.was = [...new Set([...(old?.was ?? []), ...(there?.was ?? []), from])].filter((k) => k !== to.key);
  if (!moved.id && there?.id) moved.id = there.id;
  if (there?.token) {
    moved.token = there.token;
    moved.pin = there.pin;
  } else if (moved.token && pin) {
    moved.pin = pin;
  }
  const rest = list.filter((e) => e.key !== to.key);
  const at = rest.findIndex((e) => e.key === from);
  if (at >= 0) rest[at] = moved;
  else rest.push(moved);
  writeServers(rest);
  return moved;
}

export function removeServer(key: string): ServerEntry[] {
  const list = readServers().filter((e) => e.key === HOME || e.key !== key);
  writeServers(list);
  return list;
}

export interface Located {
  key: string;
  /** Router basename: '' at home, '/s/<host>' elsewhere. */
  basename: string;
}

/** Which server a page path belongs to. */
export function locate(pathname: string): Located {
  const m = /^\/s\/([^/]+)(?:\/|$)/.exec(pathname);
  const key = m ? decodeURIComponent(m[1]!).toLowerCase() : '';
  return m && isKey(key) ? { key, basename: `/s/${key}` } : { key: HOME, basename: '' };
}

/** The address of a page on a server, for a full page load. */
export const serverHref = (key: string, path = '/') => (key === HOME ? path : `/s/${key}${path}`);

/** The saved server that used to live at `key`, if the browser followed it to a new address. */
export const successorOf = (key: string, list: ServerEntry[] = readServers()) =>
  list.some((e) => e.key === key) ? undefined : list.find((e) => e.key !== HOME && e.was?.includes(key));

/** The saved server a list item points at: by permanent id first, then by its address now or before a move. */
export function serverOfItem(at: { serverId?: string; key?: string }, list: ServerEntry[]): string | undefined {
  const byId = at.serverId ? list.find((e) => e.id === at.serverId) : undefined;
  if (byId) return byId.key;
  if (!at.key) return undefined;
  return successorOf(at.key, list)?.key ?? at.key;
}

/** The entry for a located key: the saved one, or a fresh one for a server first met through a link. */
export function entryFor(key: string, list: ServerEntry[] = readServers()): ServerEntry {
  return list.find((e) => e.key === key) ?? { key, url: key === HOME ? '' : urlOfKey(key) };
}

export const hostLabel = (e: ServerEntry, homeHost: string) => (e.key === HOME ? homeHost : e.key);

/** The admin token (Review page) is kept per server, so it is never sent to another one. */
export const adminTokenKey = (key: string) => (key === HOME ? 'rebox.adminToken' : `rebox.adminToken:${key}`);
