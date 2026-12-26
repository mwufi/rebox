/**
 * The assistants an account has connected over MCP (CONTRACTS §23):
 *   GET    /v0/me/assistants      the ones that can get in now
 *   POST   /v0/me/assistants      connect one → {…, key} (key shown once)
 *   DELETE /v0/me/assistants/:id  end its key
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { newAssistantKey, REACHES, requireCan, requireRole, type Assistant } from '../auth.js';
import { NO_VIEW, type Tx } from '../db.js';
import { badRequest, notFound } from '../errors.js';
import { parse } from '../crm/util.js';

const MAX_PER_ACCOUNT = 50;
const input = z
  .object({ name: z.string().trim().min(1).max(60), sees: z.enum(REACHES), writes: z.boolean().default(false) })
  .strict()
  .refine((a) => !a.writes || a.sees !== 'everyone', 'an assistant that sees what everyone sees cannot add notes');

type Row = Assistant & { created_at: Date; last_used_at: Date | null };
const COLS = (tx: Tx) => tx`id, name, sees, writes, created_at, last_used_at`;

export function assistantRoutes({ audit, db }: RouteDeps) {
  const app = new Hono<AppEnv>();

  app.get('/v0/me/assistants', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    return c.json(await db.withView(NO_VIEW, (tx) => tx<Row[]>`select ${COLS(tx)} from assistant where account_id = ${p.viewer} order by created_at desc, id`));
  });

  app.post('/v0/me/assistants', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const body = parse(input, await c.req.json().catch(() => null));
    if (body.sees === 'team') requireCan(p, 'team');
    const { id, key, hash } = newAssistantKey();
    const made = await db.withView(NO_VIEW, async (tx) => {
      const [{ n }] = (await tx`select count(*)::int as n from assistant where account_id = ${p.viewer}`) as unknown as [{ n: number }];
      if (n >= MAX_PER_ACCOUNT) throw badRequest(`at most ${MAX_PER_ACCOUNT} assistants; end one you no longer use`);
      const [row] = await tx<Row[]>`
        insert into assistant (id, account_id, name, sees, writes, token_hash)
        values (${id}, ${p.viewer}, ${body.name}, ${body.sees}, ${body.writes}, ${hash}) returning ${COLS(tx)}`;
      await audit.record(tx, c, { action: 'assistant.connected', target: id, detail: body });
      return row!;
    });
    return c.json({ ...made, key }, 201);
  });

  app.delete('/v0/me/assistants/:id', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const id = c.req.param('id');
    await db.withView(NO_VIEW, async (tx) => {
      const [gone] = await tx<{ name: string }[]>`delete from assistant where id = ${id} and account_id = ${p.viewer} returning name`;
      if (!gone) throw notFound('no such assistant');
      await audit.record(tx, c, { action: 'assistant.ended', target: id, detail: { name: gone.name } });
    });
    return c.json({ id });
  });

  return app;
}
