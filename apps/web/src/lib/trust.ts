/**
 * Whether a saved token may be sent to a server (CONTRACTS §15). The first time a server proves
 * its key the explorer pins it; after that the token goes only to whoever proves the same key at
 * that address, so a different server answering there never receives it.
 */
import { HOME, moveServer, parseServerUrl, pinServer, type ServerEntry } from './servers';

/** 'unverified' = the server gives no proof and none was ever pinned (a server from before identities). */
export type Trust = 'ok' | 'unverified' | 'changed';

const bytes = (b64url: string) => Uint8Array.from(atob(b64url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const hex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');

/** The key whoever answers at `origin` proves it holds for that address, or null without a valid proof. */
export async function proveServer(origin: string): Promise<string | null> {
  const nonce = hex(16);
  try {
    const res = await fetch(`${origin}/v0/server/proof?nonce=${nonce}&origin=${encodeURIComponent(origin)}`, { headers: { accept: 'application/json' } });
    if (!res.ok) return null;
    const body = (await res.json()) as { key?: unknown; signature?: unknown } | null;
    if (typeof body?.key !== 'string' || typeof body.signature !== 'string') return null;
    const key = await crypto.subtle.importKey('spki', bytes(body.key), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const signed = new TextEncoder().encode(`rebox-proof-v1\n${nonce}\n${origin}`);
    return (await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, bytes(body.signature), signed)) ? body.key : null;
  } catch {
    return null;
  }
}

const checked = new Map<string, Promise<Trust>>();
export const clearTrust = () => checked.clear();

async function decide(entry: ServerEntry): Promise<Trust> {
  const proven = await proveServer(entry.url);
  if (entry.pin) return proven === entry.pin ? 'ok' : 'changed';
  if (!proven) return 'unverified';
  pinServer(entry.key, proven);
  return 'ok';
}

/** Checked once per page load. The home server served this page, so it has nothing to prove. */
export function checkServer(entry: ServerEntry): Promise<Trust> {
  if (entry.key === HOME || !entry.token) return Promise.resolve('ok');
  const id = `${entry.key}\n${entry.token}`;
  let result = checked.get(id);
  if (!result) {
    result = decide(entry);
    checked.set(id, result);
  }
  return result;
}

const MOVED = 'rebox.moved';
export interface Move {
  from: string;
  to: string;
  name?: string;
}

/** The move that brought the browser to this page, kept until it is dismissed. */
export function lastMove(): Move | null {
  try {
    const m = JSON.parse(sessionStorage.getItem(MOVED) ?? 'null') as Move | null;
    return typeof m?.from === 'string' && typeof m.to === 'string' ? m : null;
  } catch {
    return null;
  }
}

export function noteMove(move: Move) {
  try {
    sessionStorage.setItem(MOVED, JSON.stringify(move));
  } catch {
    // the move still happened; only the notice is lost
  }
}

export function dismissMove() {
  try {
    sessionStorage.removeItem(MOVED);
  } catch {
    // nothing to forget
  }
}

/**
 * Follows a card's `moved_to`: the saved entry is re-pointed only when the new address proves a
 * key, and for a pinned server the same key. Returns the entry at its new address, or null.
 */
export async function followMove(entry: ServerEntry, movedTo: string | undefined, homeOrigin: string): Promise<ServerEntry | null> {
  const to = movedTo ? parseServerUrl(movedTo, homeOrigin) : null;
  if (!to || to.key === HOME || entry.key === HOME || to.key === entry.key || lastMove()?.from === to.key) return null;
  const proven = await proveServer(to.url);
  if (!proven || (entry.pin && proven !== entry.pin)) return null;
  const moved = moveServer(entry.key, to, proven);
  noteMove({ from: entry.key, to: to.key, name: moved.name });
  return moved;
}
