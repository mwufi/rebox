import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient, type ServerCard } from '../src/api';
import { SaveToList } from '../src/components/SaveToList';
import { clearCache } from '../src/lib/hooks';
import { addItem, clearPublicViews, createList, holds, openShelves, readLists, removeItem, type Shelf } from '../src/lib/lists';
import { HOME, saveServer } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { ListsPage } from '../src/pages/Lists';
import { fact, mockFetch, ref } from './fixtures';

const ORIGIN = 'http://localhost:3000';
const BOOKS_URL = 'https://books.example.com';
const user = (name: string, kinds: string[], id: string, prefix: string): ServerCard => ({
  rebox: 'v0', name, description: null, access: 'public', kinds,
  you: { role: 'user', can_read: true, id, name: 'Ada', layers: [`user/${id}/lists`], local_ids: prefix },
});
const SF = user('SF Startups', ['company', 'list', 'person'], 'ada', 'uaaa-');
const BOOKS = user('Reading Room', ['author', 'book', 'list'], 'ada-b', 'ubbb-');
const MEET = 'local:list:uaaa-meet';
const READ = 'local:list:ubbb-read';
const ODILE = ref('rbx:person:odile', 'Odile Fernsby');
const ORBIT = { server: BOOKS_URL, id: 'rbx:book:orbit', kind: 'book', name: 'The Long Orbit' };

/** What the two servers show a visitor with no sign-in. */
const publicRoutes = (): Parameters<typeof mockFetch>[0] => ({
  [`GET /v0/entities/${encodeURIComponent(ODILE.id)}`]: () => ({ id: ODILE.id, kind: 'person', name: 'Odile Fernsby', merged_from: [], facts: [], incoming: [] }),
  [`GET /v0/entities/${encodeURIComponent(ORBIT.id)}`]: () => ({ id: ORBIT.id, kind: 'book', name: 'The Long Orbit', merged_from: [], facts: [], incoming: [] }),
});

const listView = (id: string, name: string, facts = [] as ReturnType<typeof fact>[]) => ({ id, kind: 'list', name, merged_from: [], facts, incoming: [] });

/** The SF server: one list with a local person and a book from the other server, plus somebody's public list. */
const sfRoutes = (): Parameters<typeof mockFetch>[0] => ({
  'GET /v0/server': () => SF,
  'POST /v0/query': () => ({ results: [{ id: MEET, kind: 'list', name: 'People to meet', reasons: [] }, { id: 'rbx:list:staff-picks', kind: 'list', name: 'Staff picks', reasons: [] }], next: null }),
  [`GET /v0/entities/${encodeURIComponent(MEET)}`]: () => listView(MEET, 'People to meet', [fact({ predicate: 'includes_remote', subject: ref(MEET, 'People to meet'), value: ORBIT, source_ref: `${BOOKS_URL}|${ORBIT.id}` })]),
  [`GET /v0/entities/${encodeURIComponent(MEET)}/edges*`]: () => ({ edges: [fact({ predicate: 'includes', subject: ref(MEET, 'People to meet'), object: ODILE, value: { note: 'met at a dinner' } })], next: null }),
  'POST /v0/me/claims': () => ({ written: 1, minted: 0 }),
  'POST /v0/me/forget': () => ({ deleted: 1, entities: 0 }),
});
const booksRoutes = (): Parameters<typeof mockFetch>[0] => ({
  ...publicRoutes(),
  'GET /v0/server': () => BOOKS,
  'POST /v0/query': () => ({ results: [{ id: READ, kind: 'list', name: 'Favourite books', reasons: [] }], next: null }),
  [`GET /v0/entities/${encodeURIComponent(READ)}`]: () => listView(READ, 'Favourite books'),
  [`GET /v0/entities/${encodeURIComponent(READ)}/edges*`]: () => ({ edges: [], next: null }),
  'POST /v0/me/claims': () => ({ written: 1, minted: 0 }),
  'POST /v0/me/forget': () => ({ deleted: 1, entities: 0 }),
});

