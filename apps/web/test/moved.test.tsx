import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient, type ServerCard } from '../src/api';
import { MovedNotice } from '../src/components/Notices';
import { clearCache } from '../src/lib/hooks';
import { openShelves } from '../src/lib/lists';
import { HOME, entryFor, readServers, saveServer, successorOf, type ServerEntry } from '../src/lib/servers';
import { ServerProvider, useSession } from '../src/lib/session';
import { clearTrust, followMove, lastMove } from '../src/lib/trust';

const OLD = 'old.example.com';
const NEW = 'new.example.com';
const HERE = 'http://localhost:3000';
const b64url = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const newPair = () => crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);

interface Host {
  pair?: CryptoKeyPair;
  id?: string;
  movedTo?: string;
  name?: string;
}

/** Stand-in servers by host name; one without a key pair gives no proof. */
async function network(hosts: Record<string, Host>) {
  const calls: { host: string; path: string; auth: string | undefined }[] = [];
  const keys: Record<string, string> = {};
  for (const [host, h] of Object.entries(hosts)) if (h.pair) keys[host] = b64url(await crypto.subtle.exportKey('spki', h.pair.publicKey));
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const h = hosts[url.host];
    const auth = (init.headers as Record<string, string> | undefined)?.authorization;
    calls.push({ host: url.host, path: url.pathname, auth });
    if (!h) throw new TypeError('Failed to fetch');
    if (url.pathname === '/v0/server/proof') {
      if (!h.pair) return json({ error: 'not_found' }, 404);
      const text = `rebox-proof-v1\n${url.searchParams.get('nonce')}\n${url.searchParams.get('origin')}`;
      return json({ key: keys[url.host], signature: b64url(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, h.pair.privateKey, new TextEncoder().encode(text))) });
    }
    if (url.pathname === '/v0/server') {
      const card: ServerCard = { rebox: 'v0', name: h.name ?? 'Reading Room', description: null, access: 'public', kinds: ['book', 'list'], you: { role: 'anonymous', can_read: true } };
      if (h.movedTo) card.moved_to = h.movedTo;
      if (h.id) card.id = h.id;
      return json(auth ? { ...card, you: { role: 'user', can_read: true, id: 'ada', name: 'Ada', layers: ['user/ada/lists'], local_ids: 'uaaa-' } } : card);
    }
    return json({ error: 'not_found' }, 404);
  });
  return { keys, calls, fetch: fetch as unknown as typeof globalThis.fetch, tokensTo: (host: string) => calls.filter((c) => c.host === host && c.auth).map((c) => c.path) };
}

beforeEach(() => {
  clearTrust();
  clearCache();
});
afterEach(() => vi.unstubAllGlobals());

describe('following a server to its new address', () => {
  it('re-points a signed-in entry when the new address proves the pinned key', async () => {
    const pair = await newPair();
    const net = await network({ [OLD]: { pair, movedTo: `https://${NEW}` }, [NEW]: { pair } });
    vi.stubGlobal('fetch', net.fetch);
    saveServer({ key: OLD, url: `https://${OLD}`, name: 'Reading Room', token: 'rbxu_ada_x', pin: net.keys[OLD] });
    const moved = await followMove(entryFor(OLD), `https://${NEW}`, HERE);
    expect(moved).toEqual({ key: NEW, url: `https://${NEW}`, name: 'Reading Room', token: 'rbxu_ada_x', pin: net.keys[OLD], was: [OLD] });
    expect(readServers().map((e) => e.key)).toEqual([HOME, NEW]);
    expect(lastMove()).toEqual({ from: OLD, to: NEW, name: 'Reading Room' });
    expect(net.tokensTo(NEW)).toEqual([]);
  });

  it('stays put when the new address proves another key or nothing', async () => {
    const pair = await newPair();
    const net = await network({ [OLD]: { pair }, [NEW]: { pair: await newPair() }, 'quiet.example.com': {} });
    vi.stubGlobal('fetch', net.fetch);
    saveServer({ key: OLD, url: `https://${OLD}`, token: 'rbxu_ada_x', pin: net.keys[OLD] });
    expect(await followMove(entryFor(OLD), `https://${NEW}`, HERE)).toBeNull();
    expect(await followMove(entryFor(OLD), 'https://quiet.example.com', HERE)).toBeNull();
    expect(await followMove(entryFor(OLD), 'https://gone.example.com', HERE)).toBeNull();
    expect(readServers().map((e) => e.key)).toEqual([HOME, OLD]);
    expect(lastMove()).toBeNull();
  });

  it('follows for a visitor with no token, and pins a sign-in that was never pinned', async () => {
    const net = await network({ [OLD]: {}, [NEW]: { pair: await newPair() } });
    vi.stubGlobal('fetch', net.fetch);
    expect(await followMove(entryFor(OLD), `https://${NEW}`, HERE)).toEqual({ key: NEW, url: `https://${NEW}`, was: [OLD] });
    sessionStorage.clear();
    saveServer({ key: OLD, url: `https://${OLD}`, token: 'rbxu_ada_x' });
    expect(await followMove(entryFor(OLD), `https://${NEW}`, HERE)).toMatchObject({ key: NEW, token: 'rbxu_ada_x', pin: net.keys[NEW] });
  });

  it('keeps the sign-in already saved at the new address', async () => {
    const pair = await newPair();
    const net = await network({ [NEW]: { pair } });
    vi.stubGlobal('fetch', net.fetch);
    saveServer({ key: OLD, url: `https://${OLD}`, name: 'Reading Room', token: 'old-token', pin: net.keys[NEW] });
    saveServer({ key: NEW, url: `https://${NEW}`, token: 'new-token', pin: net.keys[NEW] });
    expect(await followMove(entryFor(OLD), `https://${NEW}`, HERE)).toMatchObject({ key: NEW, name: 'Reading Room', token: 'new-token' });
    expect(readServers()).toHaveLength(2);
  });

  it('ignores a pointer to itself, to this explorer, to nonsense, and straight back where it came from', async () => {
    const pair = await newPair();
    const net = await network({ [OLD]: { pair }, [NEW]: { pair } });
    vi.stubGlobal('fetch', net.fetch);
    const entry = { key: OLD, url: `https://${OLD}` };
    for (const to of [`https://${OLD}`, HERE, 'not an address', undefined]) expect(await followMove(entry, to, HERE)).toBeNull();
    expect(net.calls).toEqual([]);
    expect(await followMove(entry, `https://${NEW}`, HERE)).toMatchObject({ key: NEW });
    expect(await followMove(entryFor(NEW), `https://${OLD}`, HERE)).toBeNull();
  });
});

