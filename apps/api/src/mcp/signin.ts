/**
 * How an assistant signs in instead of being given a key (CONTRACTS §23): OAuth 2.1 as MCP asks for it.
 * The program is known by the https address that describes it, so none is registered here. The person
 * says yes in the explorer at /connect, where they are signed in already.
 *   GET  /.well-known/oauth-*                what the program reads first
 *   POST /v0/assistant-requests              who asks, for the page
 *   POST /v0/assistant-requests/approve      yes, seeing this much → where to go back to
 *   POST /v0/auth/assistant                  the program collects its token, and later the next one
 */
import { createHash, randomBytes } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { originOf } from '../address.js';
import type { AppEnv, RouteDeps } from '../app.js';
import { newAssistantId, newAssistantKey, requireCan, requireRole, sha256Hex, tokenEquals } from '../auth.js';
import { readLink } from '../connect/fetch.js';
import { parse } from '../crm/util.js';
import { NO_VIEW, type Tx } from '../db.js';
import { ApiError, badRequest } from '../errors.js';
import { choice, IDLE_DAYS, makeRoom } from '../routes/assistants.js';
import { MCP_PATH, MCP_PATHS } from './routes.js';

export const RESOURCE_PATH = '/.well-known/oauth-protected-resource';
const TOKEN_PATH = '/v0/auth/assistant';
const CODE_MINUTES = 5;
const TOKEN_MINUTES = 60;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const request = z.object({
  client_id: z.string().max(2000),
  redirect_uri: z.string().max(2000),
  response_type: z.literal('code'),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'must be the base64url sha256 of a verifier'),
  code_challenge_method: z.literal('S256'),
  state: z.string().max(4000).optional(),
  resource: z.string().max(2000).optional(),
});
type Request = z.infer<typeof request>;
const askBody = z.object({ request }).strict();
const approveBody = z.object({ request, choice }).strict();

const description = z.object({ client_id: z.string(), client_name: z.string(), redirect_uris: z.array(z.string()).max(100) });

const isLoopback = (u: URL) => u.protocol === 'http:' && LOOPBACK.has(u.hostname);
/** A program on the person's computer listens on whichever port is free (RFC 8252). */
function sameButPort(a: URL, b: string): boolean {
  if (!URL.canParse(b)) return false;
  const u = new URL(b);
  return isLoopback(u) && u.hostname === a.hostname && u.pathname === a.pathname && u.search === a.search;
}

interface Program {
  /** The site that vouches for it. Its name is only what it calls itself. */
  from: string;
  name: string;
  /** The answer goes to this computer, where any program can say that it is this one. */
  local: boolean;
}

