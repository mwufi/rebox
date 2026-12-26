/**
 * Pages of blocks (CONTRACTS §27), kept as saved views of kind `@page`.
 *
 *   GET    /v0/views            the pages the caller may read
 *   GET    /v0/views/:id        one of them, with its blocks
 *   POST   /v0/views            {space, name, description?, blocks} makes one
 *   PUT    /v0/views/:id        {name, description?, blocks} replaces it
 *   POST   /v0/views/:id/undo   swaps it with what it was before the last change
 *   DELETE /v0/views/:id
 *   POST   /v0/views/run        {block, tz?, cursor?} answers one block, saved or not
 */
import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { forbidden, localIdPrefix, readView, requireCan, requireRole, TEAM_ID_PREFIX, type Principal } from '../auth.js';
import { newId, parse } from '../crm/util.js';
import type { Tx } from '../db.js';
import { badRequest, notFound } from '../errors.js';
import { forgetClaims } from '../forget.js';
import { checkPage, pageSchema, runBlock, runSchema, type Page } from '../pages.js';
import { parseLayer } from '../writer.js';
import { accountActor } from './accounts.js';

export const PAGE_KIND = '@page';
/** Of one person, or of the team. */
const MAX_PAGES = 300;
const ID = 'local:view:';
const space = z.enum(['me', 'team']);
type SpaceId = z.infer<typeof space>;

interface Row {
  view_id: string;
  layer_id: string;
  page: Page;
  previous: Page | null;
  changed_by: string | null;
  changer: string | null;
  via: string | null;
  updated_at: Date;
}
/** The part of an id that addresses and tools use. */
const shortId = (id: string) => id.slice(ID.length);
const longId = (id: string) => (id.startsWith(ID) ? id : ID + id);
const spaceOf = (layer: string): SpaceId => (layer.startsWith('firm/') ? 'team' : 'me');

const summary = (r: Row) => ({
  id: shortId(r.view_id),
  space: spaceOf(r.layer_id),
  name: r.page.name,
  ...(r.page.description ? { description: r.page.description } : {}),
  updated_at: r.updated_at.toISOString(),
  changed_by: r.changed_by && { id: r.changed_by, name: r.changer },
  /** The assistant that made the last change for them. */
  via: r.via,
});
const full = (r: Row) => ({ ...summary(r), blocks: r.page.blocks, can_undo: r.previous !== null });

const read = (tx: Tx, id?: string) => tx<Row[]>`
  select v.view_id, v.layer_id, v.page, v.previous, v.changed_by, a.name as changer, v.via, v.updated_at
  from view_page v left join account a on a.id = v.changed_by
  ${id === undefined ? tx`` : tx`where v.view_id = ${id}`} order by lower(v.page->>'name'), v.view_id limit ${2 * MAX_PAGES}`;

