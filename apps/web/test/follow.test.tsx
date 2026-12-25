import { render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient, type ServerCard } from '../src/api';
import { syncGraphs, unfollow } from '../src/lib/follow';
import { clearCache } from '../src/lib/hooks';
import { HOME, readServers, saveServer } from '../src/lib/servers';
import { ServerProvider, useSession } from '../src/lib/session';
import { mockFetch } from './fixtures';

const HERE = 'http://localhost:3000';
const ME: ServerCard = { rebox: 'v0', name: 'SF Startups', description: null, access: 'public', kinds: ['company', 'graph', 'list'], you: { role: 'user', can_read: true, id: 'ada', name: 'Ada', layers: [], local_ids: 'uaaa-' } };
const row = (suffix: string, url: string, id?: string, name?: string) => ({
  id: `local:graph:uaaa-${suffix}`, kind: 'graph', name: null, reasons: [],
  cells: { graph_address: { items: [{ value: url }] }, ...(id ? { graph_id: { items: [{ value: id }] } } : {}), ...(name ? { graph_name: { items: [{ value: name }] } } : {}) },
});

/** The home server as the signed-in person sees it: `kept` is what their account already holds. */
function home(kept: ReturnType<typeof row>[] = [], card: ServerCard = ME) {
  const m = mockFetch({
    'GET /v0/server': () => card,
    'POST /v0/query': () => ({ results: [...kept, { id: 'local:graph:uzzz-other', kind: 'graph', name: null, reasons: [], cells: { graph_address: { items: [{ value: 'https://not-mine.example.com' }] } } }], next: null }),
    'POST /v0/me/claims': () => ({ written: 1, minted: 1 }),
    'POST /v0/me/forget': () => ({ deleted: 1, entities: 1 }),
  });
  const writes = () => m.calls.filter((c) => c.url.includes('/v0/me/')).map((c) => [c.url.replace(/^.*\/v0\/me\//, ''), c.body as { layer: string; claims: { subject: unknown; predicate?: string; value?: unknown }[] }] as const);
  return { ...m, client: createClient({ fetch: m.fetch }), writes };
}
const others = () => readServers().slice(1);

afterEach(() => vi.unstubAllGlobals());

describe('the graphs a person follows are kept in their account', () => {
  it('brings the list back in a browser that has none', async () => {
    const h = home([row('111111111111', 'https://books.example.com', 'rbxs_books', 'Reading Room'), row('222222222222', 'http://localhost:3002')]);
    expect(await syncGraphs(h.client, ME, HERE)).toBe(true);
    expect(others()).toEqual([
      { key: 'books.example.com', url: 'https://books.example.com', id: 'rbxs_books', name: 'Reading Room', synced: true },
      { key: 'localhost:3002', url: 'http://localhost:3002', synced: true },
    ]);
    expect(h.writes()).toEqual([]);
    expect(await syncGraphs(h.client, ME, HERE)).toBe(false);
  });

  it('saves a public graph to the account, without its token, and leaves private ones out', async () => {
    saveServer({ key: 'books.example.com', url: 'https://books.example.com', id: 'rbxs_books', name: 'Reading Room', access: 'public', token: 'rbxu_ada_secret', pin: 'k' });
    saveServer({ key: 'firm.example.com', url: 'https://firm.example.com', id: 'rbxs_firm', name: 'Firm Graph', access: 'private', token: 'rbxu_ada_f' });
    saveServer({ key: 'unseen.example.com', url: 'https://unseen.example.com' });
    const h = home();
    expect(await syncGraphs(h.client, ME, HERE)).toBe(false);
    const all = h.writes();
    const [kind, body] = all[0]!;
    expect([kind, body.layer, all.length]).toEqual(['claims', 'user/ada/graphs', 1]);
    expect(body.claims.map((c) => [c.predicate, c.value])).toEqual([['graph_address', 'https://books.example.com'], ['graph_id', 'rbxs_books'], ['graph_name', 'Reading Room']]);
    expect(body.claims[0]!.subject).toEqual({ mint: { id: expect.stringMatching(/^local:graph:uaaa-[0-9a-f]{12}$/), kind: 'graph' } });
    expect(JSON.stringify(h.calls)).not.toMatch(/secret|rbxu_ada_f|firm|unseen/);
    expect(others().map((e) => [e.key, e.synced])).toEqual([['books.example.com', true], ['firm.example.com', undefined], ['unseen.example.com', undefined]]);
  });

  it('updates the address in the account after a move, matching by permanent id', async () => {
    saveServer({ key: 'new.example.com', url: 'https://new.example.com', id: 'rbxs_books', name: 'Reading Room', access: 'public', was: ['books.example.com'], synced: true });
    const h = home([row('111111111111', 'https://books.example.com', 'rbxs_books', 'Reading Room')]);
    expect(await syncGraphs(h.client, ME, HERE)).toBe(false);
    expect(h.writes()[0]![1].claims[0]).toMatchObject({ predicate: 'graph_address', value: 'https://new.example.com' });
    expect(others().map((e) => e.key)).toEqual(['new.example.com']);
  });

  it('drops a graph that was removed in another browser, unless this browser is signed in to it', async () => {
    saveServer({ key: 'gone.example.com', url: 'https://gone.example.com', access: 'public', synced: true });
    saveServer({ key: 'books.example.com', url: 'https://books.example.com', access: 'public', synced: true, token: 'rbxu_ada_x' });
    const h = home();
    expect(await syncGraphs(h.client, ME, HERE)).toBe(true);
    expect(others().map((e) => e.key)).toEqual(['books.example.com']);
    expect(h.writes().map(([kind, body]) => [kind, body.claims[0]!.value])).toEqual([['claims', 'https://books.example.com']]);
  });

  it('does nothing for a visitor, or on a server from before followed graphs', async () => {
    saveServer({ key: 'books.example.com', url: 'https://books.example.com', access: 'public' });
    const visitor = home([], { ...ME, you: { role: 'anonymous', can_read: true } });
    expect(await syncGraphs(visitor.client, { ...ME, you: { role: 'anonymous', can_read: true } }, HERE)).toBe(false);
    const older = home([], { ...ME, kinds: ['company', 'list'] });
    expect(await syncGraphs(older.client, { ...ME, kinds: ['company', 'list'] }, HERE)).toBe(false);
    expect([visitor.calls, older.calls]).toEqual([[], []]);
  });

  it('takes a removed graph out of the account too', async () => {
    const h = home();
    vi.stubGlobal('fetch', h.fetch);
    saveServer({ key: HOME, url: '', token: 'rbxu_ada_home' });
    await unfollow({ key: 'books.example.com', url: 'https://books.example.com', id: 'rbxs_books', synced: true });
    expect(h.writes()).toEqual([['forget', { layer: 'user/ada/graphs', claims: [{ subject: expect.stringMatching(/^local:graph:uaaa-[0-9a-f]{12}$/) }] }]]);
    h.calls.length = 0;
    await unfollow({ key: 'local-only.example.com', url: 'https://local-only.example.com' });
    expect(h.calls).toEqual([]);
  });

  it('runs when the home server is opened, and the menu gets the graphs', async () => {
    clearCache();
    const h = home([row('111111111111', 'https://books.example.com', 'rbxs_books', 'Reading Room')]);
    vi.stubGlobal('fetch', h.fetch);
    vi.stubGlobal('location', { ...window.location, origin: HERE, host: 'localhost:3000', pathname: '/', search: '', hash: '' });
    saveServer({ key: HOME, url: '', token: 'rbxu_ada_home' });
    const Names = () => <ul>{useSession().servers.map((s) => <li key={s.key}>{s.name ?? s.key}</li>)}</ul>;
    const { container } = render(
      <ServerProvider serverKey={HOME}>
        <Names />
      </ServerProvider>,
    );
    await waitFor(() => expect(Array.from(container.querySelectorAll('li'), (li) => li.textContent)).toEqual(['SF Startups', 'Reading Room']));
  });
});
