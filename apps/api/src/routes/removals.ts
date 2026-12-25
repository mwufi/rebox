/**
 * Removal on request (CONTRACTS §20).
 *   POST /v0/entities/:id/removal-request   anyone signed in: ask for an entry to be taken down
 *   GET  /v0/removals                       stewards: the requests, and what was done
 *   POST /v0/removals/:id/dismiss           steward
 *   POST /v0/entities/:id/remove            owner: take it down, everywhere, for good
 *   POST /v0/removals/:id/lift              owner: let bots and people add it again
 *   POST /v0/removals/:id/keep-out          owner: a held entry is the one that was taken down
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { actorId, requireCan, requireRole } from '../auth.js';
import { noteText } from '../changes.js';
import { NO_VIEW, type View } from '../db.js';
import { canonicalIds, entityRefs } from '../entities.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { takeDown } from '../removal.js';

const PUBLIC: View = { visible: [], writable: [], allPublic: true };
const STATUSES = ['open', 'done', 'dismissed', 'lifted', 'held'];
const reasonBody = z.object({ reason: noteText }).strict();

interface RemovalRow {
  id: string;
  entity_id: string;
  kind: string;
  status: string;
  requested_by: string | null;
  requested_at: Date;
  reason: string | null;
  decided_by: string | null;
  decided_at: Date | null;
  worker_id: string | null;
  source_url: string | null;
  namesake_reason: string | null;
}

export function removalRoutes(deps: RouteDeps) {
  const { audit, db, vocab } = deps;
  const app = new Hono<AppEnv>();
  async function reasonOf(c: Context): Promise<string> {
    const r = reasonBody.safeParse(
      await c.req.json().catch(() => {
        throw badRequest('body must be JSON');
      }),
    );
    if (!r.success) throw badRequest('reason: say why, in up to 1000 characters');
    return r.data.reason;
  }
  const numericId = (c: Context) => {
    const id = c.req.param('id')!;
    if (!/^\d{1,18}$/.test(id)) throw notFound('no such request');
    return id;
  };

  app.post('/v0/entities/:id/removal-request', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const reason = await reasonOf(c);
    return c.json(
      await db.withView(PUBLIC, async (tx) => {
        const id = (await canonicalIds(tx, [c.req.param('id')])).get(c.req.param('id'));
        if (!id) throw notFound(`entity ${c.req.param('id')} not found`);
        await tx`select 1 from account where id = ${p.viewer} for update`;
        const [open] = await tx<{ id: string }[]>`select id from removal where entity_id = ${id} and requested_by = ${p.viewer} and status = 'open'`;
        if (open) return { id: Number(open.id) };
        const [{ n } = { n: 0 }] = await tx<{ n: number }[]>`select count(*)::int as n from removal where requested_by = ${p.viewer} and status = 'open'`;
        if (n >= 20) throw conflict('you have 20 requests waiting; wait until some are decided');
        const [row] = await tx<{ id: string }[]>`
          insert into removal (entity_id, kind, requested_by, reason) values (${id}, ${id.split(':')[1]!}, ${p.viewer}, ${reason}) returning id`;
        return { id: Number(row!.id) };
      }),
      201,
    );
  });

  app.get('/v0/removals', async (c) => {
    requireCan(c.get('principal'), 'review');
    const status = c.req.query('status') || 'open';
    if (!STATUSES.includes(status)) throw badRequest(`status must be one of ${STATUSES.join(', ')}`);
    return c.json(
      await db.withView(PUBLIC, async (tx) => {
        const rows = await tx<RemovalRow[]>`
          select r.*, n.reason as namesake_reason from removal r left join removal n on n.id = r.namesake_of
          where r.status = ${status} order by r.id desc limit 200`;
        const refs = await entityRefs(tx, rows.map((r) => r.entity_id));
        const people = await tx<{ id: string; name: string | null }[]>`
          select id, name from account where id = any(${rows.flatMap((r) => [r.requested_by, r.decided_by]).filter((i) => i !== null)}::text[])`;
        const person = (id: string | null) => (id ? (people.find((a) => a.id === id) ?? { id, name: null }) : null);
        return rows.map((r) => ({
          id: Number(r.id),
          entity: refs.get(r.entity_id) ?? { id: r.entity_id, kind: r.kind, name: null },
          status: r.status,
          requested_by: person(r.requested_by),
          requested_at: r.requested_at.toISOString(),
          reason: r.reason ?? r.namesake_reason,
          decided_by: person(r.decided_by),
          decided_at: r.decided_at?.toISOString() ?? null,
          ...(r.worker_id ? { found_by: { worker: r.worker_id, url: r.source_url } } : {}),
        }));
      }),
    );
  });

  app.post('/v0/removals/:id/dismiss', async (c) => {
    const p = c.get('principal');
    requireCan(p, 'review');
    const id = numericId(c);
    await db.withView(NO_VIEW, async (tx) => {
      const done = await tx`update removal set status = 'dismissed', decided_by = ${actorId(p)}, decided_at = now() where id = ${id} and status = 'open'`;
      if (!done.count) throw notFound('no open request with that number');
      await audit.record(tx, c, { action: 'removal.dismissed', target: id });
    });
    return c.json({ ok: true });
  });

  app.post('/v0/entities/:id/remove', async (c) => {
    const p = c.get('principal');
    requireCan(p, 'remove');
    const reason = await reasonOf(c);
    const id = await db.withView(PUBLIC, async (tx) => (await canonicalIds(tx, [c.req.param('id')])).get(c.req.param('id')));
    if (!id) throw notFound(`entity ${c.req.param('id')} not found`);
    return c.json(await takeDown(db, await vocab.get(), id, actorId(p), reason, (tx, target) => audit.record(tx, c, { action: 'entry.removed', target })));
  });

  app.post('/v0/removals/:id/lift', async (c) => {
    const p = c.get('principal');
    requireCan(p, 'remove');
    const id = numericId(c);
    await db.withView(NO_VIEW, async (tx) => {
      const done = await tx`update removal set status = 'lifted', decided_by = ${actorId(p)}, decided_at = now() where id = ${id} and status in ('done', 'held')`;
      if (!done.count) throw notFound('no takedown with that number');
      await tx`delete from removed_key where removal_id = ${id}`;
      await audit.record(tx, c, { action: 'removal.lifted', target: id });
    });
    return c.json({ ok: true });
  });

  app.post('/v0/removals/:id/keep-out', async (c) => {
    const p = c.get('principal');
    requireCan(p, 'remove');
    const id = numericId(c);
    await db.withView(NO_VIEW, async (tx) => {
      const done = await tx`update removal set status = 'done', decided_by = ${actorId(p)}, decided_at = now() where id = ${id} and status = 'held'`;
      if (!done.count) throw notFound('no held entry with that number');
      await audit.record(tx, c, { action: 'removal.kept_out', target: id });
    });
    return c.json({ ok: true });
  });

  return app;
}
