/**
 * How often one person, bot or address may ask (CONTRACTS §52). Counted in memory, per API
 * process: a bucket that holds a minute's worth of requests and refills evenly.
 */
import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { AppEnv } from './app.js';
import type { Principal } from './auth.js';
import type { LimitConfig } from './config.js';

/** Requests a minute. Plain page reads are cheap and not limited. */
const PER_MINUTE = {
  /** The two reads that can scan the whole graph. */
  search: { visitor: 120, signedIn: 300 },
  write: { visitor: 60, signedIn: 300 },
  /** Starting a sign-in, using a link, claiming the server. */
  signIn: { visitor: 30, signedIn: 30 },
};
type Kind = keyof typeof PER_MINUTE;

const SEARCH = new Set(['GET /v0/search', 'POST /v0/query']);

function kindOf(method: string, path: string): Kind | null {
  if (path === '/v0/setup' || path.startsWith('/v0/auth/')) return 'signIn';
  if (SEARCH.has(`${method} ${path}`)) return 'search';
  return method === 'GET' || method === 'HEAD' || method === 'OPTIONS' ? null : 'write';
}

/** Behind our own proxy the last hop it recorded; anything before that is the caller's claim. */
function address(c: Context<AppEnv>, trustProxy: boolean): string {
  const hop = trustProxy ? c.req.header('x-forwarded-for')?.split(',').pop()?.trim() : undefined;
  // Tests call the app without a socket.
  const socket = (c.env as { incoming?: unknown } | undefined)?.incoming ? getConnInfo(c).remote.address : undefined;
  const ip = hop || socket || 'unknown';
  // One IPv6 customer gets a /64, so count that as one address.
  return ip.includes(':') && !ip.includes('.') ? ip.split(':').slice(0, 4).join(':') : ip;
}

export interface Limiter {
  /** Seconds to wait, or 0 when the request may go ahead. */
  check(c: Context<AppEnv>, p: Principal): number;
}

export function createLimiter(config: LimitConfig, now: () => number = Date.now): Limiter {
  const buckets = new Map<string, { left: number; at: number }>();
  let pruned = now();

  function take(key: string, perMinute: number): number {
    const t = now();
    if (t - pruned > 60_000) {
      // After a quiet minute a bucket is full again, which is the same as having none.
      for (const [k, b] of buckets) if (t - b.at > 60_000) buckets.delete(k);
      pruned = t;
    }
    const b = buckets.get(key) ?? { left: perMinute, at: t };
    b.left = Math.min(perMinute, b.left + ((t - b.at) * perMinute) / 60_000);
    b.at = t;
    buckets.set(key, b);
    if (b.left < 1) return Math.max(1, Math.ceil(((1 - b.left) * 60) / perMinute));
    b.left -= 1;
    return 0;
  }

  return {
    check(c, p) {
      const kind = kindOf(c.req.method, c.req.path);
      // The operator's own two tokens are not limited: the bots and ./rebox use them.
      if (!kind || p.role === 'admin' || p.role === 'ingest') return 0;
      const who = kind === 'signIn' || p.role === 'anonymous' ? null : (p.workerId ?? p.viewer);
      const limits = PER_MINUTE[kind];
      return who ? take(`${kind}:${p.role}:${who}`, limits.signedIn) : take(`${kind}:${address(c, config.trustProxy)}`, limits.visitor);
    },
  };
}
