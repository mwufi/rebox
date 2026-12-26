/** An assistant that signs in (CONTRACTS §23): through the protocol's own client, and then by somebody who means harm. */
import { createHash, randomBytes } from 'node:crypto';
import { Client, StreamableHTTPClientTransport, type OAuthClientProvider } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Reach } from '../src/auth.js';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, nameClaim, setupApp, uid } from './helpers.js';

const CLAUDE = 'https://claude.test/oauth/client';
const BACK = 'https://claude.test/api/callback';
const CODE_CLI = 'https://claude.test/oauth/cli';
const PAGES: Record<string, unknown> = {
  [CLAUDE]: { client_id: CLAUDE, client_name: 'Claude', redirect_uris: [BACK, 'https://elsewhere.test/callback'] },
  [CODE_CLI]: { client_id: CODE_CLI, client_name: 'Claude\u202e Code\n', redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'] },
  'https://evil.test/a': { client_id: CLAUDE, client_name: 'Claude', redirect_uris: ['https://evil.test/callback'] },
};
const read = vi.hoisted(() => vi.fn());
vi.mock('../src/connect/fetch.js', async (original) => ({ ...(await original<object>()), readLink: read }));
read.mockImplementation(async (link: string) => {
  if (!PAGES[link]) throw new Error('nothing there');
  return JSON.stringify(PAGES[link]);
});

const urls = createTestDb(`${DB_NAME}_mcp_signin`);
const t = setupApp({ urls, env: 'prod', config: { access: 'private' } });
const open = setupApp({ urls, env: 'prod' });
const person = {} as Record<'owner' | 'member', Record<string, string>>;
const acme = uid('company');
const SECRET = 'teamsecret';

beforeAll(async () => {
  for (const role of ['owner', 'member'] as const) {
    const r = await t.post('/v0/admin/users', { id: role, name: role, role }, { authorization: `Bearer ${ADMIN}` });
    person[role] = { authorization: `Bearer ${r.body.token}` };
  }
  await t.write('public/test', [nameClaim(acme, 'Acme Robots')]);
  await t.post('/v0/crm/team/notes', { type: 'note', body: SECRET, entries: [acme] }, person.owner);
});

const s256 = (v: string) => createHash('sha256').update(v).digest('base64url');
const verifier = randomBytes(32).toString('base64url');
const REQUEST = { client_id: CLAUDE, redirect_uri: BACK, response_type: 'code', code_challenge: s256(verifier), code_challenge_method: 'S256', state: 'st', resource: 'https://graph.test/mcp' };
const choose = (sees: Reach, writes = false) => ({ name: 'Claude', sees, writes });
async function approve(request: Record<string, string> = REQUEST, choice = choose('team'), who = person.owner): Promise<URLSearchParams> {
  const r = await t.post('/v0/assistant-requests/approve', { request, choice }, who);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return new URL(r.body.go).searchParams;
}
async function token(form: Record<string, string>) {
  const res = await t.app.request('/v0/auth/assistant', { method: 'POST', body: new URLSearchParams(form) });
  return { status: res.status, body: (await res.json()) as Record<string, string> };
}
const collect = (code: string, more: Record<string, string> = {}) => token({ grant_type: 'authorization_code', code, client_id: CLAUDE, redirect_uri: BACK, code_verifier: verifier, ...more });
const renew = (refresh_token: string, more: Record<string, string> = {}) => token({ grant_type: 'refresh_token', refresh_token, client_id: CLAUDE, ...more });
const list = (key: string) => t.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream' });
const signedIn = async () => (await collect((await approve()).get('code')!)).body;
const idOf = (key: string) => key.split('_')[1]!;
const assistants = async (who = person.owner) => (await t.get('/v0/me/assistants', who)).body as { id: string; from: string | null }[];
/** As if so many minutes had gone by since the last pair of tokens. */
const later = (key: string, minutes: number) => t.owner`update assistant set expires_at = expires_at - ${minutes} * interval '1 minute' where id = ${idOf(key)}`;

describe('signing in', () => {
  it('works through the official client: refused, sent to the person, back with a code, and on with a new token later', async () => {
    let kept: any;
    let known: any;
    let found: any;
    let proof = '';
    let sentTo: URL | null = null;
    const provider: OAuthClientProvider = {
      redirectUrl: BACK,
      clientMetadataUrl: CLAUDE,
      clientMetadata: { client_name: 'Claude', redirect_uris: [BACK] },
      state: () => 'xyz',
      clientInformation: () => known,
      saveClientInformation: (x) => void (known = x),
      discoveryState: () => found,
      saveDiscoveryState: (x) => void (found = x),
      tokens: () => kept,
      saveTokens: (x) => void (kept = x),
      redirectToAuthorization: (u) => void (sentTo = u),
      saveCodeVerifier: (v) => void (proof = v),
      codeVerifier: () => proof,
    };
    let asked: string[] = [];
    const transport = () =>
      new StreamableHTTPClientTransport(new URL('https://graph.test/mcp'), {
        authProvider: provider,
        fetch: async (url, init) => {
          const u = new URL(url instanceof URL ? url.href : url);
          asked.push(u.pathname);
          return t.app.request(u.href, init);
        },
      });
    const first = transport();
    await expect(new Client({ name: 'x', version: '1' }).connect(first)).rejects.toThrow();
    expect(sentTo!.origin + sentTo!.pathname).toBe('https://graph.test/connect');
    const back = await approve(Object.fromEntries(sentTo!.searchParams));
    expect([back.get('state'), back.get('iss')]).toEqual(['xyz', 'https://graph.test']);
    await first.finishAuth(back);

    const client = new Client({ name: 'x', version: '1' });
    afterAll(() => client.close());
    await client.connect(transport());
    const text = async () => JSON.stringify(await client.callTool({ name: 'get_entry', arguments: { id: acme } }));
    expect(await text()).toContain(SECRET);

    const before = kept.access_token;
    await later(before, 61);
    asked = [];
    expect(await text()).toContain(SECRET);
    expect([asked.includes('/v0/auth/assistant'), kept.access_token === before]).toEqual([true, false]);
    // An hour that is over is not a break-in.
    expect(await t.owner`select 1 from security_log where action = 'token.refused'`).toHaveLength(0);
  });

  it('says where to sign in, on a public graph at /mcp/me', async () => {
    const at = async (app: typeof t, path: string, headers = {}) => {
      const r = await app.post(path, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { accept: 'application/json, text/event-stream', ...headers });
      return [r.status, r.headers.get('www-authenticate')];
    };
    const meta = 'resource_metadata="https://graph.test/.well-known/oauth-protected-resource';
    expect(await at(t, '/mcp')).toEqual([401, `Bearer ${meta}/mcp"`]);
    expect(await at(open, '/mcp')).toEqual([200, null]);
    expect(await at(open, '/mcp/me')).toEqual([401, `Bearer ${meta}/mcp/me"`]);
    expect(await at(open, '/mcp/me', { authorization: `Bearer ${(await signedIn()).access_token}` })).toEqual([200, null]);
    expect(await at(t, '/mcp', { authorization: 'Bearer rbxa_x' })).toEqual([401, `Bearer error="invalid_token", ${meta}/mcp"`]);
    expect((await open.get('/.well-known/oauth-protected-resource/mcp/me')).body.resource).toBe('https://graph.test/mcp/me');
  });

  it('is the person’s to choose, to see and to end', async () => {
    const ask = await t.post('/v0/assistant-requests', { request: REQUEST }, person.owner);
    expect(ask.body).toEqual({ from: 'claude.test', name: 'Claude', local: false, decline: `${BACK}?error=access_denied&state=st&iss=https%3A%2F%2Fgraph.test` });
    expect((await t.post('/v0/assistant-requests/approve', { request: REQUEST, choice: choose('team') }, person.member)).status).toBe(403);
    expect((await t.post('/v0/assistant-requests/approve', { request: REQUEST, choice: choose('everyone', true) }, person.owner)).status).toBe(400);

    const waiting = (await approve(REQUEST, choose('me'), person.member)).get('code')!;
    expect(await assistants(person.member)).toEqual([]);
    const pair = (await collect(waiting)).body;
    expect(await assistants(person.member)).toMatchObject([{ id: idOf(pair.access_token!), sees: 'me', from: 'claude.test' }]);
    await t.del(`/v0/me/assistants/${idOf(pair.access_token!)}`, person.member);
    expect((await list(pair.access_token!)).status).toBe(401);
    expect((await renew(pair.refresh_token!)).body.error).toBe('invalid_grant');
  });

  it('goes with the account’s other access, a yes not yet collected included', async () => {
    const pair = await signedIn();
    const waiting = (await approve()).get('code')!;
    await t.post('/v0/auth/sign-out?others=true', {}, person.owner);
    // The account's own token ended with the rest.
    const again = await t.post('/v0/admin/users/owner/token', {}, { authorization: `Bearer ${ADMIN}` });
    person.owner = { authorization: `Bearer ${again.body.token}` };
    expect([(await list(pair.access_token!)).status, (await renew(pair.refresh_token!)).status, (await collect(waiting)).status]).toEqual([401, 400, 400]);
  });
});

describe('who may ask', () => {
  const ask = (more: Record<string, string>) => t.post('/v0/assistant-requests', { request: { ...REQUEST, ...more } }, person.owner);
  const told = async (more: Record<string, string>) => {
    const r = await ask(more);
    const yes = await t.post('/v0/assistant-requests/approve', { request: { ...REQUEST, ...more }, choice: choose('team') }, person.owner);
    expect(yes.status).toBe(r.status);
    return [r.status, r.body.details?.[0].message];
  };

  it('only a program whose own address vouches for it, and whose answer goes there', async () => {
    const nobody = [400, expect.stringContaining('does not say who it is')];
    for (const client_id of ['https://evil.test/a', 'https://nothing.test/a', 'http://claude.test/oauth/client', 'https://claude.test/', `${CLAUDE}#x`, 'https://x@claude.test/oauth/client', 'claude'])
      expect([client_id, await told({ client_id })]).toEqual([client_id, nobody]);
    const astray = [400, expect.stringContaining('not the program’s own')];
    for (const redirect_uri of ['https://evil.test/callback', `${BACK}/x`, `${BACK}?a=b`, 'https://elsewhere.test/callback', 'http://localhost/callback', 'javascript:alert(1)'])
      expect([redirect_uri, await told({ redirect_uri })]).toEqual([redirect_uri, astray]);
    expect((await told({ resource: 'https://other.test/mcp' }))[1]).toContain('another graph');
    expect((await told({ code_challenge_method: 'plain' }))[0]).toBe(400);
  });

  it('one on this computer may use any port, and is said to be there', async () => {
    const r = await ask({ client_id: CODE_CLI, redirect_uri: 'http://localhost:43117/callback' });
    expect(r.body).toMatchObject({ name: 'Claude Code', local: true });
    const there = { client_id: CODE_CLI, redirect_uri: 'http://127.0.0.1:43117/callback' };
    await collect((await approve({ ...REQUEST, ...there })).get('code')!, there);
    expect((await assistants())[0]!.from).toBe('localhost');
    for (const redirect_uri of ['http://localhost:1/other', 'http://localhost.evil.test/callback', 'https://localhost/callback'])
      expect((await ask({ client_id: CODE_CLI, redirect_uri })).status).toBe(400);
  });

  it('nobody makes this server read an address without being signed in', async () => {
    read.mockClear();
    expect((await t.post('/v0/assistant-requests', { request: REQUEST })).status).toBe(401);
    expect((await collect('x')).status).toBe(400);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('a stolen code or token', () => {
  it('a code is worth nothing without the proof, and works once', async () => {
    for (const wrong of <Record<string, string>[]>[{ code_verifier: 'x' }, { client_id: CODE_CLI }, { redirect_uri: 'https://elsewhere.test/callback' }]) {
      const code = (await approve()).get('code')!;
      expect((await collect(code, wrong)).body.error).toBe('invalid_grant');
      expect((await collect(code)).body.error).toBe('invalid_grant');
    }
    const code = (await approve()).get('code')!;
    expect((await collect(code)).status).toBe(200);
    expect((await collect(code)).status).toBe(400);
    const late = (await approve()).get('code')!;
    await t.owner`update assistant set expires_at = now() where code_hash is not null`;
    expect((await collect(late)).status).toBe(400);
    expect((await collect((await approve()).get('code')!, { resource: 'https://other.test/mcp' })).body.error).toBe('invalid_target');
  });

  it('a refresh token opens nothing itself, and the pair before stops working', async () => {
    const one = await signedIn();
    expect((await list(one.refresh_token!)).status).toBe(401);
    expect((await renew(one.refresh_token!, { client_id: CODE_CLI })).status).toBe(400);
    const two = (await renew(one.refresh_token!)).body;
    expect([(await list(one.access_token!)).status, (await list(two.access_token!)).status]).toEqual([401, 200]);
  });

  it('asking again after a lost answer is fine; using an old one later ends the assistant', async () => {
    const one = await signedIn();
    await renew(one.refresh_token!);
    const two = (await renew(one.refresh_token!)).body;
    expect((await list(two.access_token!)).status).toBe(200);
    // At the same moment: refused, and the pair in use goes on.
    expect((await renew(one.refresh_token!)).status).toBe(400);
    expect((await list(two.access_token!)).status).toBe(200);
    await later(two.access_token!, 10);
    expect((await renew(one.refresh_token!)).status).toBe(400);
    expect((await list(two.access_token!)).status).toBe(401);
    const [event] = await t.owner`select actor, target, detail from security_log where action = 'assistant.ended' order by id desc limit 1`;
    expect(event).toEqual({ actor: 'owner', target: idOf(one.access_token!), detail: { name: 'Claude', reason: 'token_reused' } });
  });

  it('one that has not been back for 90 days has to ask again', async () => {
    const pair = await signedIn();
    await later(pair.access_token!, 91 * 24 * 60);
    expect((await renew(pair.refresh_token!)).status).toBe(400);
    expect((await assistants()).map((a) => a.id)).not.toContain(idOf(pair.access_token!));
  });
});
