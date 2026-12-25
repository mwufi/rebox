import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { AppEnv } from './app.js';

/** Behind our own proxy the last hop it recorded; anything before that is the caller's claim. */
export function callerAddress(c: Context<AppEnv>, trustProxy = false): string | null {
  const hop = trustProxy ? c.req.header('x-forwarded-for')?.split(',').pop()?.trim() : undefined;
  if (hop) return hop.slice(0, 64);
  // Tests call the app without a socket.
  const socket = (c.env as { incoming?: unknown } | undefined)?.incoming ? getConnInfo(c).remote.address : undefined;
  return socket?.replace(/^::ffff:(?=[\d.]+$)/, '') ?? null;
}
