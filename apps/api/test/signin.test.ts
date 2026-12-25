import { createHash, randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startProvider, type LocalProvider, type Person } from '../scripts/local-provider.js';
import type { GraphRole } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import type { ProviderConfig } from '../src/signin/providers.js';
import { ADMIN, setupApp } from './helpers.js';

const ORIGIN = 'https://graph.test';
const EXPLORER = `${ORIGIN}/people`;
const tag = `${process.pid}`;
const admin = { authorization: `Bearer ${ADMIN}` };
const providers: ProviderConfig[] = [];
const local: LocalProvider = await startProvider();
const base = { clientId: 'rebox', clientSecret: 'secret', scope: 'openid email profile' };
providers.push(
  { ...base, id: 'google', name: 'Google', issuer: local.url, domain: 'hd' },
  { ...base, id: 'sso', name: 'Work', issuer: local.url, domain: 'email' },
  { ...base, id: 'x', name: 'X', issuer: null, domain: null, x: { authorize: `${local.url}/x/authorize`, token: `${local.url}/x/token`, me: `${local.url}/x/me` } },
  { ...base, id: 'down', name: 'Down', issuer: 'http://localhost:9', domain: null },
);
const SETUP = 'f'.repeat(32);
const t = setupApp({ env: 'prod', config: { providers } });
const strict = setupApp({ env: 'prod', config: { idleMinutes: 30 } });
const bare = setupApp({ env: 'prod', config: { setupToken: SETUP } });
afterAll(() => local.close());

let n = 0;
const person = (more: Partial<Person> = {}): Person => {
  const sub = `${tag}-${++n}`;
  return { sub, name: `Person ${sub}`, email: `p${sub}@mail.example`, email_verified: true, ...more };
};
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const account = async (id: string, role: GraphRole = 'member') => bearer((await t.post('/v0/admin/users', { id: `${id}_${tag}`, name: id, role }, admin)).body.token);
const invite = async (body: Record<string, unknown> = {}) => (await t.post('/v0/admin/invites', body, admin)).body;
const codeOf = (link: string) => link.split('#')[1]!;

