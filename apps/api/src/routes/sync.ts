/** The writing half of docs/PROTOCOL.md: POST /v0/vocabulary and POST /v0/sync. */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { can, forbidden, requireCan, requireRole } from '../auth.js';
import { parse } from '../crm/util.js';
import { NO_VIEW } from '../db.js';
import { declare } from '../declare.js';
import { ApiError, badRequest, conflict } from '../errors.js';
import { identityOf } from '../identity.js';
import { parseSync, sync } from '../sync.js';
import { accountActor } from './accounts.js';
import { kindBody, OWN, parsePredicates } from './vocabulary.js';

export const SYNC_PATH = '/v0/sync';

const declared = z.object({ kinds: z.array(kindBody.omit({ hidden: true })).max(50).default([]), predicates: z.array(z.unknown()).max(200).default([]) }).strict();
export function syncRoutes(deps: RouteDeps) {
  const { audit, db, vocab } = deps;
  const app = new Hono<AppEnv>();
  const identity = identityOf(db);
  const json = (c: { req: { json(): Promise<unknown> } }) =>
    c.req.json().catch(() => {
      throw badRequest('body must be JSON');
    });

  app.post('/v0/vocabulary', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const body = parse(declared, await json(c));
    const wanted = parsePredicates(body.predicates);
    for (const k of body.kinds) if (OWN.includes(k.id)) throw conflict(`${k.id} is what people keep for themselves`);
    const added = await db.withView(NO_VIEW, async (tx) => {
      const { added } = await declare(tx, body.kinds, wanted, (missing, clashes) => {
        if (clashes.length) throw conflict(`${clashes.map((c) => `${c.id} ${c.why}`).join('; ')}. Give yours another id`);
        if ((missing.kinds.length || missing.predicates.length) && !can(p, 'closed').vocabulary) {
          throw new ApiError(403, 'forbidden', 'only a steward may add kinds and fields', undefined, { missing });
        }
      });
      if (added.kinds.length || added.predicates.length) {
        await audit.record(tx, c, { action: 'vocabulary.changed', detail: { ...(added.kinds.length ? { kinds: added.kinds } : {}), ...(added.predicates.length ? { fields: added.predicates } : {}) } });
      }
      return added;
    });
    if (added.kinds.length || added.predicates.length) vocab.invalidate();
    return c.json({ added });
  });

  app.post(SYNC_PATH, async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const body = parseSync(await json(c));
    if (p.app && p.app.source !== body.source) throw forbidden(p.app.source ? `this key writes only the source ${p.app.source}` : 'this key only reads');
    if (body.visibility === 'team') {
      if (p.app && !p.app.team) throw forbidden('this key does not write for the team');
      requireCan(p, 'team');
    }
    if (p.asTeam && body.visibility === 'me') throw forbidden('your own space is out of sight while you see what your team sees');
    const canTeam = p.graphRole !== 'member';
    const { digest } = await identity();
    return c.json(await sync(db, await vocab.get(), { actor: await accountActor(deps, p), canTeam, digest }, body));
  });

  return app;
}
