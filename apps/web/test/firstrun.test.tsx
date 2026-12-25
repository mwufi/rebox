import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppRoutes } from '../src/App';
import { createClient, type Predicate, type ServerCard } from '../src/api';
import { clearCache } from '../src/lib/hooks';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { mockFetch, ref } from './fixtures';

const OWNER: ServerCard['you'] = { role: 'user', id: 'ada', name: 'Ada', graph_role: 'owner', can_read: true, can: { publish: true, suggest: true, manage: true, review: true } };
const VISITOR: ServerCard['you'] = { role: 'anonymous', can_read: true, can: {} };
const NAME: Predicate = { id: 'name', subject_kinds: ['author', 'book'], object_kind: null, cardinality: 'one', meta: { label: 'Name' } };
const EMPTY = { entities: {}, claims: 0, layers: [], predicates: [], last_seq: 0 };

function open(you: ServerCard['you'], { path = '/', kinds = ['graph', 'list', 'author', 'book'], card = {}, routes = {} }: { path?: string; kinds?: string[]; card?: Partial<ServerCard>; routes?: Parameters<typeof mockFetch>[0] } = {}) {
  const m = mockFetch({
    'GET /v0/server': () => ({ rebox: 'v0', name: 'Mystery Club', description: null, access: 'public', kinds, you, ...card }),
    'GET /v0/predicates': () => (kinds.length ? [NAME] : []),
    'GET /v0/stats': () => EMPTY,
    'GET /v0/changes*': () => ({ changes: [], next: 0 }),
    'GET /v0/search*': () => [],
    ...routes,
  });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AppRoutes />
      </MemoryRouter>
    </ServerProvider>,
  );
  return m;
}

beforeEach(clearCache);

describe('an empty graph', () => {
  it('lets its owner add the first entry of any kind', async () => {
    const m = open(OWNER, { routes: { 'POST /v0/edits': () => ({ published: true, entities: { it: 'rbx:book:b1' }, action: 'a1' }) } });
    const start = await screen.findByRole('region', { name: 'Add the first entry' });
    expect(within(start).getAllByRole('button').map((b) => b.textContent)).toEqual(['author', 'book']);
    expect(within(start).getByRole('link', { name: 'Invite people' })).toBeTruthy();
    await userEvent.click(within(start).getByRole('button', { name: 'book' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a book' });
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Gaudy Night');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(m.calls.find((c) => c.url === '/v0/edits')?.body).toEqual({ new: { it: { kind: 'book' } }, changes: [{ op: 'set', subject: { new: 'it' }, predicate: 'name', value: 'Gaudy Night' }] }));
  });

  it('lists its kinds in the sidebar before they hold anything', async () => {
    open(OWNER);
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await waitFor(() => expect(within(nav).getByRole('link', { name: /books/ }).getAttribute('href')).toBe('/t/book'));
  });

  it('offers a visitor nothing to add', async () => {
    open(VISITOR);
    expect(await screen.findByRole('heading', { name: 'Nothing here yet' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Add an entry/ })).toBeNull();
  });

  it('points to the setup link while it has no owner', async () => {
    open(VISITOR, { card: { setup: true } });
    expect(await screen.findByText(/open the setup link/)).toBeTruthy();
  });

  it('works before it has any kinds', async () => {
    open(OWNER, { kinds: [] });
    expect(await screen.findByRole('heading', { name: 'Nothing here yet' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add an entry' })).toBeNull();
    await userEvent.keyboard('/');
    const palette = await screen.findByRole('dialog', { name: 'Search' });
    await userEvent.type(within(palette).getByRole('combobox'), 'gaudy');
    expect(await within(palette).findByText('Nothing called “gaudy”')).toBeTruthy();
    expect(within(palette).queryByRole('option')).toBeNull();
  });
});

it('adds what a search did not find, under the name typed', async () => {
  open(OWNER, { path: '/search?q=Gaudy%20Night' });
  await userEvent.click(await screen.findByRole('button', { name: 'Add it' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add an entry' });
  expect((within(dialog).getByLabelText('Name') as HTMLInputElement).value).toBe('Gaudy Night');
  expect((within(dialog).getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
  await userEvent.click(within(dialog).getByRole('combobox', { name: 'Kind' }));
  await userEvent.click(await screen.findByRole('option', { name: 'Author' }));
  expect((within(dialog).getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(false);
});

it('shows a blank search what changed lately, and nothing people keep for themselves', async () => {
  const at = '2026-12-25T00:00:00Z';
  open(VISITOR, {
    path: '/search',
    routes: {
      'GET /v0/stats': () => ({ ...EMPTY, entities: { book: 1 }, last_seq: 3 }),
      'GET /v0/changes*': () => ({ changes: [{ seq: 1, subject: 'rbx:book:b1', at }, { seq: 2, subject: 'local:list:u1-a', at }, { seq: 3, subject: 'local:view:t-a', at }], next: 2 }),
      'GET /v0/entities*': () => [{ ...ref('local:list:u1-a', 'To read'), kind: 'list' }, { ...ref('local:view:t-a', null), kind: 'view' }, ref('rbx:book:b1', 'Gaudy Night')],
    },
  });
  expect(await screen.findByRole('link', { name: /Gaudy Night/ })).toBeTruthy();
  expect(within(screen.getByRole('main')).getAllByRole('link')).toHaveLength(1);
});
