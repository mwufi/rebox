/** The calls to a Rebox server (docs/PROTOCOL.md). The only file that talks to the network. */
import type { Entry, Kind, Visibility } from './plan.js';
import { VOCABULARY } from './vocabulary.js';

export const SOURCE = 'sessions';
const TRIES = 6;
const TIMEOUT_MS = 60_000;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
/** The server could not be reached, or asked us to come back later. Trying again may help. */
export class Unavailable extends Error {}

export interface Card {
  id: string;
  name: string;
  you: { id?: string; name?: string | null; graph_role?: string; can: { team?: boolean }; app?: { id: string; source: string | null; team: boolean } };
}

/** The address of a server, refusing one that would send the key in the open. */
export function serverUrl(address: string, insecure = false): string {
  const url = new URL(/^https?:\/\//i.test(address) ? address : `https://${address}`);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol === 'http:' && !local && !insecure) {
    throw new Error(`${url.origin} is not encrypted, so anyone on the way could read your key. Use https, or --insecure on a network you trust, such as a VPN`);
  }
  return url.origin;
}

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new Unavailable('stopped'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });

export class Api {
  constructor(
    readonly server: string,
    private readonly key: string,
    private readonly signal?: AbortSignal,
    /** The first wait after a failure; it doubles from there. */
    private readonly waitMs = 1000,
  ) {}

  card = () => this.call<Card>('GET', '/v0/server');
  declare = () => this.call<unknown>('POST', '/v0/vocabulary', VOCABULARY);
  newApp = (name: string, team: boolean) => this.call<{ id: string; key: string }>('POST', '/v0/me/apps', { name, source: SOURCE, team, reads: 'own' });
  sync = (visibility: Visibility, entries: readonly Entry[], remove: readonly { kind: Kind; key: string }[] = []) =>
    this.call<{ written: number; deleted: number }>('POST', '/v0/sync', {
      source: SOURCE,
      visibility,
      entries: entries.map(({ kind, key, fields, links }) => ({ kind, key, fields, links })),
      ...(remove.length ? { remove } : {}),
    });

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let wait = this.waitMs;
    for (let attempt = 1; ; attempt++) {
      let problem: string;
      let after = 0;
      try {
        const res = await fetch(this.server + path, {
          method,
          // Never follow a redirect: it would take the key along to another address.
          redirect: 'manual',
          headers: { authorization: `Bearer ${this.key}`, 'user-agent': 'rebox-client', ...(body ? { 'content-type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          signal: this.signal ? AbortSignal.any([this.signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
        });
        const text = await res.text();
        let json: unknown = null;
        try {
          json = JSON.parse(text);
        } catch {
          // Something in between answered, such as a proxy.
        }
        const answer = (typeof json === 'object' && json !== null ? json : {}) as Record<string, unknown>;
        if (res.ok && json !== null) return json as T;
        if (res.status !== 429 && res.status < 500) {
          const redirected = res.status >= 300 && res.status < 400 ? `the server moved to ${res.headers.get('location') ?? 'another address'}; connect to it there` : null;
          throw new ApiError(res.status, String(answer.error ?? ''), redirected ?? String(answer.message ?? answer.error ?? (res.ok ? 'this address is not a Rebox server' : `HTTP ${res.status}`)), answer);
        }
        problem = String(answer.message ?? `HTTP ${res.status}`);
        after = Number(res.headers.get('retry-after')) * 1000 || 0;
      } catch (err) {
        if (err instanceof ApiError) throw err;
        if (this.signal?.aborted) throw new Unavailable('stopped');
        const cause = (err as Error).cause;
        problem = cause instanceof Error && cause.message ? cause.message : (err as Error).message;
      }
      if (attempt === TRIES) throw new Unavailable(`${this.server} cannot be reached: ${problem}`);
      await pause(Math.min(Math.max(after, wait), 120_000), this.signal);
      wait *= 2;
    }
  }
}
