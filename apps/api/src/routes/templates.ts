/**
 * Starter templates (CONTRACTS §50).
 *   GET    /v0/templates        what a new graph can start as
 *   POST   /v0/admin/template   {id, sample?} adds the template's kinds and fields, and sample entries
 *   DELETE /v0/admin/sample     removes the sample entries
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { actorId, requireCan } from '../auth.js';
import { badRequest } from '../errors.js';
import { applyTemplate, removeSample, TEMPLATES } from '../templates/index.js';
import { sampleCount } from '../templates/sample.js';

const body = z.object({ id: z.enum(TEMPLATES.map((t) => t.id) as [string, ...string[]]), sample: z.boolean().default(false) }).strict();

export function templateRoutes(deps: RouteDeps) {
  const app = new Hono<AppEnv>();

  app.get('/v0/templates', (c) =>
    c.json(TEMPLATES.map(({ sample, team, ...t }) => ({ ...t, sample: sampleCount(sample) }))),
  );

  app.post('/v0/admin/template', async (c) => {
    const p = c.get('principal');
    requireCan(p, 'manage');
    const r = body.safeParse(await c.req.json().catch(() => null));
    if (!r.success) throw badRequest(r.error.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; '));
    const template = TEMPLATES.find((t) => t.id === r.data.id)!;
    const done = await applyTemplate(deps, template, r.data.sample, actorId(p));
    await deps.audit.note(c, { action: 'template.added', target: template.id, detail: { sample: r.data.sample } });
    return c.json(done);
  });

  app.delete('/v0/admin/sample', async (c) => {
    requireCan(c.get('principal'), 'manage');
    const done = await removeSample(deps.db);
    await deps.audit.note(c, { action: 'sample.removed', detail: done });
    return c.json(done);
  });

  return app;
}
