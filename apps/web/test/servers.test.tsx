import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createClient, type ServerCard } from '../src/api';
import { ServerGate, ServerSwitcher } from '../src/components/Servers';
import { kindPhrase } from '../src/lib/format';
import { clearCache } from '../src/lib/hooks';
import { kindLooks, kindStyles, lookOf } from '../src/lib/kinds';
import { HOME, entryFor, locate, parseServerUrl, readServers, removeServer, saveServer, serverHref, urlOfKey } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { HomePage } from '../src/pages/Home';
import { AccountMenu } from '../src/components/AccountMenu';
import { Layout } from '../src/frame/Frame';
import { PALETTE, graphColors } from '../src/lib/graphColor';
import { mockFetch } from './fixtures';

const SF: ServerCard = { rebox: 'v0', name: 'SF Startups', description: null, access: 'public', kinds: ['company', 'event', 'launch', 'list', 'person', 'place'], you: { role: 'anonymous', can_read: true } };
const BOOKS: ServerCard = {
  rebox: 'v0',
  name: 'Reading Room',
  description: 'Authors and the books they wrote.',
  access: 'public',
  kinds: ['author', 'book', 'list', 'publisher'],
  you: { role: 'anonymous', can_read: true },
};
afterEach(() => vi.unstubAllGlobals());

