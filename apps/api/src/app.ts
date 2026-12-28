/** The Hono app: middleware (request id, JSON logs, auth, CORS), routes, static explorer. */
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { requestId, type RequestIdVariables } from 'hono/request-id';
import { callerAddress, originOf } from './address.js';
import { actorOf, createAudit, type Audit } from './audit.js';
import { authenticate, forbidden, isMember, unauthorized, type Principal } from './auth.js';
import type { Config } from './config.js';
import { connectRoutes } from './connect/routes.js';
import { crmRoutes } from './crm/routes.js';
import type { Db } from './db.js';
import { ApiError, badRequest, notFound } from './errors.js';
import { createLimiter } from './limits.js';
import { createLive, type Live } from './live.js';
import { accountRoutes } from './routes/accounts.js';
import { adminRoutes } from './routes/admin.js';
import { editRoutes } from './routes/edits.js';
import { auditRoutes } from './routes/audit.js';
import { assistantRoutes } from './routes/assistants.js';
import { allowedToApps, appRoutes } from './routes/apps.js';
import { copyRoutes } from './routes/copy.js';
import { healthRoutes } from './routes/health.js';
import { internalRoutes } from './routes/internal.js';
import { MCP_PATH, MCP_PATHS, mcpRoutes } from './mcp/routes.js';
import { assistantSignInRoutes, RESOURCE_PATH } from './mcp/signin.js';
import { importRoutes } from './routes/imports.js';
import { inviteRoutes } from './routes/invites.js';
import { LIVE_PATH, liveRoutes } from './routes/live.js';
import { SYNC_PATH, syncRoutes } from './routes/sync.js';
import { questionRoutes } from './routes/questions.js';
import { readRoutes } from './routes/read.js';
import { monitorRoutes } from './routes/monitors.js';
import { pageRoutes } from './routes/pages.js';
import { proposalRoutes } from './routes/proposals.js';
import { removalRoutes } from './routes/removals.js';
import { PROOF_PATH, SERVER_PATH, serverRoutes } from './routes/server.js';
import { shareRoutes } from './routes/shares.js';
import { settingsRoutes } from './routes/settings.js';
import { signInRoutes } from './routes/signin.js';
import { templateRoutes } from './routes/templates.js';
import { timelineRoutes } from './routes/timeline.js';
import { upstreamRoutes } from './routes/upstreams.js';
import { vocabularyRoutes } from './routes/vocabulary.js';
import { wikiRoutes } from './routes/wiki.js';
import { workerRoutes } from './routes/workers.js';
import { createSettings, type SettingsCache } from './settings.js';
import type { VocabCache } from './vocab.js';
import type { WikiSettings } from './wiki/model.js';
import type { Writer } from './writer.js';

export interface Deps {
  config: Config;
  db: Db;
  vocab: VocabCache;
  writer: Writer;
  /** Static explorer build; served only if the directory exists. */
  publicDir?: string | null;
  log?: (line: Record<string, unknown>) => void;
  /** Tells open streams of changes; made here when the caller does not need to stop it. */
  live?: Live;
  /** Wiki generation (S10); absent = disabled. */
  wiki?: WikiSettings;
}

/** Deps plus what createApp makes from them. */
export interface RouteDeps extends Deps {
  live: Live;
  settings: SettingsCache;
  audit: Audit;
}

/** `inside`: set on the requests that answer an assistant's question, which carry who is asking. No request from outside can have it. */
export type AppEnv = { Variables: RequestIdVariables & { principal: Principal }; Bindings: { inside?: Principal } };

const API_PREFIXES = ['/v0', '/internal', '/health', MCP_PATH, '/.well-known'];
/** What a private graph still answers without a token: its card, and the way in. */
const isOpenPath = (path: string) => ['/health', SERVER_PATH, PROOF_PATH, '/v0/setup'].includes(path) || path.startsWith('/v0/auth/') || path.startsWith('/.well-known/');
const isApiPath = (path: string) => API_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));

/**
 * What the explorer's page may load. It talks to any graph and shows their pictures, so `connect-src`
 * and `img-src` are open; scripts come only from this server, plus the inline ones in its own index.html.
 */
