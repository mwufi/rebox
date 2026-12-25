/** The server card (CONTRACTS §15). */
import { Hono } from 'hono';
import type { AppEnv, Deps } from '../app.js';

export const SERVER_PATH = '/v0/server';

export function serverRoutes(deps: Deps) {
  const { config, vocab } = deps;
  const app = new Hono<AppEnv>();

  app.get(SERVER_PATH, async (c) => {
    const p = c.get('principal');
    const { kinds } = await vocab.get();
    const canRead = config.access === 'public' || p.role !== 'anonymous';
    return c.json({
      rebox: 'v0',
      name: config.name,
      description: config.description,
      access: config.access,
      kinds: canRead ? [...kinds].filter((k) => k !== '*').sort() : [],
      you: { role: p.role, can_read: canRead },
    });
  });

  return app;
}
