import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient, type ServerCard } from '../src/api';
import { ServerGate } from '../src/components/Servers';
import { clearCache } from '../src/lib/hooks';
import { openShelves } from '../src/lib/lists';
import { HOME, entryFor, saveServer } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { checkServer, clearTrust, proveServer } from '../src/lib/trust';

const URL_ = 'https://books.example.com';
const KEY = 'books.example.com';
const b64url = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** A stand-in Rebox server with its own key pair; `claims` overrides the address it signs for. */
async function fakeServer(opts: { name?: string; claims?: string; proof?: boolean } = {}) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const key = b64url(await crypto.subtle.exportKey('spki', pair.publicKey));
  const calls: { path: string; auth: string | undefined }[] = [];
  const card: ServerCard = { rebox: 'v0', name: opts.name ?? 'Reading Room', description: null, access: 'public', kinds: ['book', 'list'], you: { role: 'anonymous', can_read: true } };
  const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const auth = (init.headers as Record<string, string> | undefined)?.authorization;
    calls.push({ path: url.pathname, auth });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/v0/server/proof') {
      if (opts.proof === false) return json({ error: 'not_found' }, 404);
      const text = `rebox-proof-v1\n${url.searchParams.get('nonce')}\n${opts.claims ?? url.searchParams.get('origin')}`;
      return json({ key, signature: b64url(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(text))) });
    }
    if (url.pathname === '/v0/server') return json(auth ? { ...card, you: { role: 'user', can_read: true, id: 'ada', name: 'Ada', layers: ['user/ada/lists'], local_ids: 'uaaa-' } } : card);
    return json({ error: 'not_found' }, 404);
  });
  return { key, calls, fetch: fetch as unknown as typeof globalThis.fetch, tokens: () => calls.filter((c) => c.auth).map((c) => c.path) };
}

beforeEach(() => {
  clearTrust();
  clearCache();
});
afterEach(() => vi.unstubAllGlobals());

describe('a server proves its key', () => {
  it('accepts a signature made for the address it was asked at', async () => {
    const real = await fakeServer();
    vi.stubGlobal('fetch', real.fetch);
    expect(await proveServer(URL_)).toBe(real.key);
    expect(real.tokens()).toEqual([]);
  });

  it('rejects a proof signed for another address, a missing proof and no answer', async () => {
    vi.stubGlobal('fetch', (await fakeServer({ claims: 'https://new.example.com' })).fetch);
    expect(await proveServer(URL_)).toBeNull();
    vi.stubGlobal('fetch', (await fakeServer({ proof: false })).fetch);
    expect(await proveServer(URL_)).toBeNull();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    expect(await proveServer(URL_)).toBeNull();
  });
});

describe('a token goes only to the server that was pinned', () => {
  it('pins the key the first time and trusts the same key afterwards', async () => {
    const real = await fakeServer();
    vi.stubGlobal('fetch', real.fetch);
    saveServer({ key: KEY, url: URL_, name: 'Reading Room', token: 'rbxu_ada_x' });
    expect(await checkServer(entryFor(KEY))).toBe('ok');
    expect(entryFor(KEY).pin).toBe(real.key);
    clearTrust();
    expect(await checkServer(entryFor(KEY))).toBe('ok');
  });

  it('says changed when another key, or no proof at all, answers at a pinned address', async () => {
    const real = await fakeServer();
    saveServer({ key: KEY, url: URL_, token: 'rbxu_ada_x', pin: real.key });
    vi.stubGlobal('fetch', (await fakeServer()).fetch);
    expect(await checkServer(entryFor(KEY))).toBe('changed');
    clearTrust();
    vi.stubGlobal('fetch', (await fakeServer({ proof: false })).fetch);
    expect(await checkServer(entryFor(KEY))).toBe('changed');
    expect(entryFor(KEY).pin).toBe(real.key);
  });

  it('leaves a server from before identities as it was, and never asks the home server', async () => {
    const old = await fakeServer({ proof: false });
    vi.stubGlobal('fetch', old.fetch);
    saveServer({ key: KEY, url: URL_, token: 'rbxu_ada_x' });
    expect(await checkServer(entryFor(KEY))).toBe('unverified');
    expect(entryFor(KEY).pin).toBeUndefined();
    old.calls.length = 0;
    expect(await checkServer({ key: HOME, url: '', token: 'rbxu_ada_x' })).toBe('ok');
    expect(old.calls).toEqual([]);
  });

  it('forgets the pin with the token, so signing in again trusts the server afresh', () => {
    saveServer({ key: KEY, url: URL_, token: 'rbxu_ada_x', pin: 'abc' });
    saveServer({ ...entryFor(KEY), name: 'Reading Room' });
    expect(entryFor(KEY).pin).toBe('abc');
    saveServer({ ...entryFor(KEY), token: undefined });
    expect(entryFor(KEY).pin).toBeUndefined();
  });
});

describe('someone else answers at a saved address', () => {
  it('shows a warning, keeps the saved name and sends the newcomer no token', async () => {
    const real = await fakeServer();
    const newcomer = await fakeServer({ name: 'Reading Room (new owner)' });
    saveServer({ key: KEY, url: URL_, name: 'Reading Room', token: 'rbxu_ada_x', pin: real.key });
    vi.stubGlobal('fetch', newcomer.fetch);
    render(
      <ServerProvider serverKey={KEY}>
        <ServerGate />
      </ServerProvider>,
    );
    expect(await screen.findByRole('heading', { name: 'This address no longer proves it is Reading Room' })).toBeTruthy();
    expect(screen.getByText(/Your token was not sent/)).toBeTruthy();
    expect(newcomer.calls.map((c) => c.path)).toEqual(['/v0/server/proof', '/v0/server']);
    expect(newcomer.tokens()).toEqual([]);
    expect(entryFor(KEY)).toMatchObject({ name: 'Reading Room', token: 'rbxu_ada_x', pin: real.key });
  });

  it('sends the token to the pinned server as before', async () => {
    const real = await fakeServer();
    saveServer({ key: KEY, url: URL_, name: 'Reading Room', token: 'rbxu_ada_x', pin: real.key });
    vi.stubGlobal('fetch', real.fetch);
    render(
      <ServerProvider serverKey={KEY}>
        <ServerGate />
      </ServerProvider>,
    );
    await waitFor(() => expect(real.tokens()).toEqual(['/v0/server']));
    expect(real.calls.map((c) => c.path)).toEqual(['/v0/server/proof', '/v0/server']);
  });

  it('keeps its lists off the Lists page without sending it the token', async () => {
    const real = await fakeServer();
    const newcomer = await fakeServer();
    vi.stubGlobal('fetch', newcomer.fetch);
    const home = createClient({ fetch: newcomer.fetch });
    const sf: ServerCard = { rebox: 'v0', name: 'SF Startups', description: null, access: 'public', kinds: [], you: { role: 'user', can_read: true, id: 'ada', layers: [], local_ids: 'uaaa-' } };
    const servers = [{ key: HOME, url: '', token: 'a' }, { key: KEY, url: URL_, token: 'rbxu_ada_x', pin: real.key }];
    expect((await openShelves(servers, { key: HOME, client: home, card: sf })).map((s) => s.server.key)).toEqual([HOME]);
    expect(newcomer.tokens()).toEqual([]);
  });
});
