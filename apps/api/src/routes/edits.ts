/**
 * Changing the public graph by hand (CONTRACTS §19).
 *   POST /v0/edits                   publish a change, or file it as a suggestion
 *   POST /v0/match                   whether entries from elsewhere are here already; writes nothing
 *   GET  /v0/edits                   what people changed lately
 *   POST /v0/edits/:id/undo          take a change back
 *   GET  /v0/entities/:id/history    everything that happened to one entity
 *   POST /v0/entities/:id/duplicate  say that two entries are the same thing
 *   GET  /v0/suggestions             a steward: everyone's; anyone else: their own
 *   GET  /v0/suggestions/:id         one of them, and what its new things became
 *   POST /v0/suggestions/:id/accept | decline | withdraw
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { actorId, can, forbidden, onTeam, readView, requireCan, requireRole, type Principal } from '../auth.js';
import { alreadyHere, changesBody, findExisting, noteText, prepare, publish, rehearse, showChanges, takenDownNames, type Changes, type Published } from '../changes.js';
import { NO_VIEW, type Tx, type View } from '../db.js';
import { PEOPLE_LAYER, type Author } from '../edits.js';
import { canonicalIds, entityRefs } from '../entities.js';
import { ApiError, badRequest, conflict, notFound } from '../errors.js';
import { matchEntries } from '../match.js';
import { entityHistory, findAction, recentEdits, undo } from '../history.js';
import type { Vocab } from '../vocab.js';

const STATUSES = ['open', 'accepted', 'declined', 'withdrawn'] as const;
/** One person cannot bury the queue. */
const MAX_OPEN = 100;
const PUBLIC: View = { visible: [], writable: [], allPublic: true };

const reasonBody = z.object({ reason: noteText.nullish() }).strict();
const undoBody = z.object({ note: noteText.nullish() }).strict();
const duplicateBody = z.object({ of: z.string().min(1).max(200), note: noteText.nullish() }).strict();

interface SuggestionRow {
  id: string;
  created_at: Date;
  author: string;
  changes: Changes;
  note: string | null;
  source: string | null;
  status: (typeof STATUSES)[number];
  decided_by: string | null;
  decided_at: Date | null;
  reason: string | null;
  entities: Record<string, string> | null;
  via: string | null;
}

/** A key opens the suggestions of its account only when it may make some. */
function requireSuggester(p: Principal): void {
  if (p.app?.edits === 'none') throw forbidden('this app key does not change the public graph');
}

async function present(tx: Tx, rows: readonly SuggestionRow[], vocab: Vocab) {
  const [shown, people] = await Promise.all([
    showChanges(tx, rows.map((r) => r.changes), vocab),
    tx<(Author & { avatar: string | null })[]>`
      select id, name, avatar from account where id = any(${[...new Set(rows.flatMap((r) => [r.author, r.decided_by ?? r.author]))]}::text[])`,
  ]);
  const person = (id: string) => people.find((p) => p.id === id) ?? { id, name: null, avatar: null };
  return rows.map((r, i) => ({
    id: Number(r.id),
    created_at: r.created_at.toISOString(),
    author: person(r.author),
    /** The assistant that worked it out for them. */
    via: r.via,
    note: r.note,
    source: r.source,
    status: r.status,
    decided_by: r.decided_by ? person(r.decided_by) : null,
    decided_at: r.decided_at?.toISOString() ?? null,
    reason: r.reason,
    changes: shown[i]!,
  }));
}

export type Changed = ({ published: true } & Published) | { published: false; suggestion: Awaited<ReturnType<typeof present>>[number] };

/**
 * A person's change to the public graph: written at once, or filed for a steward, as far as they may.
 * `via` is the assistant that proposed it to them.
 */
export async function changeGraph(deps: RouteDeps, p: Principal, read: () => Changes | Promise<Changes>, via: string | null = null): Promise<Changed> {
  const { db, vocab, settings } = deps;
  const allowed = can(p, (await settings.get()).writes);
  if (!allowed.suggest && !allowed.publish) throw forbidden('this graph takes changes from its editors only');
  const v = await vocab.get();
  const change = prepare(await read(), v);
  const found = await db.withView(PUBLIC, (tx) => findExisting(tx, change, v));
  if (found.size) throw alreadyHere(found);
  // Members are not told: they could use it to find out who was taken down.
  if (onTeam(p) && !change.taken_down) {
    const names = await db.withView(PUBLIC, (tx) => takenDownNames(tx, change, v));
    if (names.length) throw new ApiError(409, 'taken_down', `${names.join(', ')}: an entry with this name was removed for good. Add it only if you know this is not the same one`);
  }
  if (allowed.publish) return { published: true, ...(await publish(deps, v, change, { userId: p.viewer!, meta: { via } })) };

  if (!change.note && !change.source) throw badRequest('say where this comes from: a source address or a note');
  await rehearse(deps, v, change, p.viewer!);
  const suggestion = await db.withView(PUBLIC, async (tx) => {
    await tx`select 1 from account where id = ${p.viewer} for update`;
    const [{ n } = { n: 0 }] = await tx<{ n: number }[]>`select count(*)::int as n from suggestion where author = ${p.viewer} and status = 'open'`;
    if (n >= MAX_OPEN) throw conflict(`you have ${n} suggestions waiting; wait until some are decided`);
    const rows = await tx<SuggestionRow[]>`
      insert into suggestion (author, changes, note, source, via)
      values (${p.viewer}, ${tx.json(change as never)}, ${change.note ?? null}, ${change.source ?? null}, ${via}) returning *`;
    return (await present(tx, rows, v))[0]!;
  });
  return { published: false, suggestion };
}