/** A browser: keeps cookies for the graph and follows one redirect at a time. */
function browser() {
  const jar = new Map<string, string>();
  return async (url: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) => {
    const u = new URL(url);
    if (u.origin !== ORIGIN) return fetch(url, { ...init, redirect: 'manual' });
    const res = await t.app.request(u.pathname + u.search, {
      ...init,
      headers: { ...init.headers, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
    });
    for (const line of res.headers.getSetCookie()) {
      const [, k, v] = /^([^=]+)=([^;]*)/.exec(line)!;
      jar.set(k!, v!);
    }
    return res;
  };
}

const newVerifier = () => randomBytes(32).toString('base64url');
const challengeOf = (v: string) => createHash('sha256').update(v).digest('base64url');

async function start(who: Person, more: Record<string, unknown> = {}, auth?: Record<string, string>) {
  local.next = who;
  const verifier = newVerifier();
  const r = await t.post('/v0/auth/start', { provider: 'google', return_to: EXPLORER, challenge: challengeOf(verifier), ...more }, auth);
  return { verifier, status: r.status, body: r.body, url: r.body.url as string };
}
const location = (res: Response) => res.headers.get('location')!;
const answerOf = (url: string) => Object.fromEntries(new URLSearchParams(new URL(url).hash.slice(1)));

/** The whole trip; returns what POST /v0/auth/token says. */
async function signIn(who: Person, more: Record<string, unknown> = {}, auth?: Record<string, string>) {
  const s = await start(who, more, auth);
  if (!s.url) return { status: s.status, body: s.body };
  const go = browser();
  const toProvider = location(await go(s.url));
  const toCallback = location(await go(toProvider));
  const landed = location(await go(toCallback));
  const answer = answerOf(landed);
  if (!answer.rebox_code) return { status: 0, body: answer };
  return t.post('/v0/auth/token', { code: answer.rebox_code, verifier: s.verifier });
}
const me = async (token: string) => (await t.get('/v0/me', bearer(token))).body;

beforeAll(async () => {
  await t.patch('/v0/settings', { joining: 'invited', join_domains: [], access: 'public' }, admin);
});
afterEach(async () => {
  local.tamper = {};
  await t.patch('/v0/settings', { access: 'public', joining: 'invited', join_domains: [] }, admin);
});

describe('signing in through a provider', () => {
  it('the card lists the providers', async () => {
    const card = (await t.get('/v0/server')).body;
    expect(card.sign_in).toEqual([{ id: 'google', name: 'Google' }, { id: 'sso', name: 'Work' }, { id: 'x', name: 'X' }, { id: 'down', name: 'Down' }]);
    expect(card.joining).toBe('invited');
    expect(card.setup).toBeUndefined();
  });

  it('an invite makes the account, and the next sign-in finds it', async () => {
    const who = person({ name: 'Zoë Lindqvist', picture: 'https://pics.example/zoe.png' });
    const { link } = await invite({ role: 'editor' });
    const first = await signIn(who, { invite: codeOf(link) });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ name: 'Zoë Lindqvist' });
    expect(first.body.id).toMatch(/^zoe-lindqvist(-\d+)?$/);
    expect(await me(first.body.token)).toMatchObject({ role: 'editor', avatar: 'https://pics.example/zoe.png', sign_ins: [{ provider: 'google', email: who.email }], sessions: 1 });
    const again = await signIn(who);
    expect(again.body.id).toBe(first.body.id);
    expect(again.body.token).not.toBe(first.body.token);
    expect((await me(again.body.token)).sessions).toBe(2);
    expect((await signIn(person(), { invite: codeOf(link) })).body.error).toBe('invalid_invite');
  });

  it('the security log says who came in, how and with which role, and who was turned away', async () => {
    const who = person({ name: `Logged ${tag}` });
    const log = async () => (await t.get('/v0/admin/log?limit=6', admin)).body.events.map((e: any) => [e.action, e.actor?.id ?? null, e.detail]);
    await signIn(who);
    expect((await log())[0]).toEqual(['sign_in.refused', null, { reason: 'not_invited', route: 'POST /v0/auth/token' }]);
    const { id: invited, link } = await invite({ role: 'member' });
    const { id } = (await signIn(who, { invite: codeOf(link) })).body;
    expect((await log()).slice(0, 2)).toEqual([
      ['sign_in', id, { how: 'google' }],
      ['account.made', id, { role: 'member', how: 'google', invite: invited }],
    ]);
    const { id: raised, link: higher } = await invite({ role: 'editor' });
    await signIn(who, { invite: codeOf(higher) });
    expect((await log())[1]).toEqual(['account.changed', id, { role: ['member', 'editor'], invite: raised }]);
  });

  it('turns away someone who was not invited, and leaves no account', async () => {
    const who = person({ name: `Stranger ${tag}` });
    expect(await signIn(who)).toMatchObject({ status: 403, body: { error: 'not_invited' } });
    expect((await t.get('/v0/admin/users', admin)).body.some((u: any) => u.name === who.name)).toBe(false);
    await t.patch('/v0/settings', { joining: 'anyone' }, admin);
    expect((await me((await signIn(who)).body.token)).role).toBe('member');
  });

  it('signs in with X, which has no id_token and no email', async () => {
    const who = person({ name: 'X Person', preferred_username: `Xp_${tag}` });
    const { link } = await invite();
    const r = await signIn(who, { provider: 'x', invite: codeOf(link) });
    expect(r.body.id).toBe(`xp_${tag}`);
    expect((await me(r.body.token)).sign_ins).toEqual([{ provider: 'x', email: null }]);
  });

  it('two people with one name get two accounts', async () => {
    const ids = [];
    for (let i = 0; i < 2; i++) ids.push((await signIn(person({ name: `Same Name ${tag}` }), { invite: codeOf((await invite()).link) })).body.id);
    expect(ids).toEqual([`same-name-${tag}`, `same-name-${tag}-2`]);
  });

  it('says so when a provider does not answer', async () => {
    expect(await start(person(), { provider: 'down' })).toMatchObject({ status: 503, body: { error: 'provider_unavailable' } });
    expect((await start(person(), { provider: 'nope' })).status).toBe(404);
  });
});

