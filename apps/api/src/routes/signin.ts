/**
 * Signing in (CONTRACTS §18). The explorer starts a sign-in and holds a secret; the browser goes
 * through /auth/go to the provider and back to /auth/callback, and lands on the explorer with a
 * one-time code; only the page with the secret can trade that code for a token.
 */
import { createHash, randomBytes } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { html } from 'hono/html';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { forbidden, requireRole, sha256Hex, tokenEquals } from '../auth.js';
import { NO_VIEW, type Tx } from '../db.js';
import { ApiError, badRequest, conflict, notFound } from '../errors.js';
import { admit, badInvite, connect, createAccount, endAccess, findInvite, hasOwner, join, openSession } from '../signin/accounts.js';
import { createProvider, unavailable, type Identity } from '../signin/providers.js';

const secret = () => randomBytes(32).toString('base64url');
const s256 = (v: string) => createHash('sha256').update(v).digest('base64url');
const localHost = (host: string) => host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost');

const personName = z.string().trim().min(1).max(200);
const code = z.string().regex(/^[0-9a-f]{32}$/, 'is not a code from this server');
const startBody = z
  .object({
    provider: z.string().max(30),
    return_to: z.string().max(2000),
    challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'must be the base64url sha256 of a verifier'),
    invite: code.optional(),
    /** Adds the provider to the signed-in account instead of signing in. */
    connect: z.boolean().optional(),
  })
  .strict();
const tokenBody = z.object({ code: z.string().max(100), verifier: z.string().max(200) }).strict();
const inviteBody = z.object({ code }).strict();
const joinBody = z.object({ code, name: personName.optional() }).strict();
const setupBody = z.object({ token: z.string().max(200), name: personName }).strict();

/** The page to return to: https anywhere, plain http only on this machine. */
function returnUrl(raw: string): URL {
  const u = URL.canParse(raw) ? new URL(raw) : null;
  if (!u || (u.protocol !== 'https:' && !(u.protocol === 'http:' && localHost(u.hostname))) || u.username || u.password) {
    throw badRequest('return_to must be an https address');
  }
  u.hash = '';
  return u;
}

interface FlowRow {
  provider: string;
  origin: string;
  return_to: string;
  nonce: string;
  verifier: string;
  browser_hash: string | null;
}

