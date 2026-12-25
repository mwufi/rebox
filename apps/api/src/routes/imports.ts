/**
 * Importing a CSV into the public graph (CONTRACTS §22), for editors and up.
 *   POST /v0/imports/preview     what each row would do; writes nothing
 *   POST /v0/imports/:id/rows    writes one batch; POST /v0/edits/:id/undo takes the import back
 */
import { Hono, type Context } from 'hono';
import type { AppEnv, RouteDeps } from '../app.js';
import { requireCan, requireRole } from '../auth.js';
import { parse } from '../crm/util.js';
import { badRequest } from '../errors.js';
import { importGraphRows, importId, previewGraphImport, PUBLIC_VIEW } from '../graph-import.js';

export function importRoutes({ db, vocab, writer }: RouteDeps) {
  const app = new Hono<AppEnv>();
  /** Not members, even where they may publish: a file is too much at once for the stewards to watch. */
  function editor(c: Context<AppEnv>): string {
    const p = c.get('principal');
    requireRole(p, 'user');
    requireCan(p, 'team');
    return p.viewer!;
  }
  const json = (c: Context): Promise<unknown> =>
    c.req.json().catch(() => {
      throw badRequest('body must be JSON');
    });

  app.post('/v0/imports/preview', async (c) => {
    const [who, body, v] = [editor(c), await json(c), await vocab.get()];
    return c.json(await db.withView(PUBLIC_VIEW, (tx) => previewGraphImport(tx, v, who, body)));
  });
  app.post('/v0/imports/:id/rows', async (c) => {
    const [who, body, v] = [editor(c), await json(c), await vocab.get()];
    return c.json(await importGraphRows(db, writer, v, who, parse(importId, c.req.param('id')), body));
  });
  return app;
}
