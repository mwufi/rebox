/**
 * App keys (docs/PROTOCOL.md, "Connect"): a program that acts for an account and does less than it can.
 *   GET    /v0/me/apps      the ones that can get in
 *   POST   /v0/me/apps      a new one → {…, key} (key shown once)
 *   DELETE /v0/me/apps/:id  ends its key
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { APP_EDITS, APP_READS, can, forbidden, newAppKey, requireCan, requireRole, type App } from '../auth.js';
import { label, parse } from '../crm/util.js';
import { NO_VIEW, type Tx } from '../db.js';
import { badRequest, notFound } from '../errors.js';
import { sourceId } from '../sync.js';

const MAX_PER_ACCOUNT = 50;

/** Everything a key opens. A route that is not here is closed to apps, whatever the account may do. */
const READS = /^\/v0\/(server|stats|predicates|search|changes|live|copy|views(\/[^/]+)?|suggestions(\/\d+)?|entities(\/[^/]+(\/(edges|timeline))?)?)$/;
const POSTS = new Set(['query', 'match', 'graph', 'resolve', 'evidence', 'copy', 'views/run', 'vocabulary', 'sync', 'me/claims', 'me/forget', 'edits'].map((r) => `/v0/${r}`));
export const allowedToApps = (method: string, path: string): boolean => (method === 'GET' || method === 'HEAD' ? READS.test(path) : method === 'POST' && (POSTS.has(path) || /^\/v0\/suggestions\/\d+\/withdraw$/.test(path)));

const body = z
  .object({ name: label(60), source: sourceId.nullish(), team: z.boolean().default(false), reads: z.enum(APP_READS).default('own'), edits: z.enum(APP_EDITS).default('none') })
  .strict()
  .refine((a) => !a.team || a.source, 'a key that writes for the team needs a source')
  .refine((a) => a.source || a.reads !== 'own' || a.edits !== 'none', 'a key without a source reads as team or me, or changes the public graph: say which');

type Row = App & { created_at: Date; last_used_at: Date | null };
const COLS = (tx: Tx) => tx`id, name, source, team, reads, edits, created_at, last_used_at`;

export function appRoutes({ audit, db, settings }: RouteDeps) {
  const app = new Hono<AppEnv>();

  app.get('/v0/me/apps', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    return c.json(await db.withView(NO_VIEW, (tx) => tx<Row[]>`select ${COLS(tx)} from app where account_id = ${p.viewer} order by created_at desc, id`));
  });

  app.post('/v0/me/apps', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const { name, source = null, team, reads, edits } = parse(body, await c.req.json().catch(() => null));
    if (team || reads === 'team') requireCan(p, 'team');
    const allowed = can(p, (await settings.get()).writes);
    if (edits !== 'none' && !(edits === 'publish' ? allowed.publish : allowed.suggest)) throw forbidden(`your account may not ${edits} changes here, so an app of yours cannot either`);
    const { id, key, hash } = newAppKey();
    const made = await db.withView(NO_VIEW, async (tx) => {
      const [{ n }] = (await tx`select count(*)::int as n from app where account_id = ${p.viewer}`) as unknown as [{ n: number }];
      if (n >= MAX_PER_ACCOUNT) throw badRequest(`at most ${MAX_PER_ACCOUNT} apps; end one you no longer use`);
      const [row] = await tx<Row[]>`
        insert into app (id, account_id, name, source, team, reads, edits, token_hash)
        values (${id}, ${p.viewer}, ${name}, ${source}, ${team}, ${reads}, ${edits}, ${hash}) returning ${COLS(tx)}`;
      await audit.record(tx, c, { action: 'app.connected', target: id, detail: { name, source, team, reads, edits } });
      return row!;
    });
    return c.json({ ...made, key }, 201);
  });

  app.delete('/v0/me/apps/:id', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const id = c.req.param('id');
    await db.withView(NO_VIEW, async (tx) => {
      const [gone] = await tx<{ name: string }[]>`delete from app where id = ${id} and account_id = ${p.viewer} returning name`;
      if (!gone) throw notFound('no such app');
      await audit.record(tx, c, { action: 'app.ended', target: id, detail: { name: gone.name } });
    });
    return c.json({ id });
  });

  return app;
}
