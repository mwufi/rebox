/**
 * Following a public graph (CONTRACTS §28).
 *   GET    /v0/upstreams      the graphs this one keeps a copy of
 *   POST   /v0/upstreams      an owner: follow the graph at an address
 *   DELETE /v0/upstreams/:id  an owner: stop, and take the copy out
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Deps, RouteDeps } from '../app.js';
import { can, requireCan } from '../auth.js';
import { parse } from '../crm/util.js';
import { identityOf } from '../identity.js';
import { addUpstream, endUpstream, listUpstreams, present, type UpstreamDeps, type UpstreamRow } from '../upstream/upstreams.js';
import type { Principal } from '../auth.js';

export const upstreamDeps = (deps: Pick<Deps, 'config' | 'db' | 'vocab'>): UpstreamDeps => ({ db: deps.db, vocab: deps.vocab, identity: identityOf(deps.db), local: deps.config.env === 'dev' });

const addBody = z.object({ address: z.string().trim().min(1).max(300) }).strict();

export function upstreamRoutes(deps: RouteDeps) {
  const { audit, db } = deps;
  const up = upstreamDeps(deps);
  const app = new Hono<AppEnv>();
  const json = (c: { req: { json(): Promise<unknown> } }) => c.req.json().catch(() => null);
  const show = (p: Principal, u: UpstreamRow) => ({ ...present(u), ...(can(p, 'closed').manage ? { error: u.error, skipped: u.skipped } : {}) });

  app.get('/v0/upstreams', async (c) => c.json({ upstreams: (await listUpstreams(db)).map((u) => show(c.get('principal'), u)) }));

  app.post('/v0/upstreams', async (c) => {
    const p = c.get('principal');
    requireCan(p, 'manage');
    const { address } = parse(addBody, await json(c));
    const u = await addUpstream(up, p, address, (tx, u) => audit.record(tx, c, { action: 'upstream.added', target: u.id, detail: { name: u.name, address: u.address } }));
    return c.json(show(p, u), 201);
  });

  app.delete('/v0/upstreams/:id', async (c) => {
    requireCan(c.get('principal'), 'manage');
    const id = c.req.param('id');
    await endUpstream(db, id, (tx, u) => audit.record(tx, c, { action: 'upstream.removed', target: u.id, detail: { name: u.name, address: u.address } }));
    return c.json({ id });
  });

  return app;
}
