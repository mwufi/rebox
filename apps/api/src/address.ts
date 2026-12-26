import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { AppEnv } from './app.js';
import type { Config } from './config.js';

/** Which of this server's own addresses the caller used; its first one when it is none of them. */
export const originOf = (c: Context, { origins }: Config): string => origins.find((o) => new URL(o).host === c.req.header('host')) ?? origins[0]!;

/** Behind our own proxy the last hop it recorded; anything before that is the caller's claim. */
export function callerAddress(c: Context<AppEnv>, trustProxy = false): string | null {
  const hop = trustProxy ? c.req.header('x-forwarded-for')?.split(',').pop()?.trim() : undefined;
  if (hop) return hop.slice(0, 64);
  // Tests call the app without a socket.
  const socket = (c.env as { incoming?: unknown } | undefined)?.incoming ? getConnInfo(c).remote.address : undefined;
  return socket?.replace(/^::ffff:(?=[\d.]+$)/, '') ?? null;
}
