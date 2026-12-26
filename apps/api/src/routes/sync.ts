/** The writing half of docs/PROTOCOL.md: POST /v0/vocabulary and POST /v0/sync. */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { can, forbidden, requireCan, requireRole } from '../auth.js';
import { parse } from '../crm/util.js';
import { NO_VIEW } from '../db.js';
import { ApiError, badRequest, conflict, validation, type ErrorDetail } from '../errors.js';
import { identityOf } from '../identity.js';
import { parseSync, sync } from '../sync.js';
import type { Predicate } from '../vocab.js';
import { accountActor } from './accounts.js';
import { kindBody, OWN, parsePredicates, SHARED, type PredicateIn } from './vocabulary.js';

export const SYNC_PATH = '/v0/sync';

const declared = z.object({ kinds: z.array(kindBody.omit({ hidden: true })).max(50).default([]), predicates: z.array(z.unknown()).max(200).default([]) }).strict();
const covers = (p: { subject_kinds: string[] }, kind: string) => p.subject_kinds.includes(kind) || p.subject_kinds.includes('*');

/** Why a predicate the graph has cannot stand for the one declared. */
function clash(has: Predicate, want: PredicateIn): string | null {
  if ((has.object_kind === null) !== (want.object_kind == null)) return `is ${has.object_kind === null ? 'a field' : 'a link'} here`;
  if (has.object_kind !== null && has.object_kind !== '*' && has.object_kind !== want.object_kind) return `links to ${has.object_kind} here`;
  if (has.cardinality !== want.cardinality) return `holds ${has.cardinality} here`;
  const [a, b] = [has.meta.value_type ?? 'text', want.meta?.value_type ?? 'text'];
  return has.object_kind === null && a !== b ? `is of type ${a} here` : null;
}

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
      await tx`select pg_advisory_xact_lock(hashtextextended('rebox.vocabulary', 0))`;
      const rows = await tx<Predicate[]>`select id, subject_kinds, object_kind, cardinality, meta from predicate for update`;
      const has = new Map(rows.map((r) => [r.id, r]));
      const name = has.get('name');
      if (!name) throw new ApiError(409, 'needs_template', 'the owner has to pick a template first');
      const kinds = body.kinds.filter((k) => !covers(name, k.id));
      const coming = new Set(kinds.map((k) => k.id));

      const details: ErrorDetail[] = [];
      wanted.forEach((w, index) => {
        for (const kind of [...w.subject_kinds, w.object_kind]) {
          if (kind && kind !== '*' && !coming.has(kind) && !covers(name, kind)) details.push({ index, message: `${w.id}: list the kind ${kind} under kinds` });
        }
      });
      if (details.length) throw validation(details);
      const clashes = wanted.flatMap((w) => {
        const why = has.has(w.id) ? clash(has.get(w.id)!, w) : null;
        return why ? [`${w.id} ${why}`] : [];
      });
      if (clashes.length) throw conflict(`${clashes.join('; ')}. Give yours another id`);

      const fresh = wanted.filter((w) => !has.has(w.id));
      const wider = wanted.flatMap((w) => {
        const now = has.get(w.id);
        const more = now ? w.subject_kinds.filter((k) => !covers(now, k)) : [];
        return more.length ? [{ id: w.id, more }] : [];
      });
      const missing = { kinds: kinds.map((k) => k.id), predicates: [...fresh, ...wider].map((w) => w.id) };
      if (!missing.kinds.length && !missing.predicates.length) return missing;
      if (!can(p, 'closed').vocabulary) throw new ApiError(403, 'forbidden', 'only a steward may add kinds and fields', undefined, { missing });

      for (const k of kinds) {
        await tx`
          update predicate set subject_kinds = array_append(subject_kinds, ${k.id})
          where id = any(${SHARED}::text[]) and not (subject_kinds && ${[k.id, '*']}::text[])`;
        await tx`insert into kind (id, one, many) values (${k.id}, ${k.one}, ${k.many}) on conflict (id) do nothing`;
      }
      for (const w of wider) {
        await tx`
          update predicate set subject_kinds = subject_kinds || array(select k from unnest(${w.more}::text[]) k where not k = any(subject_kinds)) where id = ${w.id}`;
      }
      for (const w of fresh) {
        await tx`
          insert into predicate (id, subject_kinds, object_kind, cardinality, meta)
          values (${w.id}, ${[...new Set(w.subject_kinds)]}, ${w.object_kind ?? null}, ${w.cardinality}, ${tx.json((w.meta ?? {}) as never)})`;
      }
      await audit.record(tx, c, { action: 'vocabulary.changed', detail: { ...(missing.kinds.length ? { kinds: missing.kinds } : {}), ...(missing.predicates.length ? { fields: missing.predicates } : {}) } });
      return missing;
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
