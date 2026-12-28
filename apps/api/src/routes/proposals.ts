/**
 * `/v0/me/proposals`: what assistants propose to the caller, and what the caller makes of it (CONTRACTS §30).
 *   GET  /v0/me/proposals               the ones that wait; `status` for others
 *   POST /v0/me/proposals               an assistant proposes a set of changes (reached through /mcp only)
 *   GET  /v0/me/proposals/:id
 *   POST /v0/me/proposals/:id/approve   all of it, or some of its changes
 *   POST /v0/me/proposals/:id/decline   the same
 *   POST /v0/me/proposals/:id/withdraw  the assistant takes it back
 */
import { Hono, type Context } from 'hono';
import type { AppEnv, RouteDeps } from '../app.js';
import { requireRole } from '../auth.js';
import { badRequest } from '../errors.js';
import { identityOf } from '../identity.js';
import { approve, decline, listProposals, propose, readProposal, withdrawProposal, type ProposalDeps } from '../proposals.js';

export function proposalRoutes(given: RouteDeps) {
  const app = new Hono<AppEnv>();
  const deps: ProposalDeps = { ...given, identity: identityOf(given.db) };
  const me = (c: Context<AppEnv>) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    return p;
  };
  const json = (c: Context<AppEnv>): Promise<unknown> =>
    c.req.json().catch(() => {
      throw badRequest('body must be JSON');
    });

  app.get('/v0/me/proposals', async (c) => {
    const p = me(c);
    const before = c.req.query('before') || null;
    if (before && !/^\d{1,18}$/.test(before)) throw badRequest('before: not a cursor from this list');
    const limit = Number(c.req.query('limit') || 50);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw badRequest('limit must be 1 to 100');
    return c.json(await listProposals(deps, p, { status: c.req.query('status') || 'open', before, limit }));
  });
  app.post('/v0/me/proposals', async (c) => c.json(await propose(deps, me(c), await json(c)), 201));
  app.get('/v0/me/proposals/:id', async (c) => c.json(await readProposal(deps, me(c), c.req.param('id'))));
  app.post('/v0/me/proposals/:id/approve', async (c) => c.json(await approve(deps, me(c), c.req.param('id'), await json(c))));
  app.post('/v0/me/proposals/:id/decline', async (c) => c.json(await decline(deps, me(c), c.req.param('id'), await json(c))));
  app.post('/v0/me/proposals/:id/withdraw', async (c) => c.json(await withdrawProposal(deps, me(c), c.req.param('id'))));
  return app;
}
