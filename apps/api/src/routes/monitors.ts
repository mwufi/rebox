/** `/v0/me/monitors`: what the caller has the server watch for them (CONTRACTS §29). Nobody else can see or change it. */
import { Hono, type Context } from 'hono';
import type { AppEnv, RouteDeps } from '../app.js';
import { forbidden, requireRole } from '../auth.js';
import { badRequest } from '../errors.js';
import { addMonitor, listMonitors, markRead, monitorEvents, readMonitor, removeMonitor, setPaused, type MonitorDeps } from '../monitors.js';

export function monitorRoutes(given: RouteDeps & Required<Pick<MonitorDeps, 'log'>>) {
  const app = new Hono<AppEnv>();
  const deps: MonitorDeps = { db: given.db, vocab: given.vocab, log: given.log };
  const me = (c: Context<AppEnv>) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    if (p.asTeam) throw forbidden('your own monitors are out of sight while you see what your team sees');
    return p;
  };
  const json = (c: Context<AppEnv>): Promise<unknown> =>
    c.req.json().catch(() => {
      throw badRequest('body must be JSON');
    });

  app.get('/v0/me/monitors', async (c) => c.json({ monitors: await listMonitors(deps, me(c)) }));
  app.post('/v0/me/monitors', async (c) => {
    const { monitor, made } = await addMonitor(deps, me(c), await json(c));
    return c.json(monitor, made ? 201 : 200);
  });
  app.get('/v0/me/monitors/:id', async (c) => c.json(await readMonitor(deps, me(c), c.req.param('id'))));
  app.patch('/v0/me/monitors/:id', async (c) => c.json(await setPaused(deps, me(c), c.req.param('id'), await json(c))));
  app.delete('/v0/me/monitors/:id', async (c) => {
    await removeMonitor(deps, me(c), c.req.param('id'));
    return c.json({ deleted: 1 });
  });
  app.get('/v0/me/monitors/:id/events', async (c) =>
    c.json(await monitorEvents(deps, me(c), c.req.param('id'), { unread: c.req.query('unread'), limit: c.req.query('limit'), cursor: c.req.query('cursor') })));
  app.post('/v0/me/monitors/:id/read', async (c) => c.json(await markRead(deps, me(c), c.req.param('id'), await json(c))));
  return app;
}
