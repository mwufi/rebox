/**
 * Accounts and personal layers (CONTRACTS §16).
 *
 * Admin:
 *   POST  /v0/admin/users            create an account → {id, name, token} (token shown once)
 *   GET   /v0/admin/users            list accounts
 *   PATCH /v0/admin/users/:id        name / status
 *   POST  /v0/admin/users/:id/token  replace the token → {id, token}
 * Signed-in account:
 *   POST /v0/me/claims   write claims to one of its own user/<id>/<source> layers
 *   POST /v0/me/forget   delete claims from one of its own layers, and private entities left with none
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Deps } from '../app.js';
import { forbidden, newUserToken, requireRole, USER_ID_RE, viewerLayers } from '../auth.js';
import { NO_VIEW } from '../db.js';
import { badRequest, conflict, notFound, validation, type ErrorDetail } from '../errors.js';
import { parseLayer } from '../writer.js';

const createBody = z.object({ id: z.string().regex(USER_ID_RE, 'must match [a-z0-9][a-z0-9_.-]*'), name: z.string().trim().min(1).max(200).nullish() }).strict();
const patchBody = z
  .object({ name: z.string().trim().min(1).max(200).nullable().optional(), status: z.enum(['active', 'revoked']).optional() })
  .strict()
  .refine((b) => b.name !== undefined || b.status !== undefined, 'nothing to change');
const forgetItem = z
  .object({
    subject: z.string().min(1).max(200),
    predicate: z.string().min(1).max(100).nullish(),
    object: z.string().min(1).max(200).nullish(),
    source_ref: z.string().min(1).max(1000).nullish(),
  })
  .strict();
const forgetBody = z.object({ layer: z.string(), claims: z.array(z.unknown()).min(1).max(1000) }).strict();

interface AccountRow {
  id: string;
  name: string | null;
  status: string;
  created_at: Date;
  last_seen_at: Date | null;
}

const present = (r: AccountRow) => ({
  id: r.id,
  name: r.name,
  status: r.status,
  created_at: r.created_at.toISOString(),
  last_seen_at: r.last_seen_at?.toISOString() ?? null,
});

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw badRequest(r.error.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; '));
  return r.data;
}

export function accountRoutes(deps: Deps) {
  const { db, writer } = deps;
  const app = new Hono<AppEnv>();
  const json = (c: { req: { json(): Promise<unknown> } }) =>
    c.req.json().catch(() => {
      throw badRequest('body must be JSON');
    });

  app.post('/v0/admin/users', async (c) => {
    requireRole(c.get('principal'), 'admin');
    const body = parse(createBody, await json(c));
    const { token, hash } = newUserToken(body.id);
    const [row] = await db.withView(NO_VIEW, (tx) =>
      tx<AccountRow[]>`
        insert into account (id, name, token_hash) values (${body.id}, ${body.name ?? null}, ${hash})
        on conflict (id) do nothing
        returning id, name, status, created_at, last_seen_at`,
    );
    if (!row) throw conflict(`account ${body.id} already exists`);
    return c.json({ ...present(row), token }, 201);
  });

  app.get('/v0/admin/users', async (c) => {
    requireRole(c.get('principal'), 'admin');
    const rows = await db.withView(NO_VIEW, (tx) => tx<AccountRow[]>`select id, name, status, created_at, last_seen_at from account order by id`);
    return c.json(rows.map(present));
  });

  app.patch('/v0/admin/users/:id', async (c) => {
    requireRole(c.get('principal'), 'admin');
    const id = c.req.param('id');
    const body = parse(patchBody, await json(c));
    const [row] = await db.withView(NO_VIEW, (tx) =>
      tx<AccountRow[]>`
        update account
        set name = ${body.name === undefined ? tx`name` : body.name}, status = ${body.status === undefined ? tx`status` : body.status}
        where id = ${id}
        returning id, name, status, created_at, last_seen_at`,
    );
    if (!row) throw notFound(`account ${id} not found`);
    return c.json(present(row));
  });

  app.post('/v0/admin/users/:id/token', async (c) => {
    requireRole(c.get('principal'), 'admin');
    const id = c.req.param('id');
    if (!USER_ID_RE.test(id)) throw notFound(`account ${id} not found`);
    const { token, hash } = newUserToken(id);
    const [row] = await db.withView(NO_VIEW, (tx) => tx<{ id: string }[]>`update account set token_hash = ${hash} where id = ${id} returning id`);
    if (!row) throw notFound(`account ${id} not found`);
    return c.json({ id, token });
  });

  app.post('/v0/me/claims', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const visible = await viewerLayers(db, p.viewer!);
    return c.json(await writer.write(await json(c), { kind: 'user', userId: p.viewer!, visible }));
  });

  app.post('/v0/me/forget', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const body = parse(forgetBody, await json(c));
    const layer = parseLayer(body.layer);
    if (!layer) throw badRequest('layer: must be user/<you>/<source>');
    if (layer.scope !== 'user' || layer.owner !== p.viewer) throw forbidden(`you may only write your own layers (user/${p.viewer}/<source>)`);
    const details: ErrorDetail[] = [];
    const items = body.claims.flatMap((raw, index) => {
      const r = forgetItem.safeParse(raw);
      if (r.success) return [r.data];
      details.push({ index, message: r.error.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; ') });
      return [];
    });
    if (details.length) throw validation(details);
    const own = await viewerLayers(db, p.viewer!);
    const result = await db.withView({ visible: [...new Set([layer.id, ...own])], writable: [layer.id] }, async (tx) => {
      const rows = items.map((i) => ({ subject: i.subject, predicate: i.predicate ?? null, object: i.object ?? null, source_ref: i.source_ref ?? null }));
      const result = await tx`
        delete from claim c
        using jsonb_to_recordset(${tx.json(rows as never)}::jsonb) as x(subject text, predicate text, object text, source_ref text)
        where c.layer_id = ${layer.id}
          and c.subject = x.subject
          and (x.predicate is null or c.predicate = x.predicate)
          and (x.object is null or c.object_id = x.object)
          and (x.source_ref is null or c.source_ref = x.source_ref)`;
      const entities = await tx`
        delete from entity e
        where e.id = any(${[...new Set(rows.map((r) => r.subject))]}::text[])
          and e.id like 'local:%'
          and e.home_layer = ${layer.id}
          and not exists (select 1 from claim c where c.subject = e.id or c.object_id = e.id)`;
      return { deleted: result.count, entities: entities.count };
    });
    return c.json(result);
  });

  return app;
}
