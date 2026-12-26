/** `/v0/connections`: what the caller connected from outside (CONTRACTS §24). Nobody else can see or change it. */
import { Hono, type Context } from 'hono';
import type { AppEnv, RouteDeps } from '../app.js';
import { forbidden } from '../auth.js';
import { badRequest } from '../errors.js';
import { identityOf } from '../identity.js';
import { addConnection, addPeople, listConnections, missingPeople, removeConnection, syncConnection, updateConnection, type ConnectDeps } from './connections.js';

export const connectDeps = ({ config, db, vocab, writer }: Pick<RouteDeps, 'config' | 'db' | 'vocab' | 'writer'>): ConnectDeps => ({
  db,
  vocab,
  writer,
  identity: identityOf(db),
  local: config.env === 'dev',
});

export function connectRoutes(given: RouteDeps) {
  const app = new Hono<AppEnv>();
  const deps = connectDeps(given);
  const me = (c: Context<AppEnv>) => {
    const p = c.get('principal');
    if (p.asTeam) throw forbidden('your own calendar is out of sight while you see what your team sees');
    return p;
  };
  const json = (c: Context<AppEnv>): Promise<unknown> =>
    c.req.json().catch(() => {
      throw badRequest('body must be JSON');
    });
  app.get('/v0/connections', async (c) => c.json({ connections: await listConnections(deps, me(c)) }));
  app.post('/v0/connections', async (c) => c.json(await addConnection(deps, me(c), await json(c)), 201));
  app.patch('/v0/connections/:id', async (c) => c.json(await updateConnection(deps, me(c), c.req.param('id'), await json(c))));
  app.delete('/v0/connections/:id', async (c) => {
    await removeConnection(deps, me(c), c.req.param('id'));
    return c.json({ deleted: 1 });
  });
  app.post('/v0/connections/:id/sync', async (c) => c.json(await syncConnection(deps, me(c), c.req.param('id'))));
  app.get('/v0/connections/:id/people', async (c) => c.json({ people: await missingPeople(deps, me(c), c.req.param('id')) }));
  app.post('/v0/connections/:id/people', async (c) => c.json(await addPeople(deps, me(c), c.req.param('id'), await json(c))));
  return app;
}