describe('opening a page on a server that moved', () => {
  it('goes to the same page at the new address and says so once there', async () => {
    const pair = await newPair();
    const net = await network({ [OLD]: { pair, movedTo: `https://${NEW}` }, [NEW]: { pair } });
    vi.stubGlobal('fetch', net.fetch);
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, origin: HERE, host: 'localhost:3000', pathname: `/s/${OLD}/e/rbx:book:dune`, search: '?tab=facts', hash: '', assign, reload: vi.fn() });
    saveServer({ key: OLD, url: `https://${OLD}`, name: 'Reading Room', token: 'rbxu_ada_x', pin: net.keys[OLD] });
    const { unmount } = render(
      <ServerProvider serverKey={OLD}>
        <MovedNotice />
      </ServerProvider>,
    );
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/s/${NEW}/e/rbx:book:dune?tab=facts`));
    expect(screen.queryByRole('status')).toBeNull();
    expect(net.tokensTo(NEW)).toEqual([]);
    unmount();

    render(
      <ServerProvider serverKey={NEW}>
        <MovedNotice />
      </ServerProvider>,
    );
    expect((await screen.findByRole('status')).textContent).toContain(`Reading Room moved from ${OLD} to ${NEW}. Your saved address and sign-in now point here.`);
    await waitFor(() => expect(net.tokensTo(NEW)).toEqual(['/v0/server']));
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('status')).toBeNull();
    expect(lastMove()).toBeNull();
  });

  it('follows a pinned server even when its old address no longer proves the key, without sending the old address a token', async () => {
    const pair = await newPair();
    const net = await network({ [OLD]: { pair: await newPair(), movedTo: `https://${NEW}`, name: 'Parked page' }, [NEW]: { pair } });
    vi.stubGlobal('fetch', net.fetch);
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, origin: HERE, host: 'localhost:3000', pathname: `/s/${OLD}/`, search: '', hash: '', assign, reload: vi.fn() });
    saveServer({ key: OLD, url: `https://${OLD}`, name: 'Reading Room', token: 'rbxu_ada_x', pin: net.keys[NEW] });
    render(
      <ServerProvider serverKey={OLD}>
        <span />
      </ServerProvider>,
    );
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/s/${NEW}/`));
    expect(net.tokensTo(OLD)).toEqual([]);
    expect(entryFor(NEW)).toMatchObject({ name: 'Reading Room', token: 'rbxu_ada_x', pin: net.keys[NEW] });
  });

  it('reads lists from the new address on the Lists page', async () => {
    const pair = await newPair();
    const net = await network({ [OLD]: { pair, movedTo: `https://${NEW}` }, [NEW]: { pair } });
    vi.stubGlobal('fetch', net.fetch);
    vi.stubGlobal('location', { ...window.location, origin: HERE, host: 'localhost:3000' });
    const sf: ServerCard = { rebox: 'v0', name: 'SF Startups', description: null, access: 'public', kinds: [], you: { role: 'anonymous', can_read: true } };
    saveServer({ key: OLD, url: `https://${OLD}`, name: 'Reading Room', token: 'rbxu_ada_x', pin: net.keys[OLD] });
    const shelves = await openShelves(readServers(), { key: HOME, client: createClient({ fetch: net.fetch }), card: sf });
    expect(shelves.map((s) => [s.server.key, s.layer])).toEqual([[NEW, 'user/ada/lists']]);
    expect(readServers().map((e) => e.key)).toEqual([HOME, NEW]);
  });
});

