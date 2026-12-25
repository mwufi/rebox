/** GET and PATCH /v0/settings (CONTRACTS §17): what an owner decides about the graph. */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { actorId, requireCan } from '../auth.js';
import { NO_VIEW } from '../db.js';
import { badRequest, conflict } from '../errors.js';

const text = (max: number) => z.string().trim().min(1).max(max).nullable().optional();
const patchBody = z
  .object({
    name: text(100),
    description: text(500),
    licence: text(100),
    contact: text(300),
    access: z.enum(['public', 'private']).optional(),
    writes: z.enum(['open', 'reviewed', 'closed']).optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'nothing to change');

export function settingsRoutes(deps: RouteDeps) {
  const { db, settings } = deps;
  const app = new Hono<AppEnv>();

  app.get('/v0/settings', async (c) => {
    requireCan(c.get('principal'), 'manage');
    return c.json(await settings.get());
  });

  app.patch('/v0/settings', async (c) => {
    const p = c.get('principal');
    requireCan(p, 'manage');
    const r = patchBody.safeParse(
      await c.req.json().catch(() => {
        throw badRequest('body must be JSON');
      }),
    );
    if (!r.success) throw badRequest(r.error.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; '));
    if (r.data.access === 'public' && (await settings.get()).access_locked) {
      throw conflict('this server was started with REBOX_ACCESS=private, so it stays private');
    }
    await db.withView(NO_VIEW, (tx) => tx`update graph_setting set ${tx(r.data as Record<string, string | null>)}, updated_at = now(), updated_by = ${actorId(p)}`);
    settings.invalidate();
    return c.json(await settings.get());
  });

  return app;
}
