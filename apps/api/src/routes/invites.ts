/** Invites and sign-in links (CONTRACTS §18). An owner makes them; the code is shown once. */
import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { actorId, GRAPH_ROLES, requireCan, requireRole, sha256Hex, type GraphRole, type Principal } from '../auth.js';
import { NO_VIEW, type Tx } from '../db.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { newCode } from '../signin/accounts.js';

const createBody = z
  .object({
    role: z.enum(GRAPH_ROLES).default('member'),
    email: z.string().trim().toLowerCase().pipe(z.email()).nullish(),
    days: z.number().int().min(1).max(90).default(7),
    uses: z.number().int().min(1).max(1000).default(1),
  })
  .strict()
  .refine((b) => b.uses === 1 || (b.role !== 'steward' && b.role !== 'owner'), 'uses: a steward or owner invite works once')
  .refine((b) => b.uses === 1 || !b.email, 'uses: an invite for one address works once');

interface InviteRow {
  id: string;
  role: GraphRole;
  email: string | null;
  uses_left: number;
  used: number;
  created_by: string;
  created_at: Date;
  expires_at: Date;
}
const present = (r: InviteRow) => ({ ...r, created_at: r.created_at.toISOString(), expires_at: r.expires_at.toISOString() });
const COLS = (tx: Tx) => tx`id, role, email, uses_left, used, created_by, created_at, expires_at`;

/**
 * Only the person can enter an account that signs in with a provider, so nobody reads another's
 * private layers by way of a new token. The server's operator (admin token) can still recover one.
 */
export async function requireEnterable(tx: Tx, p: Principal, id: string): Promise<void> {
  const [row] = await tx<{ providers: string[] }[]>`
    select array(select provider from account_identity where account_id = a.id) as providers from account a where id = ${id}`;
  if (!row) throw notFound(`account ${id} not found`);
  if (p.role !== 'admin' && p.viewer !== id && row.providers.length > 0) {
    throw conflict('this person signs in with a provider; only the operator, with the admin token, can make them a link');
  }
}

export function inviteRoutes(deps: RouteDeps) {
  const { audit, config, db } = deps;
  const app = new Hono<AppEnv>();
  const link = (code: string) => `${config.origins[0]}/join#${code}`;
  const mailed = config.providers.some((p) => p.domain !== null);

  async function insert(tx: Tx, by: Principal, i: { role: GraphRole; email?: string | null; account?: string; days: number; uses: number }) {
    const code = newCode();
    const [row] = await tx<InviteRow[]>`
      insert into invite (id, code_hash, role, email, account_id, uses_left, created_by, expires_at)
      values (${randomBytes(6).toString('hex')}, ${sha256Hex(code)}, ${i.role}, ${i.email ?? null}, ${i.account ?? null}, ${i.uses}, ${actorId(by)},
              now() + ${i.days} * interval '1 day')
      returning ${COLS(tx)}`;
    return { ...present(row!), link: link(code) };
  }

  async function signInLink(tx: Tx, by: Principal, id: string, role: GraphRole) {
    await tx`update invite set uses_left = 0 where account_id = ${id}`;
    const { link, expires_at } = await insert(tx, by, { role, account: id, days: 1, uses: 1 });
    return { link, expires_at };
  }

  app.get('/v0/admin/invites', async (c) => {
    requireCan(c.get('principal'), 'manage');
    const rows = await db.withView(NO_VIEW, (tx) => tx<InviteRow[]>`
      select ${COLS(tx)} from invite where account_id is null and uses_left > 0 and expires_at > now() order by created_at desc`);
    return c.json(rows.map(present));
  });

  app.post('/v0/admin/invites', async (c) => {
    const p = c.get('principal');
    requireCan(p, 'manage');
    const r = createBody.safeParse(
      await c.req.json().catch(() => {
        throw badRequest('body must be JSON');
      }),
    );
    if (!r.success) throw badRequest(r.error.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; '));
    if (r.data.email && !mailed) throw conflict('no sign-in on this server checks email addresses, so send a link without one');
    return c.json(
      await db.withView(NO_VIEW, async (tx) => {
        const made = await insert(tx, p, r.data);
        await audit.record(tx, c, { action: 'invite.made', target: made.id, detail: { role: made.role, email: made.email, uses: made.uses_left, expires_at: made.expires_at } });
        return made;
      }),
      201,
    );
  });

  app.post('/v0/admin/invites/:id/cancel', async (c) => {
    requireCan(c.get('principal'), 'manage');
    const id = c.req.param('id');
    await db.withView(NO_VIEW, async (tx) => {
      const gone = await tx`update invite set uses_left = 0 where id = ${id} and uses_left > 0`;
      if (!gone.count) throw notFound('no such invite');
      await audit.record(tx, c, { action: 'invite.cancelled', target: id });
    });
    return c.json({ ok: true });
  });

  app.post('/v0/admin/users/:id/sign-in-link', async (c) => {
    const p = c.get('principal');
    requireCan(p, 'manage');
    const id = c.req.param('id');
    return c.json(
      await db.withView(NO_VIEW, async (tx) => {
        await requireEnterable(tx, p, id);
        const [account] = await tx<{ role: GraphRole; status: string }[]>`select role, status from account where id = ${id}`;
        if (account!.status !== 'active') throw conflict('this account is revoked; make it active first');
        await audit.record(tx, c, { action: 'account.link_made', target: id });
        return signInLink(tx, p, id, account!.role);
      }),
      201,
    );
  });

  app.post('/v0/me/sign-in-link', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    return c.json(
      await db.withView(NO_VIEW, async (tx) => {
        // A session made through a provider ends on its day; a link must not be a way around that.
        const [provider] = await tx`select 1 from account_identity where account_id = ${p.viewer}`;
        if (provider) throw conflict('you sign in with a provider; use it in the other browser too');
        await audit.record(tx, c, { action: 'account.link_made', target: p.viewer });
        return signInLink(tx, p, p.viewer!, p.graphRole!);
      }),
      201,
    );
  });

  return app;
}
