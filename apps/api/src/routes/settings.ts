/** GET and PATCH /v0/settings (CONTRACTS §17): what an owner decides about the graph. */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { changed } from '../audit.js';
import { actorId, requireCan } from '../auth.js';
import { NO_VIEW } from '../db.js';
import { badRequest, conflict } from '../errors.js';

const text = (max: number) => z.string().trim().min(1).max(max).nullable().optional();
/** Anyone can have an address at these, so a rule for one would let everyone in. */
const PUBLIC_MAIL = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'proton.me', 'protonmail.com', 'aol.com', 'gmx.com']);
const domainName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/, 'must be a domain such as example.com')
  .refine((d) => !PUBLIC_MAIL.has(d), 'anyone can have an address there; invite people one by one instead');
const patchBody = z
  .object({
    name: text(100),
    description: text(500),
    licence: text(100),
    contact: text(300),
    access: z.enum(['public', 'private']).optional(),
    writes: z.enum(['open', 'reviewed', 'closed']).optional(),
    joining: z.enum(['invited', 'anyone']).optional(),
    join_domains: z
      .array(z.object({ domain: domainName, role: z.enum(['member', 'editor']) }).strict())
      .max(50)
      .refine((list) => new Set(list.map((d) => d.domain)).size === list.length, 'a domain is listed twice')
      .optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'nothing to change');

export function settingsRoutes(deps: RouteDeps) {
  const { audit, db, settings } = deps;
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
    settings.invalidate();
    const now = await settings.get();
    if (r.data.access === 'public' && now.access_locked) {
      throw conflict('this server was started with REBOX_ACCESS=private, so it stays private');
    }
    const next = { ...now, ...r.data };
    if (next.access === 'private' && next.joining === 'anyone') {
      throw conflict('a members-only graph cannot let anyone join; set joining to invited as well');
    }
    await db.withView(NO_VIEW, async (tx) => {
      const { join_domains, ...columns } = r.data;
      const row = { ...columns, ...(join_domains ? { join_domains: tx.json(join_domains) } : {}) };
      await tx`update graph_setting set ${tx(row as never)}, updated_at = now(), updated_by = ${actorId(p)}`;
      const detail = changed(now, next, Object.keys(r.data) as (keyof typeof now)[]);
      if (detail) await audit.record(tx, c, { action: 'settings.changed', detail });
    });
    settings.invalidate();
    return c.json(await settings.get());
  });

  return app;
}
