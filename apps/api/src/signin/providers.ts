/** The sign-in providers this server offers, and what each one tells us about a person (CONTRACTS §18). */
import * as oidc from 'openid-client';
import { ApiError } from '../errors.js';

export interface ProviderConfig {
  id: string;
  /** What the button says. */
  name: string;
  /** An OpenID Connect issuer; null for X, which has OAuth 2.0 but no id_token. */
  issuer: string | null;
  clientId: string;
  /** Null for a public client, which proves itself with PKCE alone. */
  clientSecret: string | null;
  scope: string;
  prompt?: string;
  /**
   * Where a work domain comes from: Google's `hd` claim (an address alone does not prove a Google
   * Workspace account), the verified email of the graph's own provider, or nowhere.
   */
  domain: 'hd' | 'email' | null;
  /** Count the email as verified although the provider does not say so (Microsoft Entra). */
  trustEmail?: boolean;
  /** Tests point X at a local stand-in. */
  x?: { authorize: string; token: string; me: string };
}

/** A person as a provider vouches for them. */
export interface Identity {
  issuer: string;
  subject: string;
  provider: string;
  name: string | null;
  handle: string | null;
  avatar: string | null;
  /** Lower case, and only when the provider verified it. */
  email: string | null;
  domain: string | null;
}

export interface SignInPart {
  state: string;
  nonce: string;
  verifier: string;
  redirectUri: string;
}

export interface Provider {
  id: string;
  name: string;
  /** Resolves when the provider can be reached. */
  ready(): Promise<void>;
  /** The provider's page to send the browser to. */
  url(part: SignInPart): Promise<string>;
  /** Trades the answer in `search` for the person's identity. */
  finish(search: string, part: SignInPart): Promise<Identity>;
}

const X = { authorize: 'https://x.com/i/oauth2/authorize', token: 'https://api.x.com/2/oauth2/token', me: 'https://api.x.com/2/users/me' };
const X_ISSUER = 'https://x.com';
const REDISCOVER_MS = 24 * 3600_000;

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const picture = (v: unknown): string | null => {
  const url = text(v, 1000);
  return url && /^https:\/\//.test(url) ? url : null;
};

export const unavailable = (name: string) => new ApiError(503, 'provider_unavailable', `${name} did not answer; try again in a moment`);

