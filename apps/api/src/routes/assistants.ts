/**
 * The assistants an account has connected over MCP (CONTRACTS §23):
 *   GET    /v0/me/assistants      the ones that can get in now
 *   POST   /v0/me/assistants      connect one → {…, key} (key shown once)
 *   DELETE /v0/me/assistants/:id  end its key
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { newAssistantId, newAssistantKey, REACHES, requireCan, requireRole, type Assistant } from '../auth.js';
import { NO_VIEW, type Tx } from '../db.js';
import { badRequest, notFound } from '../errors.js';
import { parse } from '../crm/util.js';

const MAX_PER_ACCOUNT = 50;
/** What a person decides about an assistant, however it connects. */
export const choice = z
  .object({ name: z.string().trim().min(1).max(60), sees: z.enum(REACHES), writes: z.boolean().default(false) })
  .strict()
  .refine((a) => !a.writes || a.sees !== 'everyone', 'an assistant that sees what everyone sees cannot add notes');

/** An assistant that signed in and has not been back for this long has to ask again. */
export const IDLE_DAYS = 90;
/** Has a key, or signed in and can still get its next token. */
export const connected = (tx: Tx) => tx`(token_hash is not null and (expires_at is null or expires_at > now() - ${IDLE_DAYS} * interval '1 day'))`;

/** Clears what can no longer be used, and refuses one more than an account may have. */
export async function makeRoom(tx: Tx, account: string): Promise<void> {
  await tx`delete from assistant where account_id = ${account} and not ${connected(tx)} and expires_at < now()`;
  const [{ n }] = (await tx`select count(*)::int as n from assistant where account_id = ${account}`) as unknown as [{ n: number }];
  if (n >= MAX_PER_ACCOUNT) throw badRequest(`at most ${MAX_PER_ACCOUNT} assistants; end one you no longer use`);
}

type Row = Assistant & { client: string | null; local: boolean; created_at: Date; last_used_at: Date | null };
const COLS = (tx: Tx) => tx`id, name, sees, writes, client, local, created_at, last_used_at`;
/** `from`: the site of a program that signed in, which it cannot make up as it can its name; `localhost` for one on a computer. */
const shown = ({ client, local, ...a }: Row) => ({ ...a, from: local ? 'localhost' : client && new URL(client).host });

export function assistantRoutes({ audit, db }: RouteDeps) {
  const app = new Hono<AppEnv>();

  app.get('/v0/me/assistants', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const rows = await db.withView(NO_VIEW, (tx) => tx<Row[]>`select ${COLS(tx)} from assistant where account_id = ${p.viewer} and ${connected(tx)} order by created_at desc, id`);
    return c.json(rows.map(shown));
  });

  app.post('/v0/me/assistants', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const body = parse(choice, await c.req.json().catch(() => null));
    if (body.sees === 'team') requireCan(p, 'team');
    const id = newAssistantId();
    const { key, hash } = newAssistantKey(id);
    const made = await db.withView(NO_VIEW, async (tx) => {
      await makeRoom(tx, p.viewer!);
      const [row] = await tx<Row[]>`
        insert into assistant (id, account_id, name, sees, writes, token_hash)
        values (${id}, ${p.viewer}, ${body.name}, ${body.sees}, ${body.writes}, ${hash}) returning ${COLS(tx)}`;
      await audit.record(tx, c, { action: 'assistant.connected', target: id, detail: body });
      return shown(row!);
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
