import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Layout } from '../src/App';
import { createClient, type ServerCard } from '../src/api';
import { ServerGate, ServerSwitcher } from '../src/components/Servers';
import { kindPhrase } from '../src/lib/format';
import { clearCache } from '../src/lib/hooks';
import { kindLooks, kindStyles, lookOf } from '../src/lib/kinds';
import { HOME, adminTokenKey, entryFor, locate, parseServerUrl, readServers, removeServer, saveServer, serverHref, urlOfKey } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { HomePage, examplesFor, EXAMPLES } from '../src/pages/Home';
import { PREDICATES, mockFetch } from './fixtures';

const SF: ServerCard = { rebox: 'v0', name: 'SF Startups', description: null, access: 'public', kinds: ['company', 'event', 'launch', 'list', 'person', 'place'], you: { role: 'anonymous', can_read: true } };
const BOOKS: ServerCard = {
  rebox: 'v0',
  name: 'Reading Room',
  description: 'Authors and the books they wrote.',
  access: 'public',
  kinds: ['author', 'book', 'list', 'publisher'],
  you: { role: 'anonymous', can_read: true },
};
const BOOK_PREDICATES = [
  { id: 'name', subject_kinds: ['author', 'book'], object_kind: null, cardinality: 'one' as const, meta: { label: 'Name' } },
  { id: 'wrote', subject_kinds: ['author'], object_kind: 'book', cardinality: 'many' as const, meta: { label: 'Wrote' } },
  { id: 'includes', subject_kinds: ['list'], object_kind: '*', cardinality: 'many' as const, meta: { label: 'Includes', private: true } },
];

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

  it('keeps one admin token per server', () => {
    expect(adminTokenKey(HOME)).toBe('rebox.adminToken');
    expect(adminTokenKey('books.example.com')).toBe('rebox.adminToken:books.example.com');
  });
});