export function createProvider(config: ProviderConfig): Provider {
  let cached: { at: number; value: Promise<oidc.Configuration> } | null = null;

  async function load(): Promise<oidc.Configuration> {
    if (config.issuer === null) {
      const x = config.x ?? X;
      const made = new oidc.Configuration(
        { issuer: X_ISSUER, authorization_endpoint: x.authorize, token_endpoint: x.token },
        config.clientId,
        undefined,
        oidc.ClientSecretBasic(config.clientSecret ?? ''),
      );
      if (x.token.startsWith('http://')) oidc.allowInsecureRequests(made);
      return made;
    }
    return oidc.discovery(
      new URL(config.issuer),
      config.clientId,
      undefined,
      config.clientSecret ? oidc.ClientSecretPost(config.clientSecret) : oidc.None(),
      config.issuer.startsWith('http://') ? { execute: [oidc.allowInsecureRequests] } : undefined,
    );
  }

  function client(): Promise<oidc.Configuration> {
    if (cached && Date.now() - cached.at < REDISCOVER_MS) return cached.value;
    const entry = { at: Date.now(), value: load() };
    cached = entry;
    entry.value.catch(() => {
      if (cached === entry) cached = null;
    });
    return entry.value;
  }

  async function fromX(c: oidc.Configuration, accessToken: string): Promise<Identity> {
    const me = new URL((config.x ?? X).me);
    me.searchParams.set('user.fields', 'profile_image_url');
    const res = await oidc.fetchProtectedResource(c, accessToken, me, 'GET');
    const { data } = (await res.json()) as { data?: { id?: unknown; name?: unknown; username?: unknown; profile_image_url?: unknown } };
    const subject = text(data?.id, 100);
    if (!subject) throw new Error('X answered without a user');
    return {
      issuer: X_ISSUER,
      subject,
      provider: config.id,
      name: text(data!.name, 200),
      handle: text(data!.username, 64),
      avatar: picture(data!.profile_image_url),
      email: null,
      domain: null,
    };
  }

  async function fromClaims(c: oidc.Configuration, tokens: Awaited<ReturnType<typeof oidc.authorizationCodeGrant>>): Promise<Identity> {
    const token = tokens.claims()!;
    let claims: Record<string, unknown> = token;
    if (!claims.name && c.serverMetadata().userinfo_endpoint) {
      claims = { ...(await oidc.fetchUserInfo(c, tokens.access_token, token.sub)), ...claims };
    }
    const verified = claims.email_verified === true || config.trustEmail === true;
    const email = verified ? (text(claims.email, 320)?.toLowerCase() ?? null) : null;
    const handle = text(claims.preferred_username, 64);
    return {
      issuer: token.iss,
      subject: token.sub,
      provider: config.id,
      name: text(claims.name, 200),
      handle: handle && !handle.includes('@') ? handle : null,
      avatar: picture(claims.picture),
      email,
      domain:
        config.domain === 'hd' ? (text(claims.hd, 253)?.toLowerCase() ?? null) : config.domain === 'email' && email ? email.slice(email.lastIndexOf('@') + 1) : null,
    };
  }

  return {
    id: config.id,
    name: config.name,
    async ready() {
      await client();
    },
    async url({ state, nonce, verifier, redirectUri }) {
      return oidc.buildAuthorizationUrl(await client(), {
        redirect_uri: redirectUri,
        scope: config.scope,
        state,
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
        ...(config.issuer === null ? {} : { nonce }),
        ...(config.prompt ? { prompt: config.prompt } : {}),
      }).href;
    },
    async finish(search, { state, nonce, verifier, redirectUri }) {
      const c = await client();
      const tokens = await oidc.authorizationCodeGrant(c, new URL(redirectUri + search), {
        pkceCodeVerifier: verifier,
        expectedState: state,
        ...(config.issuer === null ? {} : { expectedNonce: nonce, idTokenExpected: true }),
      });
      return config.issuer === null ? fromX(c, tokens.access_token) : fromClaims(c, tokens);
    },
  };
}

/** Reads the providers from the environment; each is offered once its client id is set. */
export function providersFromEnv(env: NodeJS.ProcessEnv): ProviderConfig[] {
  const get = (key: string) => env[key]?.trim() || null;
  const need = (key: string, because: string) => {
    const v = get(key);
    if (!v) throw new Error(`${key} is required when ${because} is set`);
    return v;
  };
  const list: ProviderConfig[] = [];
  const google = get('GOOGLE_CLIENT_ID');
  if (google) {
    list.push({
      id: 'google',
      name: 'Google',
      issuer: 'https://accounts.google.com',
      clientId: google,
      clientSecret: need('GOOGLE_CLIENT_SECRET', 'GOOGLE_CLIENT_ID'),
      scope: 'openid email profile',
      prompt: 'select_account',
      domain: 'hd',
    });
  }
  const x = get('X_CLIENT_ID');
  if (x) {
    list.push({ id: 'x', name: 'X', issuer: null, clientId: x, clientSecret: need('X_CLIENT_SECRET', 'X_CLIENT_ID'), scope: 'tweet.read users.read', domain: null });
  }
  const cosign = get('COSIGN_CLIENT_ID');
  if (cosign) list.push({ id: 'cosign', name: 'Cosign', issuer: 'https://api.cosign.co', clientId: cosign, clientSecret: null, scope: 'openid profile', domain: null });
  const issuer = get('OIDC_ISSUER');
  if (issuer) {
    if (!URL.canParse(issuer)) throw new Error(`invalid OIDC_ISSUER: ${issuer} (an address such as https://login.example.com)`);
    const { protocol, hostname } = new URL(issuer);
    if (protocol !== 'https:' && hostname !== 'localhost' && hostname !== '127.0.0.1') throw new Error('OIDC_ISSUER must be an https address');
    list.push({
      id: 'sso',
      name: get('OIDC_NAME') ?? 'single sign-on',
      issuer,
      clientId: need('OIDC_CLIENT_ID', 'OIDC_ISSUER'),
      clientSecret: get('OIDC_CLIENT_SECRET'),
      scope: 'openid email profile',
      domain: 'email',
      trustEmail: get('OIDC_TRUST_EMAIL') === 'true',
    });
  }
  return list;
}
