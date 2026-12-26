/**
 * Following a public graph (CONTRACTS §28).
 *   GET    /v0/upstreams      the graphs this one keeps a copy of
 *   POST   /v0/upstreams      an owner: follow the graph at an address
 *   DELETE /v0/upstreams/:id  an owner: stop, and take the copy out
 * Sending chosen facts back:
 *   PUT    /v0/upstreams/:id/key                an owner: the app key to do it with
 *   GET    /v0/upstreams/:id/offers?entity=     a steward: what this graph knows better about an entry
 *   POST   /v0/upstreams/:id/send               a steward: some of it
 *   GET    /v0/upstreams/:id/sent               the team: what was sent, and what became of it
 *   POST   /v0/upstreams/:id/sent/:n/withdraw   a steward
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Deps, RouteDeps } from '../app.js';
import { can, forbidden, requireCan } from '../auth.js';
import { parse } from '../crm/util.js';
import { badRequest, notFound } from '../errors.js';
import { identityOf } from '../identity.js';
import { listSent, send, sendBody, SENT_PAGE, setKey, showOffers, withdraw } from '../upstream/send.js';
import { addUpstream, endUpstream, listUpstreams, present, type UpstreamDeps, type UpstreamRow } from '../upstream/upstreams.js';
import type { Principal } from '../auth.js';
import type { Tx } from '../db.js';

const NUMBER = /^\d{1,18}$/;

export const upstreamDeps = (deps: Pick<Deps, 'config' | 'db' | 'vocab'>): UpstreamDeps => ({ db: deps.db, vocab: deps.vocab, identity: identityOf(deps.db), local: deps.config.env === 'dev' });

const addBody = z.object({ address: z.string().trim().min(1).max(300) }).strict();
const keyBody = z.object({ key: z.string().trim().min(1).max(200).nullable() }).strict();

/** Telling everyone something is a person's decision, so an assistant or app cannot do it for them. */
function requireSender(p: Principal): void {
  requireCan(p, 'review');
  if (p.role !== 'user' || p.app || p.assistant) throw forbidden('only a person may send something to another graph');
}

export function upstreamRoutes(deps: RouteDeps) {
  const { audit, db } = deps;
  const up = upstreamDeps(deps);
  const app = new Hono<AppEnv>();
  const json = (c: { req: { json(): Promise<unknown> } }) => c.req.json().catch(() => null);
  const show = (p: Principal, u: UpstreamRow) => {
    const may = can(p, 'closed');
    return {
      ...present(u),
      ...(may.team ? { sends: u.key_error ? null : u.key_can } : {}),
      ...(may.manage ? { error: u.error, skipped: u.skipped, key: u.key ? { name: u.key_name, can: u.key_can, error: u.key_error } : null } : {}),
    };
  };

  app.get('/v0/upstreams', async (c) => c.json({ upstreams: (await listUpstreams(db)).map((u) => show(c.get('principal'), u)) }));

  app.post('/v0/upstreams', async (c) => {
    const p = c.get('principal');
    requireCan(p, 'manage');
    const { address } = parse(addBody, await json(c));
    const u = await addUpstream(up, p, address, (tx, u) => audit.record(tx, c, { action: 'upstream.added', target: u.id, detail: { name: u.name, address: u.address } }));
    return c.json(show(p, u), 201);
  });

  app.delete('/v0/upstreams/:id', async (c) => {
    requireCan(c.get('principal'), 'manage');
    const id = c.req.param('id');
    await endUpstream(db, id, (tx, u) => audit.record(tx, c, { action: 'upstream.removed', target: u.id, detail: { name: u.name, address: u.address } }));
    return c.json({ id });
  });

  app.put('/v0/upstreams/:id/key', async (c) => {
    const p = c.get('principal');
    requireCan(p, 'manage');
    const { key } = parse(keyBody, await json(c));
    const u = await setKey(up, c.req.param('id'), key, (tx, u) => audit.record(tx, c, { action: 'upstream.key_changed', target: u.id, detail: { name: u.name, as: u.key_name, can: u.key_can } }));
    return c.json(show(p, u));
  });

  app.get('/v0/upstreams/:id/offers', async (c) => {
    const p = c.get('principal');
    requireSender(p);
    const entity = c.req.query('entity');
    if (!entity) throw badRequest('entity: say which entry');
    return c.json(await showOffers(up, p, c.req.param('id'), entity));
  });

  app.post('/v0/upstreams/:id/send', async (c) => {
    const p = c.get('principal');
    requireSender(p);
    const body = parse(sendBody, await json(c));
    const record = (tx: Tx, u: UpstreamRow, facts: number) => audit.record(tx, c, { action: 'upstream.sent', target: u.id, detail: { name: u.name, facts, as: body.as } });
    return c.json(await send(up, p, c.req.param('id'), body, record), 201);
  });

  app.get('/v0/upstreams/:id/sent', async (c) => {
    const p = c.get('principal');
    requireCan(p, 'team');
    const before = c.req.query('before') || null;
    if (before && !NUMBER.test(before)) throw badRequest('before: not a cursor from this list');
    const sent = await listSent(up, p, c.req.param('id'), { entity: c.req.query('entity') || null, before });
    return c.json({ sent, next: sent.length === SENT_PAGE ? sent.at(-1)!.id : null });
  });

  app.post('/v0/upstreams/:id/sent/:n/withdraw', async (c) => {
    const p = c.get('principal');
    requireSender(p);
    const n = c.req.param('n');
    if (!NUMBER.test(n)) throw notFound('nothing like that was sent');
    return c.json(await withdraw(up, p, c.req.param('id'), n));
  });

  return app;
}