describe('who gets in', () => {
  it('an invite for an address works for that verified address only, with or without the link', async () => {
    const email = `jane${tag}@firm.example`;
    const { link } = await invite({ email: email.toUpperCase(), role: 'steward' });
    expect((await signIn(person(), { invite: codeOf(link) })).body.error).toBe('wrong_email');
    expect((await signIn(person({ email, email_verified: false }), { invite: codeOf(link) })).body.error).toBe('wrong_email');
    expect((await signIn(person({ email, email_verified: false }))).body.error).toBe('not_invited');
    expect((await me((await signIn(person({ email }))).body.token)).role).toBe('steward');
    expect((await signIn(person({ email }))).body.error).toBe('not_invited');
  });

  it('a domain rule lets in people of that domain, not those who only have its address', async () => {
    const domain = `firm${tag}.example`;
    await t.patch('/v0/settings', { join_domains: [{ domain, role: 'editor' }] }, admin);
    expect((await signIn(person({ email: `x@${domain}` }))).body.error).toBe('not_invited');
    expect((await me((await signIn(person({ email: `y@${domain}`, hd: domain }))).body.token)).role).toBe('editor');
    expect((await signIn(person({ email: `z@sub.${domain}`, hd: `sub.${domain}` }))).body.error).toBe('not_invited');
    expect((await me((await signIn(person({ email: `w@${domain}` }), { provider: 'sso' })).body.token)).role).toBe('editor');
    expect((await signIn(person({ email: `v@${domain}`, email_verified: false }), { provider: 'sso' })).body.error).toBe('not_invited');
  });

  it('a rule for a public mail domain, or one that is not a domain, is refused', async () => {
    for (const domain of ['gmail.com', 'nope', 'a b.com', '-x.com']) {
      expect([domain, (await t.patch('/v0/settings', { join_domains: [{ domain, role: 'member' }] }, admin)).status]).toEqual([domain, 400]);
    }
    expect((await t.patch('/v0/settings', { join_domains: [{ domain: 'firm.example', role: 'owner' }] }, admin)).status).toBe(400);
  });

  it('a members-only graph cannot be open to anyone', async () => {
    expect((await t.patch('/v0/settings', { access: 'private', joining: 'anyone' }, admin)).status).toBe(409);
    await t.patch('/v0/settings', { joining: 'anyone' }, admin);
    expect((await t.patch('/v0/settings', { access: 'private' }, admin)).status).toBe(409);
    expect((await t.patch('/v0/settings', { access: 'private', joining: 'invited' }, admin)).status).toBe(200);
  });

  it('the way in stays open on a members-only graph', async () => {
    await t.patch('/v0/settings', { access: 'private' }, admin);
    const { link } = await invite();
    expect((await t.post('/v0/auth/invite', { code: codeOf(link) })).body).toMatchObject({ role: 'member', account: null, for_email: false });
    expect((await signIn(person(), { invite: codeOf(link) })).status).toBe(200);
  });

  it('an invite raises a role and never lowers it', async () => {
    const who = person();
    const { token } = (await signIn(who, { invite: codeOf((await invite({ role: 'editor' })).link) })).body;
    await signIn(who, { invite: codeOf((await invite({ role: 'member' })).link) });
    expect((await me(token)).role).toBe('editor');
    await signIn(who, { invite: codeOf((await invite({ role: 'steward' })).link) });
    expect((await me(token)).role).toBe('steward');
  });

  it('invites run out, can be cancelled, and only an owner sees or makes them', async () => {
    const two = await invite({ uses: 2 });
    expect(two).toMatchObject({ role: 'member', uses_left: 2, created_by: 'admin' });
    expect(two.link).toMatch(/^https:\/\/graph\.test\/join#[0-9a-f]{32}$/);
    for (const status of [200, 200, 404]) expect((await signIn(person(), { invite: codeOf(two.link) })).status).toBe(status);
    const gone = await invite();
    await t.post(`/v0/admin/invites/${gone.id}/cancel`, {}, admin);
    expect((await t.post('/v0/auth/invite', { code: codeOf(gone.link) })).status).toBe(404);
    const late = await invite();
    await t.owner`update invite set expires_at = now() - interval '1 second' where id = ${late.id}`;
    expect((await signIn(person(), { invite: codeOf(late.link) })).body.error).toBe('invalid_invite');
    expect(JSON.stringify((await t.get('/v0/admin/invites', admin)).body)).not.toContain(codeOf(late.link));
    expect((await t.post('/v0/admin/invites', { role: 'owner', uses: 5 }, admin)).status).toBe(400);
    expect((await t.post('/v0/admin/invites', {}, await account('inv_steward', 'steward'))).status).toBe(403);
  });
});

describe('attacks on the flow', () => {
  it('a code is worth nothing without the secret of the page that started, and works once', async () => {
    const s = await start(person(), { invite: codeOf((await invite()).link) });
    const go = browser();
    const landed = location(await go(location(await go(location(await go(s.url))))));
    const { rebox_code: code } = answerOf(landed);
    expect((await t.post('/v0/auth/token', { code, verifier: newVerifier() })).body.error).toBe('invalid_code');
    expect((await t.post('/v0/auth/token', { code, verifier: s.verifier })).body.error).toBe('invalid_code');
  });

  it('only the browser that went to the provider may come back', async () => {
    const s = await start(person());
    const mine = browser();
    const toCallback = location(await mine(location(await mine(s.url))));
    const other = await browser()(toCallback);
    expect(other.status).toBe(400);
    expect((await browser()(s.url)).status).toBe(400);
    expect((await mine(toCallback)).status).toBe(303);
    expect((await mine(toCallback)).status).toBe(400);
  });

  it('another site has to be confirmed by the person, on our page', async () => {
    const s = await start(person(), { return_to: 'https://other-explorer.example/s/graph.test/' });
    const go = browser();
    const ask = await go(s.url);
    expect(ask.status).toBe(200);
    expect(ask.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(ask.headers.get('access-control-allow-origin')).toBeNull();
    expect(await ask.text()).toContain('https://other-explorer.example');
    const post = (send: ReturnType<typeof browser>, origin: string) =>
      send(`${ORIGIN}/auth/go`, {
        method: 'POST',
        body: new URLSearchParams({ state: new URL(s.url).searchParams.get('state')! }).toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      });
    expect((await post(go, 'https://other-explorer.example')).status).toBe(400);
    expect((await post(browser(), ORIGIN)).status).toBe(400);
    const ok = await post(go, ORIGIN);
    expect(ok.status).toBe(303);
    expect(location(await go(location(await go(location(ok)))))).toMatch(/^https:\/\/other-explorer\.example\/s\/graph\.test\/#rebox_code=/);
  });

  it('refuses to return anywhere but an https page', async () => {
    for (const return_to of ['http://evil.example/', 'javascript:alert(1)', 'data:text/html,x', '//x.example', 'https://user:pw@x.example/']) {
      expect([return_to, (await start(person(), { return_to })).status]).toEqual([return_to, 400]);
    }
  });

  it.each([
    ['another audience', { aud: 'someone-else' }],
    ['another issuer', { iss: 'https://evil.example' }],
    ['an old nonce', { nonce: 'replayed' }],
  ])('an id_token for %s is refused', async (_what, tamper) => {
    const { link } = await invite();
    local.tamper = tamper;
    expect((await signIn(person(), { invite: codeOf(link) })).body).toEqual({ rebox_error: 'provider_refused' });
  });

  it('a person who cancels at the provider comes back with a reason', async () => {
    const s = await start(person());
    const go = browser();
    await go(s.url);
    const state = new URL(s.url).searchParams.get('state');
    expect(answerOf(location(await go(`${ORIGIN}/auth/callback?error=access_denied&state=${state}`)))).toEqual({ rebox_error: 'cancelled' });
  });
});

describe('accounts and sessions', () => {
  const newcomer = async (role: GraphRole = 'member', who = person()) => ({ who, ...(await signIn(who, { invite: codeOf((await invite({ role })).link) })).body }) as { who: Person; id: string; token: string };

  it('signing out ends this browser, or all of them', async () => {
    const a = await newcomer();
    const b = (await signIn(a.who)).body.token;
    const c = (await signIn(a.who)).body.token;
    await t.post('/v0/auth/sign-out', {}, bearer(a.token));
    expect((await t.get('/v0/me', bearer(a.token))).status).toBe(401);
    expect((await t.get('/v0/me', bearer(b))).status).toBe(200);
    await t.post('/v0/auth/sign-out?everywhere=true', {}, bearer(b));
    expect((await t.get('/v0/me', bearer(c))).status).toBe(401);
  });

  it('removing a person ends their access on the next request, for good', async () => {
    const a = await newcomer();
    await t.patch(`/v0/admin/users/${a.id}`, { status: 'revoked' }, admin);
    expect((await t.get('/v0/me', bearer(a.token))).status).toBe(401);
    expect((await signIn(a.who)).body.error).toBe('access_ended');
    expect((await signIn(a.who, { invite: codeOf((await invite()).link) })).body.error).toBe('access_ended');
    await t.patch(`/v0/admin/users/${a.id}`, { status: 'active' }, admin);
    expect((await t.get('/v0/me', bearer(a.token))).status).toBe(401);
    expect((await signIn(a.who)).body.id).toBe(a.id);
  });

  it('a session through a provider ends on its day; one without a provider renews with use', async () => {
    const a = await newcomer();
    const ends = async (id: string) => (await t.owner<{ expires_at: Date }[]>`select expires_at from account_session where account_id = ${id}`)[0]!.expires_at.getTime();
    const before = await ends(a.id);
    const age = (id: string) => t.owner`update account_session set last_used_at = now() - interval '2 hours', expires_at = expires_at - interval '5 days' where account_id = ${id}`;
    await age(a.id);
    await t.get('/v0/me', bearer(a.token));
    expect(before - (await ends(a.id))).toBeCloseTo(5 * 86400_000, -4);
    const { link } = (await bare.post('/v0/admin/invites', {}, admin)).body;
    const b = (await bare.post('/v0/auth/join', { code: codeOf(link), name: 'Renews' })).body;
    const start = await ends(b.id);
    await age(b.id);
    await bare.get('/v0/me', bearer(b.token));
    expect(Math.abs((await ends(b.id)) - start)).toBeLessThan(60_000);
    await t.owner`update account_session set expires_at = now() where account_id = ${a.id}`;
    expect((await t.get('/v0/me', bearer(a.token))).status).toBe(401);
  });

  it('a session nobody used for the set time ends, and an account token does not', async () => {
    const me = async (token: string) => (await strict.get('/v0/me', bearer(token))).status;
    const a = await newcomer();
    const unused = (minutes: number) => t.owner`update account_session set last_used_at = now() - ${minutes} * interval '1 minute' where account_id = ${a.id}`;
    await unused(29);
    expect(await me(a.token)).toBe(200);
    // That use counts: another 29 minutes later the session is still alive.
    const [use] = await t.owner`select last_used_at > now() - interval '1 minute' as noted from account_session where account_id = ${a.id}`;
    expect(use!.noted).toBe(true);
    await unused(31);
    expect(await me(a.token)).toBe(401);
    expect((await t.get('/v0/me', bearer(a.token))).status).toBe(200);
    const token = (await t.post(`/v0/admin/users/${a.id}/token`, {}, admin)).body.token;
    await t.owner`update account set token_used_at = now() - interval '1 year' where id = ${a.id}`;
    expect(await me(token)).toBe(200);
  });

  it('says for how long an unused session lasts', () => {
    const env = { DATABASE_URL: 'postgres://x' };
    expect(loadConfig(env).idleMinutes).toBe(0);
    expect(loadConfig({ ...env, REBOX_IDLE_MINUTES: '60' }).idleMinutes).toBe(60);
    expect(() => loadConfig({ ...env, REBOX_IDLE_MINUTES: '2' })).toThrow('REBOX_IDLE_MINUTES');
  });

  it('a signed-in account connects a provider, and nobody else can take it', async () => {
    const auth = await account('connects', 'editor');
    const who = person();
    expect((await signIn(who, { connect: true }, auth)).body).toEqual({ connected: 'google' });
    expect((await signIn(who)).body.id).toBe(`connects_${tag}`);
    expect(await signIn(who, { connect: true }, await account('thief'))).toMatchObject({ status: 409 });
    expect((await start(who, { connect: true })).status).toBe(401);
  });

  it('a sign-in link lets a locked-out person back in, and connects their provider', async () => {
    const id = `locked_${tag}`;
    await account('locked', 'editor');
    const make = async (auth = admin as Record<string, string>) => t.post(`/v0/admin/users/${id}/sign-in-link`, {}, auth);
    const old = (await make()).body.link;
    const { link } = (await make()).body;
    expect((await t.post('/v0/auth/join', { code: codeOf(old) })).status).toBe(404);
    expect((await t.post('/v0/auth/invite', { code: codeOf(link) })).body.account).toEqual({ id, name: 'locked' });
    expect((await t.post('/v0/auth/join', { code: codeOf(link) })).body.id).toBe(id);
    expect((await t.post('/v0/auth/join', { code: codeOf(link) })).status).toBe(404);
    const who = person();
    expect((await signIn(who, { invite: codeOf((await make()).body.link) })).body.id).toBe(id);
    const owner = await account('linker', 'owner');
    expect((await make(owner)).status).toBe(409);
    expect((await t.post(`/v0/admin/users/${id}/token`, {}, owner)).status).toBe(409);
    expect((await make()).status).toBe(201);
  });

  it('nobody enters an account unseen: a link or token someone else made ends the other ways in, and is listed', async () => {
    const { link } = (await bare.post('/v0/admin/invites', {}, admin)).body;
    const mia = (await bare.post('/v0/auth/join', { code: codeOf(link), name: 'Mia' })).body;
    const me = async (token: string) => (await bare.get('/v0/me', bearer(token))).body;
    expect((await me(mia.token)).entries).toEqual([]);

    const own = (await bare.post('/v0/me/sign-in-link', {}, bearer(mia.token))).body;
    const second = (await bare.post('/v0/auth/join', { code: codeOf(own.link) })).body.token;
    expect(await me(mia.token)).toMatchObject({ sessions: 2, entries: [] });

    const owner = await account('nosy', 'owner');
    const made = (await bare.post(`/v0/admin/users/${mia.id}/sign-in-link`, {}, owner)).body;
    expect((await me(mia.token)).sessions).toBe(2);
    const third = (await bare.post('/v0/auth/join', { code: codeOf(made.link) })).body.token;
    for (const token of [mia.token, second]) expect((await bare.get('/v0/me', bearer(token))).status).toBe(401);
    expect(await me(third)).toMatchObject({ sessions: 1, entries: [{ how: 'link', by: { id: `nosy_${tag}`, name: 'nosy' } }] });

    const { token } = (await bare.post(`/v0/admin/users/${mia.id}/token`, {}, admin)).body;
    expect((await bare.get('/v0/me', bearer(third))).status).toBe(401);
    expect((await me(token)).entries.map((e: any) => [e.how, e.by.id])).toEqual([['token', 'admin'], ['link', `nosy_${tag}`]]);
  });

  it('someone who signs in with a provider cannot make a link around it', async () => {
    expect((await t.post('/v0/me/sign-in-link', {}, bearer((await newcomer()).token))).status).toBe(409);
  });

  it('signing out the other browsers keeps this one, and ends a token others may know', async () => {
    const a = await newcomer();
    const b = (await signIn(a.who)).body.token;
    expect((await t.post('/v0/auth/sign-out?others=true', {}, bearer(b))).body).toEqual({ ok: true });
    expect((await t.get('/v0/me', bearer(a.token))).status).toBe(401);
    expect((await t.get('/v0/me', bearer(b))).body.sessions).toBe(1);

    const handed = (await account('handed')).authorization.slice(7);
    const { token } = (await t.post('/v0/auth/sign-out?others=true', {}, bearer(handed))).body;
    expect((await t.get('/v0/me', bearer(handed))).status).toBe(401);
    expect((await t.get('/v0/me', bearer(token))).status).toBe(200);
  });

  it('with a provider configured, an invite needs a real sign-in', async () => {
    expect((await t.post('/v0/auth/join', { code: codeOf((await invite()).link), name: 'Typed Name' })).status).toBe(409);
  });

  it('owners see addresses; the person can change their own name', async () => {
    const a = await newcomer();
    const row = (await t.get('/v0/admin/users', admin)).body.find((u: any) => u.id === a.id);
    expect(row.sign_ins).toEqual([{ provider: 'google', email: a.who.email }]);
    expect((await t.patch('/v0/me', { name: 'New Name' }, bearer(a.token))).body.name).toBe('New Name');
    expect((await signIn(a.who)).body.name).toBe('New Name');
  });
});

describe('a graph with no provider', () => {
  it('an invite asks for a name and signs the person in', async () => {
    const { link } = (await bare.post('/v0/admin/invites', { role: 'editor' }, admin)).body;
    expect((await bare.post('/v0/auth/join', { code: codeOf(link) })).body.error).toBe('name_required');
    const r = await bare.post('/v0/auth/join', { code: codeOf(link), name: 'Admin' });
    expect(r.body.id).toMatch(/^admin-\d+$/);
    expect((await bare.get('/v0/me', bearer(r.body.token))).body.role).toBe('editor');
    expect((await bare.post('/v0/admin/invites', { email: 'a@b.example' }, admin)).status).toBe(409);
  });

  it('the setup link makes the first owner, once', async () => {
    const owners = await t.owner<{ id: string }[]>`update account set role = 'steward' where role = 'owner' returning id`;
    expect((await bare.get('/v0/server')).body.setup).toBe(true);
    expect((await t.get('/v0/server')).body.setup).toBeUndefined();
    expect((await t.post('/v0/setup', { token: SETUP, name: 'x' })).status).toBe(403);
    expect((await bare.post('/v0/setup', { token: 'e'.repeat(32), name: 'x' })).status).toBe(403);
    const both = await Promise.all([1, 2].map((i) => bare.post('/v0/setup', { token: SETUP, name: `First Owner ${tag} ${i}` })));
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const { token } = both.find((r) => r.status === 201)!.body;
    expect((await bare.get('/v0/server', bearer(token))).body.you).toMatchObject({ graph_role: 'owner', can: { manage: true } });
    expect((await bare.get('/v0/server')).body.setup).toBeUndefined();
    await t.owner`update account set role = 'owner' where id = any(${owners.map((o) => o.id)})`;
  });
});

describe('configuration', () => {
  const env = { DATABASE_URL: 'postgres://x' };
  it('offers a provider once its client is set, and says what is missing', () => {
    expect(loadConfig(env)).toMatchObject({ providers: [], setupToken: null, sessionDays: 30 });
    const ids = (more: Record<string, string>) => loadConfig({ ...env, ...more }).providers.map((p) => p.id);
    expect(ids({ GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b', X_CLIENT_ID: 'c', X_CLIENT_SECRET: 'd', COSIGN_CLIENT_ID: 'e', OIDC_ISSUER: 'https://login.example', OIDC_CLIENT_ID: 'f' })).toEqual(['google', 'x', 'cosign', 'sso']);
    expect(() => ids({ GOOGLE_CLIENT_ID: 'a' })).toThrow('GOOGLE_CLIENT_SECRET');
    expect(() => ids({ OIDC_ISSUER: 'http://login.example', OIDC_CLIENT_ID: 'f' })).toThrow('https');
    expect(() => loadConfig({ ...env, REBOX_SETUP_TOKEN: 'short' })).toThrow('32');
    expect(() => loadConfig({ ...env, REBOX_SESSION_DAYS: '0' })).toThrow('REBOX_SESSION_DAYS');
  });
});