export function pageRoutes(deps: RouteDeps) {
  const { db, vocab, writer } = deps;
  const app = new Hono<AppEnv>();
  const json = (c: { req: { json(): Promise<unknown> } }) =>
    c.req.json().catch(() => {
      throw badRequest('body must be JSON');
    });

  /** The layer a caller's changes go to, or why they may not make any. */
  function layerFor(p: Principal, to: SpaceId): string {
    requireRole(p, 'user');
    if (p.assistant && !p.assistant.writes) throw forbidden('this assistant may only read');
    if (to === 'team') {
      requireCan(p, 'team');
      return 'firm/views';
    }
    if (p.asTeam) throw forbidden('your own space is out of sight while you see what your team sees');
    return `user/${p.viewer}/views`;
  }

  const find = async (p: Principal, id: string): Promise<Row> => {
    const [row] = await db.withView(await readView(db, p), (tx) => read(tx, longId(id)));
    if (!row) throw notFound(`no view ${id}`);
    return row;
  };

  /**
   * The page is saved before the claims that say it changed, so that whoever follows changes live reads the
   * new one. The claims go through the one writer, which checks the layer and keeps the team's history.
   */
  async function save(p: Principal, layer: string, id: string, page: Page, made: boolean): Promise<Row> {
    checkPage(page, await vocab.get());
    const actor = await accountActor(deps, p);
    if (made) {
      const [{ n }] = (await db.withView({ visible: [layer], writable: [] }, (tx) => tx`select count(*)::int as n from view_page where layer_id = ${layer}`)) as unknown as [{ n: number }];
      if (n >= MAX_PAGES) throw badRequest(`at most ${MAX_PAGES} views; delete one that is no longer used`);
    }
    const claim = (predicate: string, value: string) => ({ subject: { mint: { id, kind: 'view' } }, predicate, value, source_ref: id });
    const named = [claim('view_name', page.name), claim('view_kind', PAGE_KIND)];
    if (made) await writer.write({ layer, claims: named }, actor);
    await db.withView({ visible: [layer], writable: [layer] }, async (tx) => {
      const via = p.assistant?.name ?? null;
      const value = tx.json(page as never);
      const { count } = made
        ? await tx`insert into view_page (view_id, layer_id, page, changed_by, via) values (${id}, ${layer}, ${value}, ${p.viewer}, ${via})`
        : await tx`
            update view_page set page = ${value}, changed_by = ${p.viewer}, via = ${via}, updated_at = now(),
                   previous = case when page = ${value}::jsonb then previous else page end
            where view_id = ${id}`;
      if (!count) throw notFound(`no view ${shortId(id)}`);
    });
    const mark = createHash('sha256').update(JSON.stringify([page, Date.now()])).digest('hex').slice(0, 16);
    await writer.write({ layer, claims: [...named, claim('view_params', mark)] }, actor);
    return find(p, id);
  }

  app.get('/v0/views', async (c) => {
    const rows = await db.withView(await readView(db, c.get('principal')), (tx) => read(tx));
    return c.json({ views: rows.map((r) => ({ ...summary(r), blocks: r.page.blocks.length })) });
  });

  app.post('/v0/views/run', async (c) => {
    const { block, tz, cursor } = parse(runSchema, await json(c));
    const words = await vocab.get();
    return c.json(await db.withView(await readView(db, c.get('principal')), (tx) => runBlock(tx, words, block, { tz, cursor })));
  });

  app.post('/v0/views', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const body = (await json(c)) as Record<string, unknown> | null;
    const { space: given, ...rest } = body ?? {};
    const to = parse(z.object({ space }), { space: given }).space;
    const layer = layerFor(p, to);
    const id = `${ID}${to === 'team' ? TEAM_ID_PREFIX : localIdPrefix(p.viewer!)}${newId()}`;
    return c.json(full(await save(p, layer, id, parse(pageSchema, rest), true)), 201);
  });

  app.get('/v0/views/:id', async (c) => c.json(full(await find(c.get('principal'), c.req.param('id')))));

  app.put('/v0/views/:id', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const row = await find(p, c.req.param('id'));
    const layer = layerFor(p, spaceOf(row.layer_id));
    return c.json(full(await save(p, layer, row.view_id, parse(pageSchema, await json(c)), false)));
  });

  app.post('/v0/views/:id/undo', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const row = await find(p, c.req.param('id'));
    const layer = layerFor(p, spaceOf(row.layer_id));
    if (!row.previous) throw badRequest('there is nothing to undo');
    return c.json(full(await save(p, layer, row.view_id, row.previous, false)));
  });

  app.delete('/v0/views/:id', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const row = await find(p, c.req.param('id'));
    const layer = parseLayer(layerFor(p, spaceOf(row.layer_id)))!;
    // The page goes with its entry.
    await db.withView({ visible: [layer.id], writable: [layer.id] }, (tx) => forgetClaims(tx, layer, p.viewer!, [{ subject: row.view_id }]));
    return c.json({ deleted: shortId(row.view_id) });
  });

  return app;
}

