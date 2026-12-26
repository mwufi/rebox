/** Personal lists stay private. Only a reviewed snapshot can be read with a link. */
import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { forbidden, requireRole, sha256Hex } from '../auth.js';
import type { Tx } from '../db.js';
import { canonicalIds, entityRefs } from '../entities.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { foldFacts } from '../fold.js';
import { identityOf } from '../identity.js';

const request = z
  .object({
    list: z
      .string()
      .regex(/^local:list:[a-z0-9-]+$/)
      .max(200),
    action: z.enum(['preview', 'share', 'revoke']),
    revision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
const link = z.object({ token: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
const publicView = { visible: [], writable: [], allPublic: true };

async function publicEntries(tx: Tx, ids: string[]) {
  const canonical = await canonicalIds(tx, ids);
  const unique = [...new Set(canonical.values())].filter((id) => id.startsWith('rbx:'));
  const refs = await entityRefs(tx, unique);
  return unique
    .flatMap((id) => {
      const e = refs.get(id);
      if (!e || e.kind === 'list') return [];
      // No private overrides, external avatar requests, source refs, notes or author identities.
      return [{ id, kind: e.kind, name: e.name }];
    })
    .sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id));
}

export function shareRoutes({ db, settings, audit }: RouteDeps) {
  const app = new Hono<AppEnv>();
  const identity = identityOf(db);

  app.post('/v0/me/list-share', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const q = request.safeParse(await c.req.json().catch(() => null));
    if (!q.success) throw badRequest('Choose a list and an action.');
    if (p.asTeam) throw forbidden('Switch back to your own view to share a list.');
    const { list, action, revision } = q.data;
    const owner = p.viewer!;
    const layer = `user/${owner}/lists`;
    const view = { visible: [layer], writable: [layer], allPublic: true };
    c.header('Cache-Control', 'no-store');
    if (action === 'revoke') {
      await db.withView(view, async (tx) => {
        const removed = await tx`delete from list_share where list_id = ${list} and owner = ${owner} returning 1`;
        if (removed.length) await audit.record(tx, c, { action: 'list.revoked' });
      });
      return c.json({ revoked: true });
    }
    const key = await identity();
    const tokenFor = (nonce: string) => key.digest(`list-share-v1|${nonce}`);
    const access = (await settings.get()).access;
    const current = await db.withView(view, async (tx) => {
      const [own] = await tx`select 1 from entity where id = ${list} and kind = 'list' and home_layer = ${layer}`;
      if (!own) throw notFound();
      const facts = await foldFacts(tx, { roots: [list], dir: 'out', predicates: ['name', 'includes', 'includes_remote'] });
      const title = facts.find((f) => f.predicate === 'name')?.value;
      if (typeof title !== 'string' || !title.trim()) throw notFound();
      const ids = [...new Set(facts.flatMap((f) => (f.predicate === 'includes' && f.other?.startsWith('rbx:') ? [f.other] : [])))];
      const [shared] = await tx<{ nonce: string; title: string; entries: string[]; shared_at: Date }[]>`
        select nonce, title, entries, shared_at from list_share where list_id = ${list} and owner = ${owner}`;
      return { title, ids, shared, total: facts.filter((f) => f.predicate !== 'name').length };
    });
    const { title, shared } = current;
    if (current.ids.length > 1000) throw badRequest('A shared list can have up to 1,000 public entries.');
    const entries = await db.withView(publicView, (tx) => publicEntries(tx, current.ids));
    const ids = entries.map((e) => e.id).sort();
    const version = key.digest(JSON.stringify([list, title, ids, access, shared?.nonce]));
    const snapshot = { title, entries, access, omitted: current.total - entries.length };
    if (action === 'preview') {
      const changed = !!shared && (shared.title !== title || JSON.stringify(shared.entries) !== JSON.stringify(ids));
      return c.json({ ...snapshot, revision: version, changed, token: shared ? tokenFor(shared.nonce) : null, shared_at: shared?.shared_at ?? null });
    }
    if (!entries.length) throw badRequest('Add a public entry from this graph first.');
    if (version !== revision) throw conflict('The list or its access changed. Review it again before sharing.');
    const nonce = shared?.nonce ?? randomBytes(32).toString('hex');
    const token = tokenFor(nonce);
    const result = await db.withView(view, async (tx) => {
      const [exists] = await tx`select 1 from entity where id = ${list} and home_layer = ${layer} for update`;
      if (!exists) throw notFound();
      const [row] = shared
        ? await tx`update list_share set title = ${title}, entries = ${ids}::text[], shared_at = now()
                    where list_id = ${list} and nonce = ${nonce} returning shared_at`
        : await tx`insert into list_share(list_id,owner,layer_id,nonce,verifier,title,entries)
                   values (${list},${owner},${layer},${nonce},${sha256Hex(token)},${title},${ids}::text[])
                   on conflict do nothing returning shared_at`;
      if (!row) throw conflict('The link changed. Open Share again.');
      await audit.record(tx, c, { action: 'list.shared', detail: { count: ids.length, updated: !!shared } });
      return row;
    });
    return c.json({ ...snapshot, token, shared_at: result.shared_at, changed: false });
  });

  app.post('/v0/shared-list', async (c) => {
    c.header('Cache-Control', 'no-store');
    const q = link.safeParse(await c.req.json().catch(() => null));
    if (!q.success) throw notFound();
    const verifier = sha256Hex(q.data.token);
    return c.json(
      await db.withView(publicView, async (tx) => {
        await tx`select set_config('rebox.list_verifier', ${verifier}, true)`;
        const [row] = await tx<{ title: string; entries: string[]; shared_at: Date }[]>`
        select s.title, s.entries, s.shared_at from list_share s
        join account a on a.id = s.owner and a.status = 'active' where s.verifier = ${verifier}`;
        if (!row) throw notFound('The link is no longer available.');
        return { title: row.title, shared_at: row.shared_at, entries: await publicEntries(tx, row.entries) };
      }),
    );
  });
  return app;
}
