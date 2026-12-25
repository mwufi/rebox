/** The server card (CONTRACTS §15). */
import { Hono } from 'hono';
import type { AppEnv, Deps } from '../app.js';
import { localIdPrefix, viewerLayers } from '../auth.js';
import { NO_VIEW } from '../db.js';

export const SERVER_PATH = '/v0/server';

export function serverRoutes(deps: Deps) {
  const { config, db, vocab } = deps;
  const app = new Hono<AppEnv>();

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
    return c.json({
      rebox: 'v0',
      name: config.name,
      description: config.description,
      access: config.access,
      kinds: canRead ? [...kinds].filter((k) => k !== '*').sort() : [],
      you,
    });
  });

  return app;
}
