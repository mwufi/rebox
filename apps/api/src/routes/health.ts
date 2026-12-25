/**
 * For whoever runs the server (CONTRACTS §51).
 *   GET  /v0/admin/health       what is wrong, the last backup, free disk
 *   POST /v0/admin/health/test  sends a test message to REBOX_ALERT_URL
 */
import { Hono } from 'hono';
import type { AppEnv, RouteDeps } from '../app.js';
import { requireCan } from '../auth.js';
import { conflict } from '../errors.js';
import { checkHealth, sendAlert } from '../health.js';

export function healthRoutes({ audit, db, config, settings }: RouteDeps) {
  const app = new Hono<AppEnv>();

  app.get('/v0/admin/health', async (c) => {
    requireCan(c.get('principal'), 'manage');
    return c.json(await checkHealth(db, config));
  });

  app.post('/v0/admin/health/test', async (c) => {
    requireCan(c.get('principal'), 'manage');
    const url = config.watch?.alertUrl;
    if (!url) throw conflict('REBOX_ALERT_URL is not set');
    try {
      await sendAlert(url, `${(await settings.get()).name} (${config.origins[0]})\nThis is a test. Alerts about this server arrive here.`);
    } catch (err) {
      throw conflict(`the test message did not arrive: ${err instanceof Error ? err.message : String(err)}`);
    }
    await audit.note(c, { action: 'alert.tested' });
    return c.json({ sent: true });
  });

  return app;
}
