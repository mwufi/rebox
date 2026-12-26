/**
 * The door for assistants: MCP over HTTP at /mcp (CONTRACTS §23). Without a key it reads what a visitor
 * reads. A tool has no access of its own: it asks this same API as whoever the key stands for.
 */
import { createMcpHandler } from '@modelcontextprotocol/server';
import { Hono } from 'hono';
import type { AppEnv, RouteDeps } from '../app.js';
import { forbidden, unauthorized, type Principal } from '../auth.js';
import { badRequest } from '../errors.js';
import { graphServer, type Ask } from './tools.js';

export const MCP_PATH = '/mcp';
/** The same, but a visitor is asked to sign in, also on a public graph. */
export const MCP_SIGNED_IN_PATH = '/mcp/me';
export const MCP_PATHS = [MCP_PATH, MCP_SIGNED_IN_PATH];

/** A request to this app, from inside it. */
type Inside = (path: string, init: RequestInit, env: AppEnv['Bindings']) => Response | Promise<Response>;

export function mcpRoutes({ config, settings, vocab }: RouteDeps, inside: Inside) {
  const app = new Hono<AppEnv>();

  app.on(['GET', 'DELETE'], MCP_PATHS, (c) => c.json({ error: 'http', message: 'assistants connect to this address over MCP' }, 405, { allow: 'POST' }));

  app.on('POST', MCP_PATHS, async (c) => {
    const p = c.get('principal');
    if (!p.assistant && p.role !== 'anonymous') throw forbidden('connect an assistant with a key of its own, from Settings');
    if (!p.assistant && c.req.path === MCP_SIGNED_IN_PATH) throw unauthorized();
    const body = await c.req.json().catch(() => {
      throw badRequest('body must be JSON');
    });
    // One question a request, so that they are counted one by one (§52).
    if (Array.isArray(body)) throw badRequest('send one message at a time');
    const forwarded = c.req.header('x-forwarded-for');
    const ask: Ask = async (path, send, as) => {
      const res = await inside(
        path,
        {
          method: as ?? (send ? 'POST' : 'GET'),
          headers: { 'x-request-id': c.get('requestId'), ...(send ? { 'content-type': 'application/json' } : {}), ...(forwarded ? { 'x-forwarded-for': forwarded } : {}) },
          ...(send ? { body: JSON.stringify(send) } : {}),
        },
        { ...c.env, inside: p satisfies Principal },
      );
      const answer = (await res.json()) as { message?: string; details?: { message: string }[] };
      if (!res.ok) throw new Error([answer.message, ...(answer.details ?? []).map((d) => d.message)].join('; '));
      return answer;
    };
    const [graph, words] = await Promise.all([settings.get(), vocab.get()]);
    const handler = createMcpHandler(() => graphServer({ ask, graph, vocab: words, p, origin: config.origins[0], version: config.version }), {
      responseMode: 'auto',
      // Nothing here changes under an open connection, so there is nothing to wait for.
      maxSubscriptions: 0,
      logger: {},
    });
    return handler.fetch(c.req.raw, { parsedBody: body });
  });

  return app;
}
