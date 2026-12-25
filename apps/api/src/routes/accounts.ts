/**
 * Accounts and personal layers (CONTRACTS §16).
 *
 * Owner or admin token:
 *   POST  /v0/admin/users            create an account → {id, name, role, token} (token shown once)
 *   GET   /v0/admin/users            list accounts, and what each can get in with
 *   GET   /v0/admin/users.csv        the same as a file, for an access review
 *   PATCH /v0/admin/users/:id        name / role / status
 *   POST  /v0/admin/users/:id/token  replace the token → {id, token}
 *   DELETE /v0/admin/users/:id/token end the token; browsers stay signed in
 * Signed-in account:
 *   GET   /v0/me         the account, its sign-ins and how many browsers it is signed in on
 *   PATCH /v0/me         its name
 *   POST /v0/me/claims   write claims to one of its own user/<id>/<source> layers, or to firm/<source>
 *   POST /v0/me/forget   delete claims from such a layer, and private entities left with none
 *   GET  /v0/team        the accounts that share the Team space (editors and up)
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { actorId, can, GRAPH_ROLES, newUserToken, privateLayers, requireCan, requireRole, liveSession, teamAccounts, USER_ID_RE, type GraphRole, type Principal } from '../auth.js';
import { toCsv } from '../crm/csv.js';
import { NO_VIEW, type Tx } from '../db.js';
import { claimStates, recordEdits, type ClaimKey } from '../edits.js';
import { badRequest, conflict, notFound, validation, type ErrorDetail } from '../errors.js';
import { changed } from '../audit.js';
import { endAccess, enteredBy, RESERVED_IDS } from '../signin/accounts.js';
import { requireEnterable } from './invites.js';
import { parseLayer, requireLayerWrite, type AccountActor } from '../writer.js';

const role = z.enum(GRAPH_ROLES);
const createBody = z
  .object({
    id: z
      .string()
      .regex(USER_ID_RE, 'must match [a-z0-9][a-z0-9_.-]*')
      .refine((id) => !RESERVED_IDS.includes(id), 'is reserved'),
    name: z.string().trim().min(1).max(200).nullish(),
    role: role.default('member'),
  })
  .strict();
const patchBody = z
  .object({ name: z.string().trim().min(1).max(200).nullable().optional(), role: role.optional(), status: z.enum(['active', 'revoked']).optional() })
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'nothing to change');
const meBody = z.object({ name: z.string().trim().min(1).max(200) }).strict();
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
  avatar: string | null;
  role: GraphRole;
  status: string;
  created_at: Date;
  last_seen_at: Date | null;
}

const present = (r: AccountRow) => ({
  id: r.id,
  name: r.name,
  avatar: r.avatar,
  role: r.role,
  status: r.status,
  created_at: r.created_at.toISOString(),
  last_seen_at: r.last_seen_at?.toISOString() ?? null,
});

const COLS = (tx: Tx) => tx`id, name, avatar, role, status, created_at, last_seen_at`;

interface SignIn {
  provider: string;
  email: string | null;
}
const SIGN_INS = (tx: Tx) => tx`(
  select coalesce(jsonb_agg(jsonb_build_object('provider', i.provider, 'email', i.email) order by i.created_at), '[]')
  from account_identity i where i.account_id = account.id) as sign_ins`;

async function accountActor(deps: RouteDeps, p: Principal): Promise<AccountActor> {
  return { kind: 'user', userId: p.viewer!, team: can(p, 'closed').team, visible: await privateLayers(deps.db, p) };
}

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw badRequest(r.error.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; '));
  return r.data;
}

export function accountRoutes(deps: RouteDeps) {
  const { audit, config, db, writer } = deps;
  const SESSIONS = (tx: Tx) => tx`(select count(*)::int from account_session s where s.account_id = account.id and ${liveSession(tx, config.idleMinutes)}) as sessions`;
  const accounts = (tx: Tx) => tx<(AccountRow & { sign_ins: SignIn[]; sessions: number; has_token: boolean; token_used_at: Date | null })[]>`
    select ${COLS(tx)}, ${SIGN_INS(tx)}, ${SESSIONS(tx)}, token_hash is not null as has_token, token_used_at from account order by id`;
  const app = new Hono<AppEnv>();
  const json = (c: { req: { json(): Promise<unknown> } }) =>
    c.req.json().catch(() => {
      throw badRequest('body must be JSON');
    });

  app.post('/v0/admin/users', async (c) => {
    requireCan(c.get('principal'), 'manage');
    const body = parse(createBody, await json(c));
    const { token, hash } = newUserToken(body.id);
    const row = await db.withView(NO_VIEW, async (tx) => {
      const [made] = await tx<AccountRow[]>`
        insert into account (id, name, role, token_hash) values (${body.id}, ${body.name ?? null}, ${body.role}, ${hash})
        on conflict do nothing
        returning ${COLS(tx)}`;
      if (made) {
        await tx`insert into account_entry (account_id, made_by, how) values (${body.id}, ${actorId(c.get('principal'))}, 'token')`;
        await audit.record(tx, c, { action: 'account.made', target: body.id, detail: { role: body.role, how: 'token' } });
      }
      return made;
    });
    if (!row) throw conflict(`account ${body.id} already exists`);
    return c.json({ ...present(row), token }, 201);
  });

  app.get('/v0/admin/users', async (c) => {
    requireCan(c.get('principal'), 'manage');
    const rows = await db.withView(NO_VIEW, accounts);
    return c.json(rows.map((r) => ({ ...present(r), sign_ins: r.sign_ins, sessions: r.sessions, has_token: r.has_token, token_used_at: r.token_used_at?.toISOString() ?? null })));
  });

  app.get('/v0/admin/users.csv', async (c) => {
    requireCan(c.get('principal'), 'manage');
    const lines: unknown[][] = [['Account', 'Name', 'Role', 'Access', 'Signs in with', 'Email', 'Browsers signed in', 'API token', 'Token last used', 'Last seen', 'Added']];
    await db.withView(NO_VIEW, async (tx) => {
      await audit.record(tx, c, { action: 'people.exported' });
      for (const r of await accounts(tx)) {
        const each = (f: keyof SignIn) => r.sign_ins.map((s) => s[f]).filter(Boolean).join(', ');
        lines.push([
          r.id, r.name, r.role, r.status, each('provider') || 'link', each('email'), r.sessions, r.has_token ? 'yes' : 'no',
          r.token_used_at?.toISOString(), r.last_seen_at?.toISOString(), r.created_at.toISOString(),
        ]);
      }
    });
    return c.body(toCsv(lines), 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="people.csv"' });
  });

  app.patch('/v0/admin/users/:id', async (c) => {
    requireCan(c.get('principal'), 'manage');
    const id = c.req.param('id');
    const body = parse(patchBody, await json(c));
    const row = await db.withView(NO_VIEW, async (tx) => {
      // Locked together, so two owners cannot remove each other at once.
      const owners = await tx<{ id: string }[]>`select id from account where role = 'owner' and status = 'active' order by id for update`;
      const leaving = (body.role !== undefined && body.role !== 'owner') || body.status === 'revoked';
      if (leaving && owners.length === 1 && owners[0]!.id === id) throw conflict('this is the only owner; make someone else an owner first');
      const [was] = await tx<AccountRow[]>`select ${COLS(tx)} from account where id = ${id} for update`;
      if (!was) return undefined;
      const [updated] = await tx<AccountRow[]>`
        update account
        set name = ${body.name === undefined ? tx`name` : body.name}, role = ${body.role ?? tx`role`}, status = ${body.status ?? tx`status`}
        where id = ${id}
        returning ${COLS(tx)}`;
      if (body.status === 'revoked') {
        await endAccess(tx, id);
      }
      const detail = changed(was, updated!, ['name', 'role', 'status']);
      if (detail) await audit.record(tx, c, { action: 'account.changed', target: id, detail });
      return updated;
    });
    if (!row) throw notFound(`account ${id} not found`);
    return c.json(present(row));
  });

  app.post('/v0/admin/users/:id/token', async (c) => {
    requireCan(c.get('principal'), 'manage');
    const id = c.req.param('id');
    if (!USER_ID_RE.test(id)) throw notFound(`account ${id} not found`);
    const { token, hash } = newUserToken(id);
    await db.withView(NO_VIEW, async (tx) => {
      await requireEnterable(tx, c.get('principal'), id);
      if (c.get('principal').viewer !== id) await enteredBy(tx, id, actorId(c.get('principal')), 'token');
      await tx`update account set token_hash = ${hash}, token_used_at = null where id = ${id}`;
      await audit.record(tx, c, { action: 'account.token_made', target: id });
    });
    return c.json({ id, token });
  });

  app.delete('/v0/admin/users/:id/token', async (c) => {
    requireCan(c.get('principal'), 'manage');
    const id = c.req.param('id');
    const ended = await db.withView(NO_VIEW, async (tx) => {
      const [row] = await tx`update account set token_hash = null, token_used_at = null where id = ${id} and token_hash is not null returning id`;
      if (row) await audit.record(tx, c, { action: 'account.token_ended', target: id });
      return Boolean(row);
    });
    if (!ended) throw notFound(`account ${id} has no token`);
    return c.json({ id, has_token: false });
  });

  const me = async (id: string) => {
    const [row] = await db.withView(NO_VIEW, (tx) =>
      tx<(AccountRow & { sign_ins: SignIn[]; sessions: number; entries: unknown[] })[]>`
        select ${COLS(tx)}, ${SIGN_INS(tx)},
          ${SESSIONS(tx)},
          (select coalesce(jsonb_agg(jsonb_build_object('by', jsonb_build_object('id', e.made_by, 'name', b.name), 'how', e.how, 'at', e.at) order by e.id desc), '[]')
           from (select * from account_entry where account_id = account.id order by id desc limit 20) e left join account b on b.id = e.made_by) as entries
        from account where id = ${id}`,
    );
    return { ...present(row!), sign_ins: row!.sign_ins, sessions: row!.sessions, entries: row!.entries };
  };

  app.get('/v0/me', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    return c.json(await me(p.viewer!));
  });

  app.patch('/v0/me', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const { name } = parse(meBody, await json(c));
    await db.withView(NO_VIEW, (tx) => tx`update account set name = ${name} where id = ${p.viewer}`);
    return c.json(await me(p.viewer!));
  });

  app.post('/v0/me/claims', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    return c.json(await writer.write(await json(c), await accountActor(deps, p)));
  });

  app.get('/v0/team', async (c) => {
    requireCan(c.get('principal'), 'team');
    return c.json(await db.withView(NO_VIEW, teamAccounts));
  });

  app.post('/v0/me/forget', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const body = parse(forgetBody, await json(c));
    const layer = parseLayer(body.layer);
    if (!layer) throw badRequest('layer: must be user/<you>/<source> or firm/<source>');
    const actor = await accountActor(deps, p);
    requireLayerWrite(actor, layer);
    const details: ErrorDetail[] = [];
    const items = body.claims.flatMap((raw, index) => {
      const r = forgetItem.safeParse(raw);
      if (r.success) return [r.data];
      details.push({ index, message: r.error.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; ') });
      return [];
    });
    if (details.length) throw validation(details);
    const result = await db.withView({ visible: [...new Set([layer.id, ...actor.visible])], writable: [layer.id] }, async (tx) => {
      const rows = items.map((i) => ({ subject: i.subject, predicate: i.predicate ?? null, object: i.object ?? null, source_ref: i.source_ref ?? null }));
      const keys = await tx<ClaimKey[]>`
        select distinct c.source_ref, c.subject, c.predicate, c.object_id
        from claim c
        join jsonb_to_recordset(${tx.json(rows as never)}::jsonb) as x(subject text, predicate text, object text, source_ref text)
          on c.subject = x.subject
         and (x.predicate is null or c.predicate = x.predicate)
         and (x.object is null or c.object_id = x.object)
         and (x.source_ref is null or c.source_ref = x.source_ref)
        where c.layer_id = ${layer.id}`;
      const gone = await claimStates(tx, layer.id, keys);
      if (layer.scope !== 'user') await recordEdits(tx, layer.id, actor.userId, gone, []);
      const result = await tx`delete from claim where id = any(${gone.map((g) => g.claim_id)}::bigint[])`;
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
