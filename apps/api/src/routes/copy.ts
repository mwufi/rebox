/**
 * The public graph in pages, for a server that keeps a copy (docs/PROTOCOL.md, "Copy").
 *   GET  /v0/copy?after=&limit=   every entry, in the order of ids
 *   POST /v0/copy {"ids"}         these entries as they are now
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { forbidden } from '../auth.js';
import { COPY_PAGE, readCopy } from '../copy.js';
import { parse } from '../crm/util.js';
import type { View } from '../db.js';
import { badRequest } from '../errors.js';

/** Whoever asks, this is what everyone can see. */
const PUBLIC: View = { visible: [], writable: [], allPublic: true };
const body = z.object({ ids: z.array(z.string().max(300)).min(1).max(COPY_PAGE) }).strict();

export function copyRoutes({ db, settings }: RouteDeps) {
  const app = new Hono<AppEnv>();
  const requireOpen = async () => {
    if ((await settings.get()).access === 'private') throw forbidden('this graph is for its members only, so it is not handed out as a copy');
  };

  app.get('/v0/copy', async (c) => {
    await requireOpen();
    const limit = Number(c.req.query('limit') || COPY_PAGE);
    if (!Number.isInteger(limit) || limit < 1 || limit > COPY_PAGE) throw badRequest(`limit must be 1 to ${COPY_PAGE}`);
    const { entries, next } = await db.withView(PUBLIC, (tx) => readCopy(tx, { after: c.req.query('after') ?? '', limit }));
    return c.json({ entries, next });
  });

  app.post('/v0/copy', async (c) => {
    await requireOpen();
    const { ids } = parse(body, await c.req.json().catch(() => null));
    const { entries, gone, rest } = await db.withView(PUBLIC, (tx) => readCopy(tx, { ids }));
    return c.json({ entries, gone, rest });
  });

  return app;
}
