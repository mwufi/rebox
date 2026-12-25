/**
 * The explorer's side of a sign-in (CONTRACTS §18). The verifier stays in this tab while the browser
 * is at the provider; a code that comes back is worth nothing without it.
 */
import { ApiError, createClient, type Client } from '../api';
import { HOME, entryFor, locate, saveServer, serverHref, type ServerEntry } from './servers';

const STORE = 'rebox.signIn';

interface Pending {
  key: string;
  verifier: string;
  invite?: string;
  connect?: boolean;
}

/** How the last trip to a provider ended, for the page that opens after it. */
export interface Arrival {
  connected?: string;
  error?: string;
  invite?: string;
  connect?: boolean;
}

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** Leaves for the provider. `client` carries the account when the provider is being added to it. */
export async function startSignIn(server: ServerEntry, provider: string, opts: { invite?: string; connect?: Client; returnTo?: string } = {}): Promise<void> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const client = opts.connect ?? createClient({ base: server.url });
  const { url } = await client.startSignIn({
    provider,
    challenge,
    return_to: opts.returnTo ?? window.location.origin + window.location.pathname + window.location.search,
    ...(opts.invite ? { invite: opts.invite } : {}),
    ...(opts.connect ? { connect: true } : {}),
  });
  const pending: Pending = { key: server.key, verifier, invite: opts.invite, connect: !!opts.connect };
  sessionStorage.setItem(STORE, JSON.stringify(pending));
  window.location.assign(url);
}

const PROBLEMS: Record<string, string> = {
  provider_refused: 'The sign-in did not go through. Try again.',
  provider_unavailable: 'The sign-in service did not answer. Try again in a moment.',
};
const EXPIRED = 'This sign-in has expired. Start again.';

let arrival: Arrival | null = null;
export const lastArrival = () => arrival;
export const clearArrival = () => {
  arrival = null;
};

function takePending(): Pending | null {
  try {
    const raw = sessionStorage.getItem(STORE);
    sessionStorage.removeItem(STORE);
    return raw ? (JSON.parse(raw) as Pending) : null;
  } catch {
    return null;
  }
}

/** Runs before the first render: trades a code in the address for a token and saves it. */
export async function returnFromProvider(): Promise<void> {
  const answer = new URLSearchParams(window.location.hash.slice(1));
  const code = answer.get('rebox_code');
  const error = answer.get('rebox_error');
  if (!code && !error) return;
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  const pending = takePending();
  const { key } = locate(window.location.pathname);
  const again = { invite: pending?.invite, connect: pending?.connect };
  if (error) {
    if (error !== 'cancelled') arrival = { ...again, error: PROBLEMS[error] ?? PROBLEMS.provider_refused };
    return;
  }
  if (!pending || pending.key !== key) {
    arrival = { error: EXPIRED };
    return;
  }
  const server = entryFor(key);
  try {
    const done = await createClient({ base: server.url }).finishSignIn({ code: code!, verifier: pending.verifier });
    if ('connected' in done) arrival = { connected: done.connected };
    else saveServer({ ...server, token: done.token, pin: undefined });
  } catch (err) {
    arrival = { ...again, error: sentence(err) };
  }
}

/** An error from the server as a sentence. */
export function sentence(err: unknown): string {
  if (!(err instanceof ApiError)) return 'The graph did not answer. Try again in a moment.';
  if (err.body?.error === 'invalid_code') return EXPIRED;
  return err.message.charAt(0).toUpperCase() + err.message.slice(1) + (/[.!?]$/.test(err.message) ? '' : '.');
}

/** The graph's front page as a full address, for a sign-in that starts on /join. */
export const frontPage = (key: string) => window.location.origin + (key === HOME ? '/' : serverHref(key));
