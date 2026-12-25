/** The server card (CONTRACTS §15). */
import { Hono } from 'hono';
import type { AppEnv, Deps } from '../app.js';
import { localIdPrefix, viewerLayers } from '../auth.js';
import { NO_VIEW } from '../db.js';
import { badRequest, conflict } from '../errors.js';
import { loadIdentity, proofText, type Identity } from '../identity.js';

export const SERVER_PATH = '/v0/server';
export const PROOF_PATH = '/v0/server/proof';

export function serverRoutes(deps: Deps) {
  const { config, db, vocab } = deps;
  const app = new Hono<AppEnv>();
  let loading: Promise<Identity> | null = null;
  const identity = () =>
    (loading ??= loadIdentity(db).catch((err: unknown) => {
      loading = null;
      throw err;
    }));

  app.get(SERVER_PATH, async (c) => {
    const p = c.get('principal');
    const { kinds } = await vocab.get();
    const canRead = config.access === 'public' || p.role !== 'anonymous';
    const you: Record<string, unknown> = { role: p.role, can_read: canRead };
    if (p.role === 'user') {
      const [account] = await db.withView(NO_VIEW, (tx) => tx<{ name: string | null }[]>`select name from account where id = ${p.viewer}`);
      you.id = p.viewer;
      you.name = account?.name ?? null;
      you.layers = await viewerLayers(db, p.viewer!);
      you.local_ids = localIdPrefix(p.viewer!);
    }
    const me = await identity();
    return c.json({
      rebox: 'v0',
      id: me.id,
      key: me.key,
      name: config.name,
      description: config.description,
      access: config.access,
      version: config.version ?? 'dev',
      ...(config.movedTo ? { moved_to: config.movedTo } : {}),
      kinds: canRead ? [...kinds].filter((k) => k !== '*').sort() : [],
      you,
    });
  });

  app.get(PROOF_PATH, async (c) => {
    const nonce = c.req.query('nonce') ?? '';
    const origin = c.req.query('origin') ?? '';
    if (!/^[0-9a-f]{32}$/.test(nonce)) throw badRequest('nonce must be 32 hex characters');
    if (!config.origins.includes(origin)) throw conflict(`this server does not answer at ${origin || 'that address'} (REBOX_ORIGINS)`);
    const me = await identity();
    return c.json({ id: me.id, key: me.key, origin, signature: me.sign(proofText(nonce, origin)) });
  });

  return app;
}