export function editRoutes(deps: RouteDeps) {
  const { db, vocab, settings } = deps;
  const app = new Hono<AppEnv>();

  async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
    const raw: unknown = await c.req.json().catch(() => {
      throw badRequest('body must be JSON');
    });
    const r = schema.safeParse(raw);
    if (!r.success) throw badRequest(r.error.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; '));
    return r.data;
  }
  const page = (c: Context) => {
    const before = c.req.query('before') || null;
    if (before && !/^\d{1,18}$/.test(before)) throw badRequest('before: not a cursor from this list');
    const limit = Number(c.req.query('limit') || 50);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw badRequest('limit must be 1 to 200');
    return { before, limit };
  };
  const numericId = (c: Context) => {
    const id = c.req.param('id')!;
    if (!/^\d{1,18}$/.test(id)) throw notFound('no such suggestion');
    return id;
  };

  app.post('/v0/edits', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const done = await changeGraph(deps, p, () => body(c, changesBody));
    return c.json(done, done.published ? 200 : 202);
  });

  app.post('/v0/match', async (c) => {
    const raw = await body(c, z.unknown());
    return c.json(await db.withView(PUBLIC, async (tx) => matchEntries(tx, await vocab.get(), raw)));
  });

  app.get('/v0/edits', async (c) => {
    const at = page(c);
    const by = c.req.query('by') || null;
    return c.json(await db.withView(await readView(db, c.get('principal')), (tx) => recentEdits(tx, at, by)));
  });

  app.get('/v0/entities/:id/history', async (c) => {
    const at = page(c);
    return c.json(
      await db.withView(await readView(db, c.get('principal')), async (tx) => {
        const id = (await canonicalIds(tx, [c.req.param('id')])).get(c.req.param('id'));
        if (!id) throw notFound(`entity ${c.req.param('id')} not found`);
        return entityHistory(tx, id, at);
      }),
    );
  });

  app.post('/v0/edits/:id/undo', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const { note } = await body(c, undoBody);
    const id = c.req.param('id');
    const { visible } = await readView(db, p);
    const { layer, actor, undone } = await db.withView({ visible, writable: [] }, (tx) => findAction(tx, id));
    const allowed = can(p, (await settings.get()).writes);
    if (layer === PEOPLE_LAYER ? !(allowed.review || (allowed.publish && actor === p.viewer)) : !allowed.team) {
      throw forbidden('only a steward, or the person who made it, may undo this');
    }
    if (undone) throw conflict('this has already been undone');
    return c.json(await db.withView({ visible, writable: [layer] }, (tx) => undo(tx, id, layer, p.viewer!, note ?? null)));
  });

  app.post('/v0/entities/:id/duplicate', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    if (!can(p, (await settings.get()).writes).suggest) throw forbidden('this graph takes changes from its editors only');
    const { of, note } = await body(c, duplicateBody);
    return c.json(
      await db.withView(PUBLIC, async (tx) => {
        const canon = await canonicalIds(tx, [c.req.param('id'), of]);
        const ids = [...new Set([canon.get(c.req.param('id')), canon.get(of)])].sort();
        if (ids.includes(undefined)) throw notFound('both must be on the public graph');
        if (ids.length < 2) throw conflict('these are already one entry');
        const [a, b] = ids as [string, string];
        const refs = await entityRefs(tx, [a, b]);
        if (refs.get(a)!.kind !== refs.get(b)!.kind) throw badRequest('only two entries of the same kind can be the same thing');
        await tx`select pg_advisory_xact_lock(hashtextextended(${`${a} ${b}`}, 0))`;
        const [open] = await tx<{ id: string }[]>`select id from review_item where status = 'open' and entity_ids = ${[a, b]}::text[]`;
        if (open) return { review_id: Number(open.id) };
        await tx`select 1 from account where id = ${p.viewer} for update`;
        const [{ n } = { n: 0 }] = await tx<{ n: number }[]>`
          select count(*)::int as n from review_item where status = 'open' and evidence -> 0 ->> 'by' = ${p.viewer}`;
        if (n >= MAX_OPEN) throw conflict(`you have ${n} reports waiting; wait until some are decided`);
        const [made] = await tx<{ id: string }[]>`
          insert into review_item (kind, entity_ids, reason, evidence)
          values ('possible_duplicate', ${[a, b]}::text[], ${note ?? 'reported as the same'}, ${tx.json([{ by: p.viewer!, note: note ?? null }])}) returning id`;
        return { review_id: Number(made!.id) };
      }),
      201,
    );
  });

  app.get('/v0/suggestions', async (c) => {
    const p = c.get('principal');
    if (p.role !== 'user') requireCan(p, 'review');
    requireSuggester(p);
    const status = c.req.query('status') || 'open';
    if (!(STATUSES as readonly string[]).includes(status)) throw badRequest(`status must be one of ${STATUSES.join(', ')}`);
    const everyone = can(p, 'closed').review && c.req.query('mine') !== 'true';
    const { limit, before } = page(c);
    return c.json(
      await db.withView(PUBLIC, async (tx) => {
        const rows = await tx<SuggestionRow[]>`
          select * from suggestion where status = ${status} and (${everyone} or author = ${p.viewer})
            and (${before}::bigint is null or id < ${before}::bigint)
          order by id desc limit ${limit}`;
        return { suggestions: await present(tx, rows, await vocab.get()), next: rows.length === limit ? rows.at(-1)!.id : null };
      }),
    );
  });

  app.get('/v0/suggestions/:id', async (c) => {
    const p = c.get('principal');
    if (p.role !== 'user') requireCan(p, 'review');
    requireSuggester(p);
    const id = numericId(c);
    return c.json(
      await db.withView(PUBLIC, async (tx) => {
        const row = await load(tx, id);
        if (row.author !== p.viewer && !can(p, 'closed').review) throw notFound('no such suggestion');
        return { ...(await present(tx, [row], await vocab.get()))[0]!, entities: row.entities };
      }),
    );
  });

  /** Marks an open suggestion as decided; a second decision, or one that lost a race, is a 409. */
  async function decide(tx: Tx, id: string, status: SuggestionRow['status'], by: string, reason: string | null = null) {
    const done = await tx`
      update suggestion set status = ${status}, decided_by = ${by}, decided_at = now(), reason = ${reason} where id = ${id} and status = 'open'`;
    if (done.count !== 1) throw conflict('this suggestion has already been decided');
  }
  const load = async (tx: Tx, id: string): Promise<SuggestionRow> => {
    const [row] = await tx<SuggestionRow[]>`select * from suggestion where id = ${id}`;
    if (!row) throw notFound('no such suggestion');
    return row;
  };
  const answer = async (id: string) => db.withView(PUBLIC, async (tx) => (await present(tx, [await load(tx, id)], await vocab.get()))[0]!);

  app.post('/v0/suggestions/:id/accept', async (c) => {
    const p = c.get('principal');
    requireCan(p, 'review');
    const id = numericId(c);
    const v = await vocab.get();
    const { row, use } = await db.withView(PUBLIC, async (tx) => {
      const row = await load(tx, id);
      return { row, use: await findExisting(tx, row.changes, v) };
    });
    if (row.status !== 'open') throw conflict('this suggestion has already been decided');
    const { entities, action } = await publish(deps, v, row.changes, {
      userId: row.author,
      meta: { suggestion: id, approvedBy: actorId(p), via: row.via },
      use,
      then: async (tx, _, made) => {
        await decide(tx, id, 'accepted', actorId(p));
        await tx`update suggestion set entities = ${tx.json(made)} where id = ${id}`;
      },
    });
    return c.json({ ...(await answer(id)), entities, action });
  });

  app.post('/v0/suggestions/:id/decline', async (c) => {
    const p = c.get('principal');
    requireCan(p, 'review');
    const id = numericId(c);
    const { reason } = await body(c, reasonBody);
    await db.withView(NO_VIEW, async (tx) => {
      await load(tx, id);
      await decide(tx, id, 'declined', actorId(p), reason ?? null);
    });
    return c.json(await answer(id));
  });

  app.post('/v0/suggestions/:id/withdraw', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    requireSuggester(p);
    const id = numericId(c);
    await db.withView(NO_VIEW, async (tx) => {
      if ((await load(tx, id)).author !== p.viewer) throw notFound('no such suggestion');
      await decide(tx, id, 'withdrawn', p.viewer);
    });
    return c.json(await answer(id));
  });

  return app;
}

/** How many decisions wait for a steward: suggestions, entries that may be the same, removal requests. */
export async function waiting(tx: Tx): Promise<number> {
  const [row] = await tx<{ n: number }[]>`
    select ((select count(*) from suggestion where status = 'open') + (select count(*) from review_item where status = 'open')
            + (select count(*) from removal where status in ('open', 'held')))::int as n`;
  return row!.n;
}