function setup(ui: React.ReactNode, opts: { home?: Parameters<typeof mockFetch>[0]; books?: boolean; at?: string } = {}) {
  clearCache();
  vi.stubGlobal('location', { ...window.location, origin: ORIGIN, host: 'localhost:3000' });
  saveServer({ key: HOME, url: '', token: 'rbxu_ada_x' });
  const home = mockFetch(opts.home ?? sfRoutes());
  const books = mockFetch(booksRoutes());
  if (opts.books !== false) saveServer({ key: 'books.example.com', url: BOOKS_URL, name: 'Reading Room', token: 'rbxu_ada-b_x' });
  vi.stubGlobal('fetch', books.fetch);
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: home.fetch })}>
      <MemoryRouter initialEntries={[opts.at ?? '/']}>{ui}</MemoryRouter>
    </ServerProvider>,
  );
  const writes = (m: typeof home) => m.calls.filter((c) => c.url.includes('/v0/me/')).map((c) => [c.url.replace(/^.*\/v0\/me\//, ''), c.body]);
  return { home, books, homeWrites: () => writes(home), bookWrites: () => writes(books) };
}

beforeEach(() => clearPublicViews());
afterEach(() => vi.unstubAllGlobals());

describe('lists across servers', () => {
  beforeEach(() => vi.stubGlobal('fetch', mockFetch(publicRoutes()).fetch));

  const shelf = (m: ReturnType<typeof mockFetch>, card: ServerCard, key: string, url: string): Shelf => ({
    server: { key, url }, client: createClient({ base: url, fetch: m.fetch }), card, name: card.name, layer: `user/${card.you.id}/lists`, idPrefix: `local:list:${card.you.local_ids}`,
  });

  it('a shelf is every signed-in server that answers as an account', async () => {
    vi.stubGlobal('fetch', mockFetch({ 'GET /v0/server': () => BOOKS }).fetch);
    const home = createClient({ fetch: mockFetch({}).fetch });
    const servers = [{ key: HOME, url: '', token: 'a' }, { key: 'books.example.com', url: BOOKS_URL, token: 'b' }, { key: 'open.example.org', url: 'https://open.example.org' }];
    const shelves = await openShelves(servers, { key: HOME, client: home, card: SF });
    expect(shelves.map((s) => [s.server.key, s.name, s.layer, s.idPrefix])).toEqual([
      [HOME, 'SF Startups', 'user/ada/lists', 'local:list:uaaa-'],
      ['books.example.com', 'Reading Room', 'user/ada-b/lists', 'local:list:ubbb-'],
    ]);
    const anonymous = { ...SF, you: { role: 'anonymous' as const, can_read: true } };
    expect(await openShelves([servers[0]!], { key: HOME, client: home, card: anonymous })).toEqual([]);
  });

  it('reads your own lists with the things on this server and on others', async () => {
    const m = mockFetch(sfRoutes());
    const lists = await readLists(shelf(m, SF, HOME, ''), ORIGIN);
    expect(lists.map((l) => [l.id, l.name])).toEqual([[MEET, 'People to meet']]);
    expect(lists[0]!.items).toEqual([
      { server: HOME, id: ODILE.id, kind: 'person', name: 'Odile Fernsby', note: 'met at a dinner' },
      { server: 'books.example.com', id: ORBIT.id, kind: 'book', name: 'The Long Orbit', ref: `${BOOKS_URL}|${ORBIT.id}` },
    ]);
  });

  it('files a thing under its server\'s permanent id, so a move neither loses nor doubles it', async () => {
    const m = mockFetch(sfRoutes());
    const s = shelf(m, SF, HOME, '');
    const before = [{ key: HOME, url: '' }, { key: 'books.example.com', url: BOOKS_URL, id: 'rbxs_books' }];
    const list = { shelf: s, id: MEET, name: 'People to meet', items: [] };
    await addItem(list, { server: 'books.example.com', id: ORBIT.id, kind: 'book', name: ORBIT.name }, before, ORIGIN);
    const written = (m.calls[0]!.body as { claims: { value: unknown; source_ref: string }[] }).claims[0]!;
    expect(written).toMatchObject({ value: { server: BOOKS_URL, server_id: 'rbxs_books', id: ORBIT.id }, source_ref: `rbxs_books|${ORBIT.id}` });

    const stored = () => listView(MEET, 'People to meet', [fact({ predicate: 'includes_remote', subject: ref(MEET, 'People to meet'), value: written.value, source_ref: written.source_ref })]);
    const moved = [{ key: HOME, url: '' }, { key: 'new.example.com', url: 'https://new.example.com', id: 'rbxs_books', was: ['books.example.com'] }];
    const after = mockFetch({ ...sfRoutes(), [`GET /v0/entities/${encodeURIComponent(MEET)}`]: stored });
    const [read] = await readLists(shelf(after, SF, HOME, ''), ORIGIN, moved);
    expect(read!.items.at(-1)).toMatchObject({ server: 'new.example.com', id: ORBIT.id, ref: `rbxs_books|${ORBIT.id}` });
    expect(holds(read!, { server: 'new.example.com', id: ORBIT.id })).toBe(true);
    await removeItem(read!, { server: 'new.example.com', id: ORBIT.id }, moved, ORIGIN);
    expect(after.calls.at(-1)!.body).toEqual({ layer: 'user/ada/lists', claims: [{ subject: MEET, predicate: 'includes_remote', source_ref: `rbxs_books|${ORBIT.id}` }] });
  });

  it('finds a thing saved by address before ids existed once its server has moved', async () => {
    const m = mockFetch(sfRoutes());
    const moved = [{ key: HOME, url: '' }, { key: 'new.example.com', url: 'https://new.example.com', was: ['books.example.com'] }];
    const [read] = await readLists(shelf(m, SF, HOME, ''), ORIGIN, moved);
    expect(read!.items.at(-1)).toMatchObject({ server: 'new.example.com', id: ORBIT.id, ref: `${BOOKS_URL}|${ORBIT.id}` });
  });

  it('saves a thing from the same server as an edge, and from another server by its address', async () => {
    const m = mockFetch(sfRoutes());
    const s = shelf(m, SF, HOME, '');
    const servers = [{ key: HOME, url: '' }, { key: 'books.example.com', url: BOOKS_URL }];
    const list = await createList(s, ' Reading ');
    expect(list.id).toMatch(/^local:list:uaaa-[0-9a-f]{12}$/);
    await addItem(list, { server: HOME, ...ODILE }, servers, ORIGIN);
    await addItem(list, { server: 'books.example.com', id: ORBIT.id, kind: 'book', name: ORBIT.name }, servers, ORIGIN);
    await removeItem(list, { server: HOME, id: ODILE.id }, servers, ORIGIN);
    await removeItem(list, { server: 'books.example.com', id: ORBIT.id }, servers, ORIGIN);
    expect(m.calls.map((c) => c.body)).toEqual([
      { layer: 'user/ada/lists', claims: [{ subject: { mint: { id: list.id, kind: 'list' } }, predicate: 'name', value: 'Reading', source_ref: list.id }] },
      { layer: 'user/ada/lists', claims: [{ subject: { id: list.id }, predicate: 'includes', object: { id: ODILE.id }, value: null, source_ref: list.id }] },
      { layer: 'user/ada/lists', claims: [{ subject: { id: list.id }, predicate: 'includes_remote', value: ORBIT, source_ref: `${BOOKS_URL}|${ORBIT.id}` }] },
      { layer: 'user/ada/lists', claims: [{ subject: list.id, predicate: 'includes', object: ODILE.id }] },
      { layer: 'user/ada/lists', claims: [{ subject: list.id, predicate: 'includes_remote', source_ref: `${BOOKS_URL}|${ORBIT.id}` }] },
    ]);
    expect(m.calls.every((c) => c.headers.authorization === undefined)).toBe(true);
  });

  it('a list kept on another server points back at this one by its full address', async () => {
    const m = mockFetch(booksRoutes());
    const s = shelf(m, BOOKS, 'books.example.com', BOOKS_URL);
    await addItem({ shelf: s, id: READ, name: 'Favourite books', items: [] }, { server: HOME, ...ODILE }, [{ key: HOME, url: '' }], ORIGIN);
    expect(m.calls[0]!.body).toEqual({
      layer: 'user/ada-b/lists',
      claims: [{ subject: { id: READ }, predicate: 'includes_remote', value: { server: ORIGIN, id: ODILE.id, kind: 'person', name: 'Odile Fernsby' }, source_ref: `${ORIGIN}|${ODILE.id}` }],
    });
  });
});

describe('nothing private is copied to another graph', () => {
  const shelf = (m: ReturnType<typeof mockFetch>): Shelf => ({ server: { key: HOME, url: '' }, client: createClient({ fetch: m.fetch }), card: SF, name: 'SF Startups', layer: 'user/ada/lists', idPrefix: 'local:list:uaaa-' });
  const list = (m: ReturnType<typeof mockFetch>) => ({ shelf: shelf(m), id: MEET, name: 'People to meet', items: [] });
  const SECRET = { server: 'firm.example.com', id: 'rbx:company:stealth-fusion', kind: 'company', name: 'Stealth Fusion' };

  it('refuses a thing from a private server without asking that server anything', async () => {
    const net = mockFetch({});
    vi.stubGlobal('fetch', net.fetch);
    const m = mockFetch(sfRoutes());
    const servers = [{ key: HOME, url: '' }, { key: 'firm.example.com', url: 'https://firm.example.com', access: 'private' as const, token: 'rbxu_ada_f' }];
    await expect(addItem(list(m), SECRET, servers, ORIGIN)).rejects.toThrow(/private to the graph it is on/);
    expect([net.calls, m.calls]).toEqual([[], []]);
  });

  it('refuses a private entry on a public server, and anything it cannot check', async () => {
    const m = mockFetch(sfRoutes());
    const servers = [{ key: HOME, url: '' }, { key: 'books.example.com', url: BOOKS_URL, access: 'public' as const, token: 'rbxu_ada-b_x' }];
    const net = mockFetch({});
    vi.stubGlobal('fetch', net.fetch);
    await expect(addItem(list(m), { server: 'books.example.com', id: 'local:book:ubbb-draft', kind: 'book', name: 'My draft' }, servers, ORIGIN)).rejects.toThrow(/private/);
    expect(net.calls.map((c) => [c.url, c.headers.authorization])).toEqual([[`${BOOKS_URL}/v0/entities/local%3Abook%3Aubbb-draft`, undefined]]);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(addItem(list(m), { server: 'books.example.com', id: 'rbx:book:other', kind: 'book', name: 'Other' }, servers, ORIGIN)).rejects.toThrow(/private/);
    expect(m.calls).toEqual([]);
  });

  it('copies the name a visitor sees, not the one the signed-in reader sees', async () => {
    vi.stubGlobal('fetch', mockFetch(publicRoutes()).fetch);
    const m = mockFetch(sfRoutes());
    const servers = [{ key: HOME, url: '' }, { key: 'books.example.com', url: BOOKS_URL, access: 'public' as const }];
    await addItem(list(m), { server: 'books.example.com', id: ORBIT.id, kind: 'novel', name: 'My private nickname for it' }, servers, ORIGIN);
    expect((m.calls[0]!.body as { claims: { value: unknown }[] }).claims[0]!.value).toEqual(ORBIT);
  });

  it('still saves a private thing to a list kept on its own server', async () => {
    const m = mockFetch(sfRoutes());
    await addItem({ ...list(m), shelf: { ...shelf(m), server: { key: 'firm.example.com', url: 'https://firm.example.com' } } }, SECRET, [{ key: 'firm.example.com', url: 'https://firm.example.com', access: 'private' }], ORIGIN);
    expect((m.calls[0]!.body as { claims: unknown[] }).claims).toEqual([{ subject: { id: MEET }, predicate: 'includes', object: { id: SECRET.id }, value: null, source_ref: MEET }]);
  });

  it('marks a copy made before this was refused', async () => {
    const m = mockFetch(sfRoutes());
    const servers = [{ key: HOME, url: '' }, { key: 'books.example.com', url: BOOKS_URL, access: 'private' as const }];
    const [read] = await readLists(shelf(m), ORIGIN, servers);
    expect(read!.items.map((i) => i.leaked)).toEqual([undefined, true]);
  });

  it('offers only lists kept on the private graph, and says why', async () => {
    clearCache();
    vi.stubGlobal('location', { ...window.location, origin: ORIGIN, host: 'localhost:3000' });
    const firm = mockFetch({ ...booksRoutes(), 'GET /v0/server': () => ({ ...BOOKS, name: 'Firm Graph', access: 'private' }) });
    const home = mockFetch(sfRoutes());
    saveServer({ key: HOME, url: '', token: 'rbxu_ada_x' });
    saveServer({ key: 'firm.example.com', url: 'https://firm.example.com', name: 'Firm Graph', access: 'private', token: 'rbxu_ada-b_x' });
    vi.stubGlobal('fetch', home.fetch);
    render(
      <ServerProvider serverKey="firm.example.com" client={createClient({ base: 'https://firm.example.com', fetch: firm.fetch })}>
        <MemoryRouter>
          <SaveToList entity={{ id: SECRET.id, kind: 'company', name: 'Stealth Fusion' }} />
        </MemoryRouter>
      </ServerProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('dialog', { name: 'Save to a list' });
    const elsewhere = await within(dialog).findByRole('checkbox', { name: /People to meet/ });
    await waitFor(() => expect(elsewhere).toHaveProperty('disabled', true));
    expect(within(dialog).getByRole('checkbox', { name: /Favourite books/ })).toHaveProperty('disabled', false);
    expect(within(dialog).getByText(/This is private to Firm Graph, so it can only be saved to a list kept there/)).toBeTruthy();
    expect(within(dialog).queryByLabelText('Keep it on')).toBeNull();
    expect(home.calls.filter((c) => c.url.includes('/v0/entities/rbx%3Acompany')).length).toBe(0);
  });
});

describe('SaveToList', () => {
  it('ticks the lists that hold this page, across servers, and saves on a tick', async () => {
    const t = setup(<SaveToList entity={ODILE} saved />);
    await userEvent.click(screen.getByRole('button', { name: 'Saved' }));
    const dialog = await screen.findByRole('dialog', { name: 'Save to a list' });
    const meet = await within(dialog).findByRole('checkbox', { name: /People to meet/ });
    const read = within(dialog).getByRole('checkbox', { name: /Favourite books/ });
    expect([(meet as HTMLInputElement).checked, (read as HTMLInputElement).checked]).toEqual([true, false]);

    await userEvent.click(read);
    expect((read as HTMLInputElement).checked).toBe(true);
    await waitFor(() => expect(t.bookWrites()).toHaveLength(1));
    expect(t.bookWrites()[0]).toEqual(['claims', { layer: 'user/ada-b/lists', claims: [{ subject: { id: READ }, predicate: 'includes_remote', value: { server: ORIGIN, id: ODILE.id, kind: 'person', name: 'Odile Fernsby' }, source_ref: `${ORIGIN}|${ODILE.id}` }] }]);

    await userEvent.click(meet);
    await waitFor(() => expect(t.homeWrites()).toEqual([['forget', { layer: 'user/ada/lists', claims: [{ subject: MEET, predicate: 'includes', object: ODILE.id }] }]]));
    expect((meet as HTMLInputElement).checked).toBe(false);
  });

  it('starts a new list on the server being browsed and saves into it', async () => {
    const t = setup(<SaveToList entity={ODILE} />);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await userEvent.type(await screen.findByLabelText('New list name'), 'Dinner guests');
    expect((screen.getByLabelText('Keep it on') as HTMLSelectElement).selectedOptions[0]!.textContent).toBe('on SF Startups');
    await userEvent.click(screen.getByRole('button', { name: 'Create and save' }));
    expect(await screen.findByRole('checkbox', { name: /Dinner guests/ })).toHaveProperty('checked', true);
    const [created, saved] = t.homeWrites();
    const id = (created![1] as { claims: { source_ref: string }[] }).claims[0]!.source_ref;
    expect(id).toMatch(/^local:list:uaaa-/);
    expect(saved).toEqual(['claims', { layer: 'user/ada/lists', claims: [{ subject: { id }, predicate: 'includes', object: { id: ODILE.id }, value: null, source_ref: id }] }]);
    expect(screen.getByRole('button', { name: 'Saved' })).toBeTruthy();
  });

  it('puts a refused save back and says why', async () => {
    setup(<SaveToList entity={ref('rbx:person:new', 'New Person')} />, {
      books: false,
      home: { ...sfRoutes(), 'POST /v0/me/claims': () => new Response(JSON.stringify({ error: 'forbidden', message: 'account revoked' }), { status: 403 }) },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const meet = await screen.findByRole('checkbox', { name: /People to meet/ });
    await userEvent.click(meet);
    expect((await screen.findByRole('alert')).textContent).toBe('account revoked');
    expect((meet as HTMLInputElement).checked).toBe(false);
  });

  it('asks you to sign in when no server knows you', async () => {
    clearCache();
    const m = mockFetch({ 'GET /v0/server': () => ({ ...SF, you: { role: 'anonymous', can_read: true } }) });
    render(
      <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
        <MemoryRouter>
          <SaveToList entity={ODILE} />
        </MemoryRouter>
      </ServerProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Sign in to a graph to keep lists/)).toBeTruthy();
    expect(screen.queryByLabelText('New list name')).toBeNull();
  });
});

describe('ListsPage', () => {
  const pages = (
    <Routes>
      <Route path="lists/:id?" element={<ListsPage />} />
    </Routes>
  );

  it('shows every list, and opens one with links that carry the graph of each entry', async () => {
    setup(pages, { at: '/lists' });
    const all = within(await screen.findByRole('list', { name: 'Your lists' }));
    expect(all.getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Favourite books0 entries, on Reading Room', `/lists/${encodeURIComponent(READ)}`],
      [expect.stringMatching(/People to meet2 entries, on SF Startups$/), `/lists/${encodeURIComponent(MEET)}`],
    ]);
    expect(screen.queryByText('Staff picks')).toBeNull();
    await userEvent.click(all.getByRole('link', { name: /People to meet/ }));
    const table = within(await screen.findByRole('grid', { name: 'People to meet' }));
    expect(table.getByText('met at a dinner')).toBeTruthy();
    expect(table.getByText('Reading Room')).toBeTruthy();
    expect(table.getByRole('link', { name: 'Odile Fernsby' }).getAttribute('href')).toBe('/e/rbx%3Aperson%3Aodile');
    expect(table.getByRole('link', { name: 'The Long Orbit' }).getAttribute('href')).toBe('/s/books.example.com/e/rbx%3Abook%3Aorbit');
    // Entries of this graph can be opened in its own table, narrowed to the list.
    expect(screen.getByRole('link', { name: 'People' }).getAttribute('href')).toBe(`/t/person?${new URLSearchParams({ w: `edge~includes~in~${encodeURIComponent(MEET)}` })}`);
  });

  it('takes an entry out of a list', async () => {
    const t = setup(pages, { at: `/lists/${encodeURIComponent(MEET)}` });
    await screen.findByRole('grid', { name: 'People to meet' });
    await userEvent.click(screen.getByRole('checkbox', { name: /The Long Orbit/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove from list' }));
    await waitFor(() => expect(screen.queryByText('The Long Orbit')).toBeNull());
    expect(t.homeWrites()).toEqual([['forget', { layer: 'user/ada/lists', claims: [{ subject: MEET, predicate: 'includes_remote', source_ref: `${BOOKS_URL}|${ORBIT.id}` }] }]]);
  });

  it('deletes a list after asking, and makes a new one', async () => {
    const t = setup(pages, { at: `/lists/${encodeURIComponent(READ)}` });
    await screen.findByRole('heading', { name: 'Favourite books' });
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete list' }));
    expect(t.bookWrites()).toEqual([]);
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await screen.findByRole('list', { name: 'Your lists' });
    expect(screen.queryByText('Favourite books')).toBeNull();
    expect(t.bookWrites()).toEqual([['forget', { layer: 'user/ada-b/lists', claims: [{ subject: READ }] }]]);

    await userEvent.click(screen.getByRole('button', { name: 'New list' }));
    await userEvent.type(await screen.findByLabelText('New list name'), 'Places');
    await userEvent.selectOptions(screen.getByLabelText('Keep it on'), 'on Reading Room');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByRole('link', { name: /Places/ })).toBeTruthy();
    expect(t.bookWrites()[1]![1]).toMatchObject({ layer: 'user/ada-b/lists', claims: [{ predicate: 'name', value: 'Places' }] });
  });

  it('explains itself when nobody is signed in', async () => {
    clearCache();
    const m = mockFetch({ 'GET /v0/server': () => ({ ...SF, you: { role: 'anonymous', can_read: true } }) });
    render(
      <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
        <MemoryRouter>
          <ListsPage />
        </MemoryRouter>
      </ServerProvider>,
    );
    expect(await screen.findByText('Sign in to keep lists')).toBeTruthy();
  });
});