export function signInRoutes(deps: RouteDeps) {
  const { audit, config, db, settings } = deps;
  const app = new Hono<AppEnv>();
  const providers = new Map(config.providers.map((p) => [p.id, createProvider(p)]));
  const callback = (origin: string) => `${origin}/auth/callback`;

  async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
    const raw: unknown = await c.req.json().catch(() => {
      throw badRequest('body must be JSON');
    });
    const r = schema.safeParse(raw);
    if (!r.success) throw badRequest(r.error.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; '));
    return r.data;
  }

  function page(c: Context, status: 200 | 400, title: string, content: unknown) {
    c.header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
    c.header('x-frame-options', 'DENY');
    c.header('referrer-policy', 'same-origin');
    c.header('cache-control', 'no-store');
    return c.html(
      html`<!doctype html>
        <html lang="en">
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>${title}</title>
          <style>
            body { font: 15px/1.5 system-ui, sans-serif; color: #1c1c1a; background: #fff; margin: 0; }
            main { max-width: 400px; margin: 18vh auto 0; padding: 0 24px; }
            h1 { font-size: 20px; line-height: 1.3; font-weight: 600; margin: 0 0 8px; }
            p { margin: 0 0 20px; color: #55554f; }
            b { color: #1c1c1a; overflow-wrap: anywhere; }
            button { font: inherit; font-weight: 500; color: #fff; background: #1c1c1a; border: 0; border-radius: 8px; padding: 9px 16px; cursor: pointer; }
          </style>
          <main>
            <h1>${title}</h1>
            ${content}
          </main>
        </html>`,
      status,
    );
  }
  const expired = (c: Context) =>
    page(c, 400, 'This sign-in has expired', html`<p>Go back to the graph and sign in again. A sign-in must be finished within ten minutes, in the browser that started it.</p>`);

  const cookieName = (state: string) => `rebox_signin_${sha256Hex(state).slice(0, 8)}`;
  const flowOf = (state: string) =>
    db.withView(NO_VIEW, async (tx) => {
      const [row] = await tx<FlowRow[]>`
        select provider, origin, return_to, nonce, verifier, browser_hash from sign_in
        where state = ${sha256Hex(state)} and expires_at > now() and code_hash is null`;
      return row ?? null;
    });
  const sameBrowser = (c: Context, state: string, flow: FlowRow) => {
    const given = getCookie(c, cookieName(state));
    return !!given && !!flow.browser_hash && tokenEquals(sha256Hex(given), flow.browser_hash);
  };
  const back = (returnTo: string, answer: Record<string, string>) => `${returnTo}#${new URLSearchParams(answer)}`;

  app.post('/v0/auth/start', async (c) => {
    const p = c.get('principal');
    const b = await body(c, startBody);
    const provider = providers.get(b.provider);
    if (!provider) throw notFound(`this graph has no sign-in called ${b.provider}`);
    if (b.connect) requireRole(p, 'user');
    const returnTo = returnUrl(b.return_to);
    await provider.ready().catch(() => {
      throw unavailable(provider.name);
    });
    const host = c.req.header('host');
    const origin = config.origins.find((o) => new URL(o).host === host) ?? config.origins[0]!;
    const state = secret();
    await db.withView(NO_VIEW, async (tx) => {
      await tx`delete from sign_in where expires_at < now()`;
      if (b.invite && !(await findInvite(tx, sha256Hex(b.invite)))) throw badInvite();
      await tx`insert into sign_in ${tx({
        state: sha256Hex(state),
        provider: provider.id,
        origin,
        return_to: returnTo.href,
        challenge: b.challenge,
        invite_hash: b.invite ? sha256Hex(b.invite) : null,
        link_account: b.connect ? p.viewer : null,
        nonce: secret(),
        verifier: secret(),
        expires_at: new Date(Date.now() + 10 * 60_000),
      })}`;
    });
    return c.json({ url: `${origin}/auth/go?state=${state}` });
  });

  async function toProvider(c: Context, state: string, flow: FlowRow) {
    const provider = providers.get(flow.provider);
    if (!provider) return expired(c);
    c.header('cache-control', 'no-store');
    try {
      return c.redirect(await provider.url({ state, nonce: flow.nonce, verifier: flow.verifier, redirectUri: callback(flow.origin) }), 303);
    } catch {
      return c.redirect(back(flow.return_to, { rebox_error: 'provider_unavailable' }), 303);
    }
  }

  app.get('/auth/go', async (c) => {
    const state = c.req.query('state') ?? '';
    const flow = await flowOf(state);
    if (!flow) return expired(c);
    // The first browser to open the link owns the sign-in.
    if (!sameBrowser(c, state, flow)) {
      const browser = secret();
      const owned = await db.withView(NO_VIEW, (tx) =>
        tx`update sign_in set browser_hash = ${sha256Hex(browser)} where state = ${sha256Hex(state)} and browser_hash is null`,
      );
      if (owned.count === 0) return expired(c);
      setCookie(c, cookieName(state), browser, { path: '/auth', httpOnly: true, sameSite: 'Lax', secure: flow.origin.startsWith('https:'), maxAge: 600 });
    }
    const site = new URL(flow.return_to).origin;
    if (config.origins.includes(site)) return toProvider(c, state, flow);
    const { name } = await settings.get();
    return page(
      c,
      200,
      `Use ${name} from another site?`,
      html`<p><b>${site}</b> wants to sign you in to <b>${name}</b>. It will be able to read and change everything here that you can. Continue only if you opened this site yourself and trust it.</p>
        <form method="post" action="/auth/go"><input type="hidden" name="state" value="${state}" /><button>Continue</button></form>`,
    );
  });

  app.post('/auth/go', async (c) => {
    const state = String((await c.req.parseBody()).state ?? '');
    const flow = await flowOf(state);
    if (!flow || c.req.header('origin') !== flow.origin || !sameBrowser(c, state, flow)) return expired(c);
    return toProvider(c, state, flow);
  });

  app.get('/auth/callback', async (c) => {
    const state = c.req.query('state') ?? '';
    const flow = await flowOf(state);
    const provider = flow && providers.get(flow.provider);
    if (!flow || !provider || !sameBrowser(c, state, flow)) return expired(c);
    c.header('cache-control', 'no-store');
    const done = (answer: Record<string, string>) => c.redirect(back(flow.return_to, answer), 303);
    if (c.req.query('error')) {
      await db.withView(NO_VIEW, (tx) => tx`delete from sign_in where state = ${sha256Hex(state)}`);
      return done({ rebox_error: c.req.query('error') === 'access_denied' ? 'cancelled' : 'provider_refused' });
    }
    let who: Identity;
    try {
      who = await provider.finish(new URL(c.req.url).search, { state, nonce: flow.nonce, verifier: flow.verifier, redirectUri: callback(flow.origin) });
    } catch (err) {
      await audit.note(c, { action: 'sign_in.refused', detail: { reason: 'provider_refused', how: provider.id } });
      deps.log?.({ at: new Date().toISOString(), level: 'warn', msg: 'sign-in failed', provider: provider.id, error: String(err), cause: String((err as Error).cause ?? '') });
      return done({ rebox_error: 'provider_refused' });
    }
    const answer = secret();
    const kept = await db.withView(NO_VIEW, (tx) =>
      tx`update sign_in set code_hash = ${sha256Hex(answer)}, identity = ${tx.json(who as never)}, expires_at = now() + interval '2 minutes'
         where state = ${sha256Hex(state)} and code_hash is null`,
    );
    return kept.count === 1 ? done({ rebox_code: answer }) : expired(c);
  });

  /** Opens the account in this browser, and writes down how the person got in. */
  async function enter(tx: Tx, c: Context<AppEnv>, account: string, how: string, renews: boolean) {
    const session = await openSession(tx, account, config.sessionDays, renews);
    await audit.record(tx, c, { action: 'sign_in', actor: account, detail: { how } });
    return session;
  }

  app.post('/v0/auth/token', async (c) => {
    const b = await body(c, tokenBody);
    // Deleted first, on its own: a code works once, whatever happens next.
    const [flow] = await db.withView(NO_VIEW, (tx) =>
      tx<{ challenge: string; invite_hash: string | null; link_account: string | null; identity: Identity }[]>`
        delete from sign_in where code_hash = ${sha256Hex(b.code)} and expires_at > now()
        returning challenge, invite_hash, link_account, identity`,
    );
    if (!flow || !tokenEquals(s256(b.verifier), flow.challenge)) throw new ApiError(400, 'invalid_code', 'this sign-in has expired; start again');
    const rules = await settings.get();
    return c.json(
      await db.withView(NO_VIEW, async (tx) => {
        if (flow.link_account) {
          await connect(tx, flow.identity, flow.link_account);
          await audit.record(tx, c, { action: 'sign_in.connected', actor: flow.link_account, detail: { how: flow.identity.provider } });
          return { connected: flow.identity.provider };
        }
        const account = await admit(tx, flow.identity, flow.invite_hash, rules, (e) => audit.record(tx, c, e));
        return enter(tx, c, account, flow.identity.provider, false);
      }),
    );
  });

  app.post('/v0/auth/invite', async (c) => {
    const { code } = await body(c, inviteBody);
    return c.json(
      await db.withView(NO_VIEW, async (tx) => {
        const invite = await findInvite(tx, sha256Hex(code));
        if (!invite) throw badInvite();
        const [by] = await tx<{ name: string | null }[]>`
          select a.name from invite i join account a on a.id = i.created_by where i.id = ${invite.id}`;
        const [account] = invite.account_id ? await tx<{ id: string; name: string | null }[]>`select id, name from account where id = ${invite.account_id}` : [];
        return {
          role: invite.role,
          invited_by: by?.name ?? null,
          for_email: !!invite.email,
          account: account ?? null,
          expires_at: invite.expires_at.toISOString(),
        };
      }),
    );
  });

  app.post('/v0/auth/join', async (c) => {
    const b = await body(c, joinBody);
    return c.json(
      await db.withView(NO_VIEW, async (tx) => enter(tx, c, await join(tx, b.code, b.name ?? null, providers.size > 0, (e) => audit.record(tx, c, e)), 'link', true)),
    );
  });

  app.post('/v0/auth/sign-out', async (c) => {
    const p = c.get('principal');
    requireRole(p, 'user');
    const all = c.req.query('everywhere') === 'true' ? 'everywhere' : c.req.query('others') === 'true' ? 'others' : 'here';
    const here = sha256Hex(c.req.header('authorization')!.trim().replace(/^Bearer\s+/i, ''));
    return c.json(
      await db.withView(NO_VIEW, async (tx) => {
        await audit.record(tx, c, { action: 'sign_out', detail: { where: all } });
        if (all === 'everywhere') await endAccess(tx, p.viewer!);
        else if (all === 'others') {
          await endAccess(tx, p.viewer!, here);
          // This browser held the account's own token, which has just ended for everyone who knew it.
          const [kept] = await tx`select 1 from account_session where token_hash = ${here}`;
          if (!kept) return { ok: true, token: (await openSession(tx, p.viewer!, config.sessionDays, true)).token };
        } else await tx`delete from account_session where account_id = ${p.viewer} and token_hash = ${here}`;
        return { ok: true };
      }),
    );
  });

  app.post('/v0/setup', async (c) => {
    const b = await body(c, setupBody);
    if (!config.setupToken || !tokenEquals(b.token, config.setupToken)) throw forbidden('this setup link is not valid for this server');
    return c.json(
      await db.withView(NO_VIEW, async (tx) => {
        await tx`select one from graph_setting for update`;
        if (await hasOwner(tx)) throw conflict('this graph is already set up; ask its owner for an invite');
        const owner = await createAccount(tx, { name: b.name }, 'owner');
        await audit.record(tx, c, { action: 'account.made', actor: owner, target: owner, detail: { role: 'owner', how: 'setup' } });
        return enter(tx, c, owner, 'setup', true);
      }),
      201,
    );
  });

  return app;
}

