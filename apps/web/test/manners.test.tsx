import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient, type ServerCard } from '../src/api';
import { MissedShelves, StaleNotice } from '../src/components/Notices';
import { ServerGate } from '../src/components/Servers';
import { clearCache, useApi } from '../src/lib/hooks';
import { openAll } from '../src/lib/lists';
import { HOME, entryFor, saveServer } from '../src/lib/servers';
import { ServerProvider, useSession } from '../src/lib/session';
import { clearTrust } from '../src/lib/trust';

const HERE = 'http://localhost:3000';
const CARD: ServerCard = { rebox: 'v0', name: 'SF Startups', description: null, access: 'public', kinds: ['company', 'list'], you: { role: 'anonymous', can_read: true } };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const authOf = (init: RequestInit = {}) => (init.headers as Record<string, string> | undefined)?.authorization;

/** Like a real page: it asks for its data once, with whatever client it is given when it mounts. */
function Body() {
  const client = useApi();
  const [text, setText] = useState('loading');
  useEffect(() => {
    client.stats().then(() => setText('the page'), (err: Error) => setText(`Could not load: ${err.message}`));
  }, []);
  return <p>{text}</p>;
}
function Page() {
  const { problem } = useSession();
  return problem ? <ServerGate /> : <Body />;
}
const open = (key = HOME) =>
  render(
    <ServerProvider serverKey={key}>
      <StaleNotice />
      <Page />
    </ServerProvider>,
  );

beforeEach(() => {
  clearCache();
  clearTrust();
  vi.stubGlobal('location', { ...window.location, origin: HERE, host: 'localhost:3000', pathname: '/', search: '', hash: '', assign: vi.fn(), reload: vi.fn() });
});
afterEach(() => vi.unstubAllGlobals());

describe('a server that refuses a saved token', () => {
  it('still shows a public graph, as a visitor, and says so', async () => {
    const seen: (string | undefined)[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(authOf(init));
      return authOf(init) ? json({ error: 'unauthorized' }, 401) : json(CARD);
    }));
    saveServer({ key: HOME, url: '', token: 'rbxu_ada_old' });
    open();
    expect(await screen.findByText('the page')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('SF Startups no longer accepts your sign-in, so you are reading it as a visitor.');
    expect(seen.filter(Boolean)).toEqual(['Bearer rbxu_ada_old', 'Bearer rbxu_ada_old']);
    expect(seen.slice(2)).toEqual([undefined, undefined]);
    expect(entryFor(HOME).token).toBe('rbxu_ada_old');
    await userEvent.click(screen.getByRole('button', { name: 'Forget the sign-in' }));
    expect(entryFor(HOME).token).toBeUndefined();
    expect(window.location.reload).toHaveBeenCalled();
  });

  it('asks for a new token on a private graph', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      authOf(init) ? json({ error: 'unauthorized' }, 401) : json({ ...CARD, name: 'Firm Graph', access: 'private', kinds: [], you: { role: 'anonymous', can_read: false } }),
    ));
    saveServer({ key: HOME, url: '', token: 'rbxu_ada_old' });
    open();
    expect(await screen.findByRole('heading', { name: 'Firm Graph did not accept your token' })).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says nothing when the token is fine', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ ...CARD, you: { role: 'user', can_read: true, id: 'ada', layers: [], local_ids: 'uaaa-' } })));
    saveServer({ key: HOME, url: '', token: 'rbxu_ada_x' });
    open();
    expect(await screen.findByText('the page')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('an address that does not answer like a Rebox server', () => {
  it.each([
    ['an empty object', () => json({})],
    ['a card with no kinds', () => json({ rebox: 'v0', name: 'Half a card', you: { role: 'anonymous' } })],
    ['a list', () => json([1, 2, 3])],
    ['a web page', () => new Response('<!doctype html><title>Parked</title>', { status: 200, headers: { 'content-type': 'text/html' } })],
  ])('shows the no-answer page for %s instead of a blank one', async (_what, answer) => {
    vi.stubGlobal('fetch', vi.fn(async () => answer()));
    saveServer({ key: 'books.example.com', url: 'https://books.example.com', name: 'Reading Room' });
    open('books.example.com');
    expect(await screen.findByRole('heading', { name: 'No answer from Reading Room' })).toBeTruthy();
    expect(screen.getByText(/may be down, or it may have moved to a new address/)).toBeTruthy();
    expect(entryFor('books.example.com').name).toBe('Reading Room');
    await expect(createClient({ base: 'https://books.example.com' }).server()).rejects.toThrow();
  });
});

describe('lists kept on a server that cannot be read right now', () => {
  it('names each server and the reason', async () => {
    const me = { ...CARD, you: { role: 'user' as const, can_read: true, id: 'ada', layers: [], local_ids: 'uaaa-' } };
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.host === 'down.example.com') throw new TypeError('Failed to fetch');
      if (url.pathname === '/v0/server/proof') return json({ error: 'not_found' }, 404);
      if (url.host === 'expired.example.com') return json({ error: 'unauthorized' }, 401);
      return json({ ...me, name: 'Reading Room' });
    }));
    const servers = [
      { key: HOME, url: '', token: 'a' },
      { key: 'down.example.com', url: 'https://down.example.com', name: 'Sleepy Graph', token: 'b' },
      { key: 'expired.example.com', url: 'https://expired.example.com', name: 'Old Club', token: 'c' },
      { key: 'taken.example.com', url: 'https://taken.example.com', name: 'Reading Room', token: 'd', pin: 'the-key-it-had' },
      { key: 'fine.example.com', url: 'https://fine.example.com', token: 'e' },
      { key: 'visitor.example.com', url: 'https://visitor.example.com' },
    ];
    const { shelves, missed } = await openAll(servers, { key: HOME, client: createClient({ fetch: vi.fn() as unknown as typeof fetch }), card: me });
    expect(shelves.map((s) => s.server.key)).toEqual([HOME, 'fine.example.com']);
    expect(missed.map((m) => [m.server.key, m.why]).sort()).toEqual([['down.example.com', 'unreachable'], ['expired.example.com', 'denied'], ['taken.example.com', 'changed']]);

    render(<MissedShelves missed={missed} />);
    const lines = Array.from(screen.getByRole('status').querySelectorAll('li'), (li) => li.textContent).sort();
    expect(lines).toEqual([
      'Old Club no longer accepts your sign-in, so the lists kept there are not shown. They are still there.',
      'Reading Room no longer proves it is the graph you signed in to, so the lists kept there are not shown. They are still there.',
      'Sleepy Graph did not answer, so the lists kept there are not shown. They are still there.',
    ]);
  });

  it('shows nothing when every server answered', () => {
    const { container } = render(<MissedShelves missed={[]} />);
    expect(container.innerHTML).toBe('');
  });
});