export function explorerPolicy(indexHtml: string): string {
  const inline = [...indexHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(
    (m) => `'sha256-${createHash('sha256').update(m[1]!).digest('base64')}'`,
  );
  return [
    "default-src 'self'",
    `script-src ${["'self'", ...inline].join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    'img-src * data: blob:',
    "font-src 'self' data:",
    'connect-src * http: https:',
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function createApp(given: Deps) {
  const log = given.log ?? ((line: Record<string, unknown>) => process.stdout.write(`${JSON.stringify(line)}\n`));
  const deps: RouteDeps = { ...given, live: given.live ?? createLive(given.db), settings: createSettings(given.db, given.config), audit: createAudit(given.db, given.config, log) };
  const app = new Hono<AppEnv>();
  const limiter = deps.config.limits ? createLimiter(deps.config.trustProxy) : null;

  app.use(requestId());
  app.use(async (c, next) => {
    const start = performance.now();
    await next();
    log({
      at: new Date().toISOString(),
      level: c.res.status >= 500 ? 'error' : 'info',
      req_id: c.get('requestId'),
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      actor: actorOf(c.get('principal')),
      ...(c.get('principal')?.assistant ? { assistant: c.get('principal').assistant!.id } : {}),
      address: callerAddress(c, deps.config.trustProxy),
      ms: Math.round((performance.now() - start) * 10) / 10,
    });
  });
  // CORS * for /v0/* (CONTRACTS §15).
  app.use('/v0/*', cors({ origin: '*', allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], exposeHeaders: ['Retry-After'], maxAge: 600 }));
  app.use(`${MCP_PATH}/*`, cors({ origin: '*', allowMethods: ['POST'], exposeHeaders: ['Retry-After', 'WWW-Authenticate'], maxAge: 600 }));
  app.use('/.well-known/oauth-*', cors({ origin: '*', allowMethods: ['GET'], maxAge: 600 }));
  app.use(`${MCP_PATH}/*`, bodyLimit({ maxSize: 128 * 1024 }));
  app.use('/auth/*', bodyLimit({ maxSize: 16 * 1024 }));
  app.use('/internal/*', bodyLimit({ maxSize: 16 * 1024 * 1024 }));
  const [large, usual] = [bodyLimit({ maxSize: 2 * 1024 * 1024 }), bodyLimit({ maxSize: 256 * 1024 })];
  app.use('/v0/*', (c, next) => (c.req.path === SYNC_PATH ? large : usual)(c, next));
  app.use('*', async (c, next) => {
    c.header('x-content-type-options', 'nosniff');
    // An answer made for one person must not be kept and handed to the next by anything in between.
    if (isApiPath(c.req.path) && c.req.header('authorization')) c.header('cache-control', 'no-store');
    if (isApiPath(c.req.path)) {
      const inside = c.env?.inside;
      const principal = inside ?? await authenticate(
        deps.config,
        { authorization: c.req.header('authorization'), viewer: c.req.header('x-rebox-viewer'), see: c.req.header('x-rebox-see') },
        deps.db,
        c.req.path === LIVE_PATH,
      );
      c.set('principal', principal);
      if (principal.app && !allowedToApps(c.req.method, c.req.path)) throw forbidden('an app key does not open this (docs/PROTOCOL.md)');
      if (principal.assistant && !inside && !MCP_PATHS.includes(c.req.path)) throw forbidden(`an assistant's key works at ${MCP_PATH} only`);
      const wait = inside ? 0 : (limiter?.check(c, principal) ?? 0);
      if (wait > 0) {
        c.header('Retry-After', String(wait));
        return c.json({ error: 'rate_limited', message: `too many requests; try again in ${wait} second${wait === 1 ? '' : 's'}`, retry_after: wait }, 429);
      }
      if (!isMember(principal) && !isOpenPath(c.req.path) && (await deps.settings.get()).access === 'private') throw unauthorized();
    }
    await next();
  });

  app.get('/health', async (c) => {
    const ok = await deps.db.ping();
    return c.json({ ok, db: ok }, ok ? 200 : 503);
  });
  app.route('/', serverRoutes(deps));
  app.route('/', healthRoutes(deps));
  app.route('/', auditRoutes(deps));
  app.route('/', settingsRoutes(deps));
  app.route('/', shareRoutes(deps));
  app.route('/', signInRoutes({ ...deps, log }));
  app.route('/', inviteRoutes(deps));
  app.route('/', readRoutes(deps));
  app.route('/', timelineRoutes(deps));
  app.route('/', editRoutes(deps));
  app.route('/', importRoutes(deps));
  app.route('/', removalRoutes(deps));
  app.route('/', wikiRoutes({ ...deps, log }));
  app.route('/', internalRoutes(deps));
  app.route('/', adminRoutes(deps));
  app.route('/', vocabularyRoutes(deps));
  app.route('/', templateRoutes(deps));
  app.route('/', questionRoutes(deps));
  app.route('/', accountRoutes(deps));
  app.route('/', workerRoutes(deps));
  app.route('/', crmRoutes(deps));
  app.route('/', pageRoutes(deps));
  app.route('/', monitorRoutes({ ...deps, log }));
  app.route('/', assistantRoutes(deps));
  app.route('/', proposalRoutes(deps));
  app.route('/', appRoutes(deps));
  app.route('/', syncRoutes(deps));
  app.route('/', liveRoutes(deps));
  app.route('/', copyRoutes(deps));
  app.route('/', upstreamRoutes(deps));
  app.route('/', mcpRoutes(deps, (path, init, env) => app.request(path, init, env)));
  app.route('/', assistantSignInRoutes(deps));
  app.route('/', connectRoutes(deps));

  const dir = deps.publicDir;
  if (dir && existsSync(dir) && statSync(dir).isDirectory()) {
    const indexPath = join(dir, 'index.html');
    let policy: { of: string; value: string } | null = null;
    app.use('*', async (c, next) => {
      if (!isApiPath(c.req.path) && !c.req.path.startsWith('/auth/') && existsSync(indexPath)) {
        const html = await readFile(indexPath, 'utf8');
        if (policy?.of !== html) policy = { of: html, value: explorerPolicy(html) };
        c.header('content-security-policy', policy.value);
        c.header('x-frame-options', 'DENY');
        c.header('referrer-policy', 'no-referrer');
      }
      await next();
    });
    app.use('*', async (c, next) => (isApiPath(c.req.path) ? next() : serveStatic({ root: dir })(c, next)));
    // SPA fallback: any non-API GET that matched no file gets index.html.
    app.get('*', async (c, next) => {
      if (isApiPath(c.req.path) || !existsSync(indexPath)) return next();
      return c.html(await readFile(indexPath, 'utf8'));
    });
  }

  app.notFound(() => {
    throw notFound('no such route');
  });
  app.onError(async (err, c) => {
    if (err instanceof ApiError) {
      await deps.audit.refused(c, err);
      // How an assistant learns where to send the person to sign in.
      if (err.status === 401 && MCP_PATHS.includes(c.req.path)) {
        c.header('www-authenticate', `Bearer ${c.req.header('authorization') ? 'error="invalid_token", ' : ''}resource_metadata="${originOf(c, deps.config)}${RESOURCE_PATH}${c.req.path}"`);
      }
      return c.json(err.body(), err.status);
    }
    const e = err as { status?: number; message?: string; code?: string };
    // Hono's own HTTPExceptions (e.g. body-limit 413).
    if (typeof e.status === 'number' && e.status >= 400 && e.status < 500) {
      return c.json({ error: 'http', message: e.message ?? 'bad request' }, e.status as 413);
    }
    // Postgres keeps no NUL character in text or jsonb.
    if (e.code === '22021' || e.code === '22P05') return c.json(badRequest('text has a character that cannot be stored').body(), 400);
    // Stopped by statement_timeout.
    if (e.code === '57014') {
      log({ at: new Date().toISOString(), level: 'warn', req_id: c.get('requestId'), error: 'statement timeout', path: c.req.path });
      return c.json({ error: 'timeout', message: 'this took too long and was stopped; narrow it down and try again' }, 503);
    }
    log({ at: new Date().toISOString(), level: 'error', req_id: c.get('requestId'), error: String(err), stack: (err as Error).stack });
    return c.json({ error: 'internal', message: 'internal error', request_id: c.get('requestId') }, 500);
  });

  return app;
}