describe('server addresses', () => {
  it('locates the server a page belongs to', () => {
    expect(locate('/')).toEqual({ key: HOME, basename: '' });
    expect(locate('/e/rbx:person:a')).toEqual({ key: HOME, basename: '' });
    expect(locate('/s/books.example.com/e/rbx:book:a')).toEqual({ key: 'books.example.com', basename: '/s/books.example.com' });
    expect(locate('/s/localhost:3001')).toEqual({ key: 'localhost:3001', basename: '/s/localhost:3001' });
    expect(locate('/s/not a host/x')).toEqual({ key: HOME, basename: '' });
    expect(serverHref('books.example.com', '/query')).toBe('/s/books.example.com/query');
    expect(serverHref(HOME)).toBe('/');
  });

  it('uses https except for a server on this machine', () => {
    expect(urlOfKey('books.example.com')).toBe('https://books.example.com');
    expect(urlOfKey('localhost:3001')).toBe('http://localhost:3001');
    expect(urlOfKey('127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
  });

  it('reads what a person types', () => {
    const home = 'https://rebox.example';
    expect(parseServerUrl(' Books.Example.com ', home)).toEqual({ key: 'books.example.com', url: 'https://books.example.com' });
    expect(parseServerUrl('https://books.example.com/e/rbx:book:a', home)).toEqual({ key: 'books.example.com', url: 'https://books.example.com' });
    expect(parseServerUrl('localhost:3001', home)).toEqual({ key: 'localhost:3001', url: 'http://localhost:3001' });
    expect(parseServerUrl('http://10.0.0.5:3000', home)).toEqual({ key: '10.0.0.5:3000', url: 'http://10.0.0.5:3000' });
    expect(parseServerUrl('https://rebox.example/query', home)).toEqual({ key: HOME, url: '' });
    expect(parseServerUrl('', home)).toBeNull();
    expect(parseServerUrl('ftp://books.example.com', home)).toBeNull();
    expect(parseServerUrl('javascript:alert(1)', home)).toBeNull();
  });

  it('keeps the list in this browser, home first, one entry per server', () => {
    expect(readServers()).toEqual([{ key: HOME, url: '' }]);
    saveServer({ key: 'books.example.com', url: 'https://books.example.com', name: 'Books' });
    saveServer({ key: 'books.example.com', url: 'https://books.example.com', name: 'Reading Room', token: 'rbxu_ada_x' });
    saveServer({ key: HOME, url: 'ignored', token: 'rbxu_home_x' });
    expect(readServers()).toEqual([
      { key: HOME, url: '', token: 'rbxu_home_x' },
      { key: 'books.example.com', url: 'https://books.example.com', name: 'Reading Room', token: 'rbxu_ada_x' },
    ]);
    expect(entryFor('fans.example.org')).toEqual({ key: 'fans.example.org', url: 'https://fans.example.org' });
    saveServer({ ...entryFor('books.example.com'), token: undefined });
    expect(entryFor('books.example.com').token).toBeUndefined();
    expect(removeServer(HOME).map((e) => e.key)).toEqual([HOME, 'books.example.com']);
    expect(removeServer('books.example.com').map((e) => e.key)).toEqual([HOME]);
    localStorage.setItem('rebox.servers', '{not json');
    expect(readServers()).toEqual([{ key: HOME, url: '' }]);
  });
});

describe('the client', () => {
  it('sends the sign-in with every call', async () => {
    const m = mockFetch({ 'GET /v0/server': () => BOOKS, 'GET /v0/review?status=open': () => [] });
    const client = createClient({ base: 'https://books.example.com/', token: 'rbxu_ada_x', fetch: m.fetch });
    await client.server();
    await client.review();
    expect(m.calls.map((c) => [c.url, c.headers.authorization])).toEqual([
      ['https://books.example.com/v0/server', 'Bearer rbxu_ada_x'],
      ['https://books.example.com/v0/review?status=open', 'Bearer rbxu_ada_x'],
    ]);
    expect(client.base).toBe('https://books.example.com');
  });
});

describe('kinds a server defines', () => {
  it('borrow the look of built-in kinds the server does not use', () => {
    const looks = kindLooks(BOOKS.kinds);
    expect([...looks]).toEqual([['author', 'person'], ['book', 'company'], ['publisher', 'launch']]);
    expect(lookOf('book', looks)).toBe('company');
    expect(lookOf('list', looks)).toBe('other');
    const css = kindStyles(looks);
    expect(css).toContain("[data-kind='author']{--k:var(--k-person)}");
    expect(css).toContain(".kind-glyph[data-kind='book']{border-radius:1px}");
    expect(kindStyles(kindLooks(SF.kinds))).toBe('');
    expect([...kindLooks(['person', 'company', 'product'])]).toEqual([['person', 'person'], ['company', 'company'], ['product', 'place']]);
    expect(kindStyles(kindLooks(["x']{}body{display:none}"]))).toBe('');
  });

  it('keep their look when another kind is added', () => {
    const was = kindLooks(['topic', 'game']);
    const own = (kinds: string[]) => ['topic', 'game'].map((k) => kindLooks(kinds).get(k));
    expect(own(['topic', 'game', 'award'])).toEqual([was.get('topic'), was.get('game')]);
    expect(own(['topic', 'game', 'person'])).toEqual(['place', was.get('game')]);
  });

  it('are named in plain phrases', () => {
    expect(kindPhrase(['author', 'book', 'publisher', 'series'], 'or')).toBe('an author, book or publisher');
    expect(kindPhrase(['person', 'company'], 'and')).toBe('people and companies');
    expect(kindPhrase(['company'], 'or')).toBe('a company');
    expect(kindPhrase([], 'and')).toBe('entities');
  });
});

function renderWith(card: ServerCard | Response, ui: React.ReactNode, serverKey = HOME, routes: Parameters<typeof mockFetch>[0] = {}) {
  clearCache();
  const m = mockFetch({ 'GET /v0/server': () => card, ...routes });
  const client = createClient({ fetch: m.fetch });
  render(
    <ServerProvider serverKey={serverKey} client={client}>
      <MemoryRouter>{ui}</MemoryRouter>
    </ServerProvider>,
  );
  return m;
}

describe('ServerSwitcher', () => {
  it('names the current server and lists the others, each a link to its own address', async () => {
    saveServer({ key: 'books.example.com', url: 'https://books.example.com', name: 'Reading Room', access: 'private', token: 'rbxu_ada_x' });
    renderWith(SF, <ServerSwitcher />);
    const button = await screen.findByRole('button', { name: 'SF Startups, Public' });
    await userEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Graphs' });
    const rows = within(dialog).getAllByRole('listitem');
    expect(rows.map((r) => within(r).getByRole('link').getAttribute('href'))).toEqual(['/', '/s/books.example.com/']);
    expect(rows[0]!.getAttribute('aria-current')).toBe('true');
    // Signed out is what is worth saying; who can read each graph is always said.
    expect(rows.map((r) => within(r).queryByText(/not signed in/) !== null)).toEqual([true, false]);
    expect(rows.map((r) => r.querySelector('.server-tag')?.textContent)).toEqual(['Public', 'Members only']);
    await userEvent.click(within(rows[1]!).getByRole('button', { name: 'Remove Reading Room' }));
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(1);
    expect(readServers().map((e) => e.key)).toEqual([HOME]);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('connects to a new server, shows what it is, and saves it with the token', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, origin: 'http://localhost:3000', host: 'localhost:3000', assign, reload: vi.fn() });
    const remote = mockFetch({ 'GET /v0/server': (_b, init) => ((init.headers as Record<string, string>).authorization === 'Bearer wrong' ? new Response('{"error":"unauthorized"}', { status: 401 }) : BOOKS) });
    vi.stubGlobal('fetch', remote.fetch);
    renderWith(SF, <ServerSwitcher />);
    await userEvent.click(await screen.findByRole('button', { name: 'SF Startups, Public' }));
    await userEvent.type(screen.getByLabelText('Graph address'), 'books.example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByText('Reading Room')).toBeTruthy();
    expect(screen.getByText('Authors and the books they wrote.')).toBeTruthy();
    expect(remote.calls[0]!.url).toBe('https://books.example.com/v0/server');

    await userEvent.type(screen.getByLabelText('Token for this graph'), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect((await screen.findByRole('alert')).textContent).toContain('That token was not accepted.');
    expect(assign).not.toHaveBeenCalled();

    await userEvent.clear(screen.getByLabelText('Token for this graph'));
    await userEvent.type(screen.getByLabelText('Token for this graph'), 'rbxu_ada_x');
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/s/books.example.com/'));
    expect(entryFor('books.example.com')).toEqual({ key: 'books.example.com', url: 'https://books.example.com', name: 'Reading Room', token: 'rbxu_ada_x' });
  });

  it('refuses an address that is not a Rebox server, or is this one', async () => {
    vi.stubGlobal('location', { ...window.location, origin: 'http://localhost:3000', host: 'localhost:3000' });
    vi.stubGlobal('fetch', mockFetch({}).fetch);
    renderWith(SF, <ServerSwitcher />);
    await userEvent.click(await screen.findByRole('button', { name: 'SF Startups, Public' }));
    await userEvent.type(screen.getByLabelText('Graph address'), 'nothing.example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect((await screen.findByRole('alert')).textContent).toContain('No graph answered at that address.');
    await userEvent.clear(screen.getByLabelText('Graph address'));
    await userEvent.type(screen.getByLabelText('Graph address'), 'localhost:3000');
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect((await screen.findByRole('alert')).textContent).toContain('That is the graph you opened this page from.');
  });

  it('shows who is signed in and signs out', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    saveServer({ key: HOME, url: '', token: 'rbxu_ada_x' });
    renderWith({ ...SF, you: { role: 'user', can_read: true, id: 'ada', name: 'Ada', layers: [], local_ids: 'u1-' } }, <AccountMenu />);
    await userEvent.click(await screen.findByRole('button', { name: /Ada/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(entryFor(HOME).token).toBeUndefined();
  });

  it('offers Settings only to someone who may change them, and sign-in to a visitor', async () => {
    renderWith({ ...SF, you: { role: 'user', can_read: true, id: 'ada', name: 'Ada', can: { manage: true } } }, <AccountMenu />);
    await userEvent.click(await screen.findByRole('button', { name: /Ada/ }));
    expect(await screen.findByRole('menuitem', { name: 'Settings' })).toBeTruthy();
    cleanup();
    renderWith(SF, <AccountMenu />);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('dialog', { name: 'Sign in to SF Startups' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Settings' })).toBeNull();
  });
});

describe('graph colours', () => {
  it('stay the same wherever a graph is opened, and differ within one list', () => {
    const remote = graphColors([{ key: 'books.example.com' }], 'rebox.example').get('books.example.com');
    expect(graphColors([{ key: HOME }], 'books.example.com').get(HOME)).toBe(remote);
    const many = graphColors(PALETTE.map((_, i) => ({ key: `g${i}.example.com` })), 'x');
    expect(new Set(many.values()).size).toBe(PALETTE.length);
  });
});

describe('a server that will not let us read', () => {
  it('a private server asks for a token instead of showing the page', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    const card: ServerCard = { ...BOOKS, access: 'private', you: { role: 'anonymous', can_read: false } };
    const m = renderWith(card, <Layout />, 'books.example.com');
    expect(await screen.findByRole('heading', { name: 'Reading Room is private' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
    vi.stubGlobal('fetch', m.fetch);
    expect(screen.getByText('Ask an owner for a sign-in link.')).toBeTruthy();
    expect(screen.queryByLabelText('Token for Reading Room')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Use an access token' }));
    await userEvent.type(screen.getByLabelText('Token for Reading Room'), 'rbxu_ada_x');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(entryFor('books.example.com').token).toBe('rbxu_ada_x');
  });

  it('says so when the saved token is refused, or the server does not answer', async () => {
    renderWith(new Response('{"error":"unauthorized"}', { status: 401 }), <ServerGate />, 'books.example.com');
    expect(await screen.findByRole('heading', { name: 'Your sign-in to books.example.com has ended' })).toBeTruthy();
  });

  it('an unreachable server gets a plain message', async () => {
    renderWith(new Response('nope', { status: 502 }), <Layout />, 'down.example.com');
    expect(await screen.findByRole('heading', { name: 'No answer from down.example.com' })).toBeTruthy();
  });

  it('a home server from before the server card still browses', async () => {
    renderWith(new Response('{"error":"not_found"}', { status: 404 }), <Layout />);
    expect(await screen.findByRole('button', { name: 'localhost:3000' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /No answer/ })).toBeNull();
  });
});

const EMPTY = { 'GET /v0/changes*': () => ({ changes: [], next: 0 }), 'POST /v0/query': () => ({ results: [], next: null }) };

describe('home', () => {
  it('takes its title and kinds from the graph, the biggest first, each a link to its table', async () => {
    renderWith(BOOKS, <HomePage />, 'books.example.com', {
      ...EMPTY,
      'GET /v0/stats': () => ({ entities: { author: 6, book: 1600, publisher: 0 }, claims: 148, layers: [], last_seq: 0 }),
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Reading Room' })).toBeTruthy();
    expect(screen.getByText('Authors and the books they wrote.')).toBeTruthy();
    const browse = screen.getByRole('navigation', { name: 'Browse' });
    await waitFor(() => expect(within(browse).getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')])).toEqual([['1,600books', '/t/book'], ['6authors', '/t/author']]));
  });

  it('says so when the graph is empty', async () => {
    renderWith(SF, <HomePage />, HOME, { ...EMPTY, 'GET /v0/stats': () => ({ entities: {}, claims: 0, layers: [], last_seq: 0 }) });
    expect(await screen.findByRole('heading', { name: 'Nothing here yet' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Search/ })).toBeNull();
  });
});

describe('search', () => {
  it('opens with a key, looks in the other graphs only when asked, and opens a result with Enter', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, origin: 'http://localhost:3000', host: 'localhost:3000', assign });
    saveServer({ key: 'books.example.com', url: 'https://books.example.com', name: 'Reading Room' });
    const books = mockFetch({ 'GET /v0/search*': () => [{ id: 'rbx:author:ada', kind: 'author', name: 'Ada Leverson', score: 1 }] });
    vi.stubGlobal('fetch', books.fetch);
    renderWith(SF, <Layout />, HOME, {
      'GET /v0/stats': () => ({ entities: { company: 2 }, claims: 1, layers: [], last_seq: 0 }),
      'GET /v0/search*': () => [
        { id: 'rbx:person:nada', kind: 'person', name: 'Nada', score: 1 },
        { id: 'rbx:person:ada', kind: 'person', name: 'Ada', score: 0.9 },
      ],
    });
    await screen.findByRole('button', { name: 'SF Startups, Public' });
    await userEvent.keyboard('/');
    await userEvent.type(await screen.findByRole('combobox', { name: 'Search' }), 'ada');
    const here = within(await screen.findByRole('group', { name: 'SF Startups' })).getAllByRole('option');
    expect(books.calls.filter((c) => c.url.includes('/v0/search'))).toEqual([]);
    await userEvent.click(screen.getByRole('option', { name: 'Search 1 other graph' }));
    const there = within(await screen.findByRole('group', { name: 'Reading Room' })).getByRole('option');
    screen.getByRole('combobox', { name: 'Search' }).focus();
    expect(here.map((o) => o.querySelector('.menu-label')!.textContent)).toEqual(['Ada', 'Nada']);
    expect(there.textContent).toContain('Ada Leverson');
    await userEvent.keyboard('{Enter}');
    expect(assign).toHaveBeenCalledWith('/s/books.example.com/e/rbx%3Aauthor%3Aada');
  });
});
