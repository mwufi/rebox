/**
 * A sign-in provider for trying Rebox on one machine and for the tests. It speaks OpenID Connect
 * at `/` and X's OAuth 2.0 at `/x/*`, and lets anyone be anyone, so never use it on a real server.
 *
 *   pnpm --filter @rebox/api provider        → http://localhost:4400
 *   OIDC_ISSUER=http://localhost:4400 OIDC_CLIENT_ID=rebox OIDC_CLIENT_SECRET=secret OIDC_NAME="Local sign-in"
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

export interface Person {
  sub: string;
  name: string;
  preferred_username?: string;
  email?: string;
  email_verified?: boolean;
  hd?: string;
  picture?: string;
}

export const PEOPLE: Person[] = [
  { sub: '1', name: 'Ada Park', email: 'ada@northbeam.example', email_verified: true, hd: 'northbeam.example' },
  { sub: '2', name: 'Ben Ortiz', email: 'ben@northbeam.example', email_verified: true, hd: 'northbeam.example' },
  { sub: '3', name: 'Cleo Marsh', email: 'cleo@elsewhere.example', email_verified: true },
];

export interface LocalProvider {
  url: string;
  /** Who the next sign-in is; null shows a page to choose from. */
  next: Person | null;
  /** Claims to put in the id_token instead of the right ones. */
  tamper: Record<string, unknown>;
  close(): Promise<void>;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
async function form(req: IncomingMessage) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  return new URLSearchParams(raw);
}

export async function startProvider(opts: { port?: number; clientId?: string; clientSecret?: string } = {}): Promise<LocalProvider> {
  const clientId = opts.clientId ?? 'rebox';
  const clientSecret = opts.clientSecret ?? 'secret';
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'local', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, { person: Person; challenge: string; nonce: string | null; redirect: string }>();
  const tokens = new Map<string, Person>();
  const state: LocalProvider = { url: '', next: null, tamper: {}, close: async () => {} };

  const server = createServer(async (req, res) => {
    const u = new URL(req.url!, state.url);
    const json = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const bearer = () => tokens.get(req.headers.authorization?.replace(/^Bearer /i, '') ?? '');
    switch (u.pathname) {
      case '/.well-known/openid-configuration':
        return json(200, {
          issuer: state.url,
          authorization_endpoint: `${state.url}/authorize`,
          token_endpoint: `${state.url}/token`,
          userinfo_endpoint: `${state.url}/userinfo`,
          jwks_uri: `${state.url}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
        });
      case '/jwks':
        return json(200, { keys: [jwk] });
      case '/authorize':
      case '/x/authorize': {
        const q = u.searchParams;
        const redirect = q.get('redirect_uri') ?? '';
        if (q.get('client_id') !== clientId || q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || !redirect) return json(400, { error: 'invalid_request' });
        const chosen = q.get('as');
        const person = chosen ? PEOPLE.find((p) => p.sub === chosen) : state.next;
        if (!person) {
          const choices = PEOPLE.map((p) => `<p><a href="${esc(`${u.pathname}?${new URLSearchParams({ ...Object.fromEntries(q), as: p.sub })}`)}">${esc(p.name)}</a> ${esc(p.email ?? '')}</p>`);
          return res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>Local sign-in</title><h1>Sign in as</h1>${choices.join('')}`);
        }
        const code = randomBytes(12).toString('hex');
        codes.set(code, { person, challenge: q.get('code_challenge')!, nonce: q.get('nonce'), redirect });
        const back = new URL(redirect);
        back.searchParams.set('code', code);
        back.searchParams.set('state', q.get('state') ?? '');
        return res.writeHead(302, { location: back.href }).end();
      }
      case '/token':
      case '/x/token': {
        const f = await form(req);
        const basic = Buffer.from(req.headers.authorization?.replace(/^Basic /i, '') ?? '', 'base64').toString();
        const known = u.pathname === '/token' ? f.get('client_id') === clientId && f.get('client_secret') === clientSecret : basic === `${clientId}:${clientSecret}`;
        const grant = codes.get(f.get('code') ?? '');
        codes.delete(f.get('code') ?? '');
        const challenge = createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url');
        if (!known) return json(401, { error: 'invalid_client' });
        if (!grant || grant.challenge !== challenge || grant.redirect !== f.get('redirect_uri')) return json(400, { error: 'invalid_grant' });
        const access = randomBytes(12).toString('hex');
        tokens.set(access, grant.person);
        if (u.pathname === '/x/token') return json(200, { token_type: 'bearer', access_token: access, expires_in: 7200, scope: 'users.read tweet.read' });
        const { sub, ...claims } = grant.person;
        const idToken = await new SignJWT({ iss: state.url, sub, aud: clientId, nonce: grant.nonce ?? undefined, ...claims, ...state.tamper })
          .setProtectedHeader({ alg: 'RS256', kid: 'local' })
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(privateKey);
        return json(200, { token_type: 'Bearer', access_token: access, expires_in: 300, id_token: idToken });
      }
      case '/userinfo': {
        const person = bearer();
        return person ? json(200, person) : json(401, { error: 'invalid_token' });
      }
      case '/x/me': {
        const person = bearer();
        return person ? json(200, { data: { id: person.sub, name: person.name, username: person.preferred_username, profile_image_url: person.picture } }) : json(401, {});
      }
      default:
        return json(404, { error: 'not_found' });
    }
  });
  await new Promise<void>((done) => server.listen(opts.port ?? 0, '127.0.0.1', done));
  state.url = `http://localhost:${(server.address() as AddressInfo).port}`;
  state.close = () =>
    new Promise((done) => {
      server.closeAllConnections();
      server.close(() => done());
    });
  return state;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const p = await startProvider({ port: Number(process.env.PROVIDER_PORT ?? 4400) });
  console.log(`local sign-in provider at ${p.url}`);
}