describe('the client', () => {
  it('sends the server token unless a call brings its own', async () => {
    const m = mockFetch({ 'GET /v0/server': () => BOOKS, 'GET /v0/review?status=open': () => [] });
    const client = createClient({ base: 'https://books.example.com/', token: 'rbxu_ada_x', fetch: m.fetch });
    await client.server();
    await client.review('admin-token');
    expect(m.calls.map((c) => [c.url, c.headers.authorization])).toEqual([
      ['https://books.example.com/v0/server', 'Bearer rbxu_ada_x'],
      ['https://books.example.com/v0/review?status=open', 'Bearer admin-token'],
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
    expect([...kindLooks(['person', 'company', 'product'])]).toEqual([['person', 'person'], ['company', 'company'], ['product', 'launch']]);
    expect(kindStyles(kindLooks(["x']{}body{display:none}"]))).toBe('');
  });

  it('are named in plain phrases', () => {
    expect(kindPhrase(['author', 'book', 'publisher', 'series'], 'or')).toBe('an author, book or publisher');
    expect(kindPhrase(['person', 'company'], 'and')).toBe('people and companies');
    expect(kindPhrase(['company'], 'or')).toBe('a company');
    expect(kindPhrase([], 'and')).toBe('entities');
  });

  it('get example queries from their own predicates', () => {
    expect(examplesFor(PREDICATES.concat([{ id: 'launched', subject_kinds: ['company'], object_kind: 'launch', cardinality: 'many', meta: {} }]))).toBe(EXAMPLES);
    expect(examplesFor(BOOK_PREDICATES)).toEqual([{ q: 'Every author with a “wrote” book', href: '/query?find=author&w=edge%7Ewrote%7Eout', code: 'find author · wrote → *' }]);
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
    saveServer({ key: 'books.example.com', url: 'https://books.example.com', name: 'Reading Room', token: 'rbxu_ada_x' });
    renderWith(SF, <ServerSwitcher />);
    const button = await screen.findByRole('button', { name: 'SF Startups' });
    await userEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Servers' });
    const rows = within(dialog).getAllByRole('listitem');
    expect(rows.map((r) => within(r).getByRole('link').getAttribute('href'))).toEqual(['/', '/s/books.example.com/']);
    expect(rows[0]!.getAttribute('aria-current')).toBe('true');
    expect(within(rows[1]!).getByText('signed in')).toBeTruthy();
    expect(within(dialog).getByText('Not signed in to SF Startups')).toBeTruthy();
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
    await userEvent.click(await screen.findByRole('button', { name: 'SF Startups' }));
    await userEvent.type(screen.getByLabelText('Server address'), 'books.example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByText('Reading Room')).toBeTruthy();
    expect(screen.getByText('Authors and the books they wrote.')).toBeTruthy();
    expect(remote.calls[0]!.url).toBe('https://books.example.com/v0/server');

    await userEvent.type(screen.getByLabelText('Token for this server'), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect((await screen.findByRole('alert')).textContent).toContain('That token was not accepted.');
    expect(assign).not.toHaveBeenCalled();

    await userEvent.clear(screen.getByLabelText('Token for this server'));
    await userEvent.type(screen.getByLabelText('Token for this server'), 'rbxu_ada_x');
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/s/books.example.com/'));
    expect(entryFor('books.example.com')).toEqual({ key: 'books.example.com', url: 'https://books.example.com', name: 'Reading Room', token: 'rbxu_ada_x' });
  });

  it('refuses an address that is not a Rebox server, or is this one', async () => {
    vi.stubGlobal('location', { ...window.location, origin: 'http://localhost:3000', host: 'localhost:3000' });
    vi.stubGlobal('fetch', mockFetch({}).fetch);
    renderWith(SF, <ServerSwitcher />);
    await userEvent.click(await screen.findByRole('button', { name: 'SF Startups' }));
    await userEvent.type(screen.getByLabelText('Server address'), 'nothing.example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect((await screen.findByRole('alert')).textContent).toContain('No Rebox server answered at that address.');
    await userEvent.clear(screen.getByLabelText('Server address'));
    await userEvent.type(screen.getByLabelText('Server address'), 'localhost:3000');
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect((await screen.findByRole('alert')).textContent).toContain('That is the server you opened this page from.');
  });

  it('shows who is signed in and signs out', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    saveServer({ key: HOME, url: '', token: 'rbxu_ada_x' });
    renderWith({ ...SF, you: { role: 'user', can_read: true, id: 'ada', name: 'Ada', layers: [], local_ids: 'u1-' } }, <ServerSwitcher />);
    await userEvent.click(await screen.findByRole('button', { name: 'SF Startups' }));
    expect(screen.getByText('Ada')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(reload).toHaveBeenCalled();
    expect(entryFor(HOME).token).toBeUndefined();
  });
});

describe('a server that will not let us read', () => {
  it('a private server asks for a token instead of showing the page', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    const card: ServerCard = { ...BOOKS, access: 'private', you: { role: 'anonymous', can_read: false } };
    const m = renderWith(card, <Layout />, 'books.example.com');
    expect(await screen.findByRole('heading', { name: 'Reading Room is private' })).toBeTruthy();
    expect(screen.queryByRole('search')).toBeNull();
    vi.stubGlobal('fetch', m.fetch);
    await userEvent.type(screen.getByLabelText('Token for Reading Room'), 'rbxu_ada_x');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(entryFor('books.example.com').token).toBe('rbxu_ada_x');
  });

  it('says so when the saved token is refused, or the server does not answer', async () => {
    renderWith(new Response('{"error":"unauthorized"}', { status: 401 }), <ServerGate />, 'books.example.com');
    expect(await screen.findByRole('heading', { name: 'books.example.com did not accept your token' })).toBeTruthy();
  });

  it('an unreachable server gets a plain message', async () => {
    renderWith(new Response('nope', { status: 502 }), <Layout />, 'down.example.com');
    expect(await screen.findByRole('heading', { name: 'No answer from down.example.com' })).toBeTruthy();
  });

  it('a home server from before the server card still browses', async () => {
    renderWith(new Response('{"error":"not_found"}', { status: 404 }), <Layout />);
    expect(await screen.findByRole('button', { name: 'localhost:3000' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /No answer/ })).toBeNull();
  });
});

describe('HomePage on a server with its own vocabulary', () => {
  it('takes its title, kinds and examples from the server', async () => {
    renderWith(BOOKS, <HomePage />, 'books.example.com', {
      'GET /v0/stats': () => ({ entities: { author: 6, book: 16, publisher: 3 }, claims: 148, layers: [{ id: 'public/catalogue', claims: 148 }], last_seq: 0 }),
      'GET /v0/changes*': () => ({ changes: [], next: 0 }),
      'GET /v0/predicates': () => BOOK_PREDICATES,
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Reading Room' })).toBeTruthy();
    expect(screen.getByText(/Authors and the books they wrote\./)).toBeTruthy();
    expect(screen.getByPlaceholderText('Search an author, book or publisher…')).toBeTruthy();
    const kinds = within(screen.getByRole('combobox', { name: 'Kind' })).getAllByRole('option');
    expect(kinds.map((o) => o.textContent)).toEqual(['All kinds', 'authors', 'books', 'publishers']);
    expect(await screen.findByText('Every author with a “wrote” book')).toBeTruthy();
    const tiles = await screen.findByLabelText('Graph size');
    await waitFor(() => expect(within(tiles).getByText('16')).toBeTruthy());
    expect([...tiles.querySelectorAll('.l')].map((l) => l.textContent)).toEqual(['entities', 'books', 'authors', 'publishers', 'claims', 'sources']);
  });
  it('lists the built-in kinds people first', async () => {
    renderWith(SF, <HomePage />, HOME, {
      'GET /v0/stats': () => ({ entities: {}, claims: 0, layers: [], last_seq: 0 }),
      'GET /v0/changes*': () => ({ changes: [], next: 0 }),
      'GET /v0/predicates': () => PREDICATES,
    });
    await screen.findByRole('button', { name: /Search/ });
    await waitFor(() =>
      expect(within(screen.getByRole('combobox', { name: 'Kind' })).getAllByRole('option').map((o) => o.textContent)).toEqual(['All kinds', 'people', 'companies', 'launches', 'events', 'places']),
    );
  });
});