export function assistantSignInRoutes({ audit, config, db }: RouteDeps) {
  const app = new Hono<AppEnv>();

  app.on('GET', [RESOURCE_PATH, ...MCP_PATHS.map((p) => RESOURCE_PATH + p)], (c) => {
    const origin = originOf(c, config);
    return c.json({ resource: origin + (c.req.path.slice(RESOURCE_PATH.length) || MCP_PATH), authorization_servers: [origin], bearer_methods_supported: ['header'] });
  });

  app.get('/.well-known/oauth-authorization-server', (c) => {
    const origin = originOf(c, config);
    return c.json({
      issuer: origin,
      authorization_endpoint: `${origin}/connect`,
      token_endpoint: origin + TOKEN_PATH,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
  });

  const isOurs = (resource: string | undefined) => !resource || config.origins.some((o) => MCP_PATHS.some((p) => resource === o + p));

  /** Reads what the program's address says about it, and checks that the answer goes where that says. */
  async function programOf(r: Request): Promise<Program> {
    if (!isOurs(r.resource)) throw badRequest('this request is for another graph');
    const unknown = () => badRequest('this program does not say who it is, so it cannot be connected');
    const id = URL.canParse(r.client_id) ? new URL(r.client_id) : null;
    if (!id || id.href !== r.client_id || r.client_id.includes('#') || id.username || id.password || id.pathname === '/') throw unknown();
    const read = await readLink(r.client_id, config.env === 'dev', { bytes: 16 * 1024, redirects: 0, ms: 5000 })
      .then((text) => description.safeParse(JSON.parse(text)))
      .catch(() => null);
    if (!read?.success || read.data.client_id !== r.client_id) throw unknown();
    const back = URL.canParse(r.redirect_uri) ? new URL(r.redirect_uri) : null;
    const local = !!back && isLoopback(back);
    const known = back && (local
      ? read.data.redirect_uris.some((u) => sameButPort(back, u))
      : read.data.redirect_uris.includes(r.redirect_uri) && back.protocol === 'https:' && back.origin === id.origin);
    if (!known) throw badRequest('this request would send the answer to an address that is not the program’s own');
    return { from: id.host, name: read.data.client_name.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 60).trim() || id.host, local };
  }

  const answer = (c: Context, r: Request, what: Record<string, string>) => {
    const back = new URL(r.redirect_uri);
    for (const [k, v] of Object.entries({ ...what, ...(r.state === undefined ? {} : { state: r.state }), iss: originOf(c, config) })) back.searchParams.set(k, v);
    return back.href;
  };

  app.post('/v0/assistant-requests', async (c) => {
    requireRole(c.get('principal'), 'user');
    const { request } = parse(askBody, await c.req.json().catch(() => null));
    return c.json({ ...(await programOf(request)), decline: answer(c, request, { error: 'access_denied' }) });
  });

  app.post('/v0/assistant-requests/approve', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const { request, choice } = parse(approveBody, await c.req.json().catch(() => null));
    if (choice.sees === 'team') requireCan(p, 'team');
    const { from, local } = await programOf(request);
    const id = newAssistantId();
    const code = randomBytes(32).toString('base64url');
    await db.withView(NO_VIEW, async (tx) => {
      await makeRoom(tx, p.viewer!);
      await tx`insert into assistant ${tx({
        id,
        account_id: p.viewer!,
        ...choice,
        client: request.client_id,
        local,
        code_hash: sha256Hex(code),
        redirect_uri: request.redirect_uri,
        challenge: request.code_challenge,
        expires_at: new Date(Date.now() + CODE_MINUTES * 60_000),
      })}`;
      await audit.record(tx, c, { action: 'assistant.connected', target: id, detail: { ...choice, from: local ? 'localhost' : from } });
    });
    return c.json({ go: answer(c, request, { code }) });
  });

  /** The pair it uses from now on. The one before stops working. */
  async function nextPair(tx: Tx, id: string) {
    const token = newAssistantKey(id);
    const refresh = newAssistantKey(id, 'rbxr');
    await tx`
      update assistant set token_hash = ${token.hash}, expires_at = now() + ${TOKEN_MINUTES} * interval '1 minute', refresh_hash = ${refresh.hash}, refresh_unused = true,
             code_hash = null, redirect_uri = null, challenge = null
      where id = ${id}`;
    return { access_token: token.key, token_type: 'Bearer', expires_in: TOKEN_MINUTES * 60, refresh_token: refresh.key };
  }

  /** A code works once, whatever comes of it. */
  async function collect(tx: Tx, form: Record<string, string>) {
    const [found] = await tx<{ id: string; client: string; redirect_uri: string; challenge: string }[]>`
      select s.id, s.client, s.redirect_uri, s.challenge from assistant s join account a on a.id = s.account_id
      where s.code_hash = ${sha256Hex(form.code ?? '')} and s.expires_at > now() and a.status = 'active' for update of s`;
    if (!found) return null;
    const proven = tokenEquals(createHash('sha256').update(form.code_verifier ?? '').digest('base64url'), found.challenge);
    if (proven && found.client === form.client_id && found.redirect_uri === (form.redirect_uri ?? found.redirect_uri)) return nextPair(tx, found.id);
    await tx`delete from assistant where id = ${found.id}`;
    return null;
  }

  async function renew(tx: Tx, c: Context<AppEnv>, form: Record<string, string>) {
    const hash = sha256Hex(form.refresh_token ?? '');
    const [found] = await tx<{ id: string; name: string; account_id: string; client: string; current: boolean; unused: boolean; fresh: boolean }[]>`
      select s.id, s.name, s.account_id, s.client, s.refresh_hash = ${hash} as current, s.refresh_unused as unused,
             s.expires_at > now() + ${TOKEN_MINUTES - 1} * interval '1 minute' as fresh
      from assistant s join account a on a.id = s.account_id
      where (s.refresh_hash = ${hash} or s.refresh_before = ${hash}) and s.client = ${form.client_id ?? ''}
        and s.expires_at > now() - ${IDLE_DAYS} * interval '1 day' and a.status = 'active' for update of s`;
    if (!found) return null;
    if (found.current) await tx`update assistant set refresh_before = refresh_hash where id = ${found.id}`;
    // The answer with the new pair may never have arrived, and then it asks again with the old one.
    if (found.current || found.unused) return nextPair(tx, found.id);
    // Two requests at the same moment are no reason to end it. Later, somebody else has a copy.
    if (!found.fresh) {
      await tx`delete from assistant where id = ${found.id}`;
      await audit.record(tx, c, { action: 'assistant.ended', actor: found.account_id, target: found.id, detail: { name: found.name, reason: 'token_reused' } });
    }
    return null;
  }

  app.post(TOKEN_PATH, async (c) => {
    c.header('cache-control', 'no-store');
    const form = Object.fromEntries(Object.entries(await c.req.parseBody().catch(() => ({}))).filter((e): e is [string, string] => typeof e[1] === 'string'));
    if (form.grant_type !== 'authorization_code' && form.grant_type !== 'refresh_token') return c.json({ error: 'unsupported_grant_type' }, 400);
    if (!isOurs(form.resource)) return c.json({ error: 'invalid_target' }, 400);
    const pair = await db.withView(NO_VIEW, (tx) => (form.grant_type === 'refresh_token' ? renew(tx, c, form) : collect(tx, form)));
    if (pair) return c.json(pair);
    const refused = new ApiError(400, 'invalid_grant', 'this has expired or was used before; connect again');
    await audit.refused(c, refused);
    return c.json({ error: refused.code, error_description: refused.message }, 400);
  });

  return app;
}