describe('after the browser has followed a move', () => {
  const at = (pathname: string, assign = vi.fn()) => {
    vi.stubGlobal('location', { ...window.location, origin: HERE, host: 'localhost:3000', pathname, search: '', hash: '', assign, reload: vi.fn() });
    return assign;
  };

  it('sends an old link straight to the new address without asking the old one', async () => {
    const net = await network({});
    vi.stubGlobal('fetch', net.fetch);
    const assign = at(`/s/${OLD}/e/rbx:book:dune`);
    saveServer({ key: NEW, url: `https://${NEW}`, name: 'Reading Room', was: [OLD] });
    render(
      <ServerProvider serverKey={OLD}>
        <span>page</span>
      </ServerProvider>,
    );
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/s/${NEW}/e/rbx:book:dune`));
    expect(net.calls).toEqual([]);
    expect(screen.queryByText('page')).toBeNull();
  });

  it('lets a different server be saved at the old address again', () => {
    saveServer({ key: NEW, url: `https://${NEW}`, was: [OLD] });
    expect(successorOf(OLD)?.key).toBe(NEW);
    saveServer({ key: OLD, url: `https://${OLD}`, name: 'Someone new' });
    expect(successorOf(OLD)).toBeUndefined();
    expect(entryFor(NEW).was).toEqual([]);
  });

  it('remembers the permanent id from the card', async () => {
    const pair = await newPair();
    const net = await network({ [NEW]: { pair, id: 'rbxs_reading' } });
    vi.stubGlobal('fetch', net.fetch);
    at(`/s/${NEW}/`);
    render(
      <ServerProvider serverKey={NEW}>
        <span />
      </ServerProvider>,
    );
    await waitFor(() => expect(entryFor(NEW)).toMatchObject({ name: 'Reading Room', id: 'rbxs_reading' }));
  });
});

describe('adding by hand a server that is already saved under another address', () => {
  const Opener = ({ entry }: { entry: ServerEntry }) => {
    const { open } = useSession();
    return (
      <button type="button" onClick={() => open(entry)}>
        open
      </button>
    );
  };
  const openFrom = async (entry: ServerEntry) => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, origin: HERE, host: 'localhost:3000', pathname: '/', search: '', hash: '', assign, reload: vi.fn() });
    render(
      <ServerProvider serverKey={HOME} client={createClient({ fetch: (async () => new Response('{}', { status: 404 })) as typeof fetch })}>
        <Opener entry={entry} />
      </ServerProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'open' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/s/${NEW}/`));
  };

  it('carries the sign-in over when the new address proves the pinned key', async () => {
    const pair = await newPair();
    const net = await network({ [NEW]: { pair } });
    vi.stubGlobal('fetch', net.fetch);
    saveServer({ key: OLD, url: `https://${OLD}`, id: 'rbxs_reading', name: 'Reading Room', token: 'rbxu_ada_x', pin: net.keys[NEW] });
    await openFrom({ key: NEW, url: `https://${NEW}`, id: 'rbxs_reading', name: 'Reading Room' });
    expect(readServers().slice(1)).toEqual([{ key: NEW, url: `https://${NEW}`, id: 'rbxs_reading', was: [OLD], name: 'Reading Room', token: 'rbxu_ada_x', pin: net.keys[NEW] }]);
    expect(lastMove()).toEqual({ from: OLD, to: NEW, name: 'Reading Room' });
    expect(net.tokensTo(NEW)).toEqual([]);
  });

  it('keeps the old sign-in where it is when the new address claims the id but proves another key', async () => {
    const net = await network({ [NEW]: { pair: await newPair() } });
    vi.stubGlobal('fetch', net.fetch);
    saveServer({ key: OLD, url: `https://${OLD}`, id: 'rbxs_reading', name: 'Reading Room', token: 'rbxu_ada_x', pin: 'the-real-key' });
    await openFrom({ key: NEW, url: `https://${NEW}`, id: 'rbxs_reading', name: 'Reading Room' });
    expect(readServers().slice(1).map((e) => [e.key, e.token])).toEqual([[OLD, 'rbxu_ada_x'], [NEW, undefined]]);
    expect(lastMove()).toBeNull();
  });

  it('replaces a bookmark that had no sign-in', async () => {
    vi.stubGlobal('fetch', (await network({})).fetch);
    saveServer({ key: OLD, url: `https://${OLD}`, id: 'rbxs_reading', name: 'Reading Room' });
    await openFrom({ key: NEW, url: `https://${NEW}`, id: 'rbxs_reading', name: 'Reading Room', token: 'rbxu_ada_new' });
    expect(readServers().slice(1)).toEqual([{ key: NEW, url: `https://${NEW}`, id: 'rbxs_reading', was: [OLD], name: 'Reading Room', token: 'rbxu_ada_new' }]);
  });
});
