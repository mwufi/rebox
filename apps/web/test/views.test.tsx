import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it } from 'vitest';
import { AppRoutes } from '../src/App';
import { createClient, type MyClaim, type ServerCard } from '../src/api';
import { clearCache } from '../src/lib/hooks';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { readKept } from '../src/lib/views';
import { PREDICATES, mockFetch, ref } from './fixtures';

const EDITOR: ServerCard['you'] = { role: 'user', id: 'ada', name: 'Ada', can_read: true, local_ids: 'u1-', team_ids: 't-', can: { publish: true, suggest: true, team: true } };
const VISITOR: ServerCard['you'] = { role: 'anonymous', can_read: true, can: {} };

/** A graph that keeps what is written to it, as the real one does. */
function open(you: ServerCard['you'], path: string, kept: Record<string, Record<string, unknown>> = {}) {
  const m = mockFetch({
    'GET /v0/server': () => ({ rebox: 'v0', name: 'North Beam', description: null, access: 'public', kinds: ['company', 'person', 'graph', 'list', 'view'], you }),
    'GET /v0/predicates': () => PREDICATES,
    'GET /v0/stats': () => ({ entities: { company: 1 }, claims: 1, layers: [], predicates: [], last_seq: 0 }),
    'POST /v0/graph': () => ({op:'monitor', results:[{},{}], truncated:true}),
    'POST /v0/me/claims': (body) => {
      for (const c of (body as { claims: MyClaim[] }).claims) if ('mint' in c.subject) (kept[c.subject.mint.id] ??= {})[c.predicate] = c.value;
      return { written: 3, minted: 1 };
    },
    'POST /v0/me/forget': (body) => {
      for (const c of (body as { claims: { subject: string }[] }).claims) delete kept[c.subject];
      return { deleted: 3, entities: 1 };
    },
    'POST /v0/query': (body) =>
      (body as { find: string }).find === 'view'
        ? { results: Object.entries(kept).map(([id, c]) => ({ id, kind: 'view', name: null, cells: Object.fromEntries(Object.entries(c).map(([k, value]) => [k, { items: [{ value }] }])) })), next: null }
        : { results: [ref('rbx:company:quillwork', 'Quillwork')], next: null, count: 1 },
  });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </ServerProvider>,
  );
  return { kept, layers: () => m.calls.filter((c) => c.method === 'POST' && c.url.startsWith('/v0/me/')).map((c) => `${c.url} ${(c.body as { layer: string }).layer}`) };
}

beforeEach(() => {
  clearCache();
  localStorage.clear();
});

it('shows a lower bound on changes for a saved personal monitor, keeping team views out of the polling loop', async () => {
  const params = 'op=monitor&from=rbx:person:test&days=all';
  open(EDITOR, '/t/company', {
    'local:view:u1-checked': {view_kind:'@graph', view_name:'My departures', view_params:params},
    'local:view:t-external': {view_kind:'@graph', view_name:'Shared search', view_params:params},
  });
  const changes = await screen.findByText('2+');
  expect(changes.closest('a')?.textContent).toContain('My departures');
  expect(screen.getByText('Shared search').closest('a')?.textContent).not.toContain('2+');
});

it('saves a view to the account, and shares it with the team', async () => {
  const { kept, layers } = open(EDITOR, '/t/company?s=name~desc');
  await userEvent.click(await screen.findByRole('button', { name: 'Save view' }));
  await userEvent.type(await screen.findByLabelText('View name'), 'Z to A');
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('heading', { name: 'Z to A' })).toBeTruthy();
  expect(Object.keys(kept)[0]).toMatch(/^local:view:u1-/);
  expect(Object.values(kept)).toEqual([{ view_name: 'Z to A', view_kind: 'company', view_params: 's=name%7Edesc' }]);
  expect(readKept()).toEqual([]);
  const link = within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Z to A' });
  expect(link.getAttribute('aria-current')).toBe('page');

  await userEvent.click(within(screen.getByRole('main')).getByRole('button', { name: 'More' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Share with the team' }));
  expect(await screen.findByLabelText('Shared with the team')).toBeTruthy();
  expect(Object.keys(kept)).toEqual([expect.stringMatching(/^local:view:t-/)]);
  expect(layers()).toEqual(['/v0/me/claims user/ada/views', '/v0/me/claims firm/views', '/v0/me/forget user/ada/views']);
  expect(await screen.findByRole('heading', { name: 'Z to A' })).toBeTruthy();
});

it('moves what this browser kept into the account, and still opens its old address', async () => {
  localStorage.setItem('rebox.views', JSON.stringify([
    { id: 'old', server: HOME, kind: 'company', name: 'Before', params: 's=name~desc' },
    { id: 'far', server: 'books.example.com', kind: 'book', name: 'Elsewhere', params: '' },
  ]));
  const { kept } = open(EDITOR, '/t/company?s=name~desc&view=old');
  expect(await screen.findByRole('heading', { name: 'Before' })).toBeTruthy();
  expect(Object.keys(kept)).toEqual(['local:view:u1-old']);
  expect(readKept().map((v) => v.id)).toEqual(['far']);
});

it('keeps a visitor’s views in the browser', async () => {
  const { layers } = open(VISITOR, '/t/company?s=name~desc');
  await userEvent.click(await screen.findByRole('button', { name: 'Save view' }));
  await userEvent.type(await screen.findByLabelText('View name'), 'Z to A');
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(readKept().map((v) => v.name)).toEqual(['Z to A']));
  expect(layers()).toEqual([]);
  await userEvent.click(within(screen.getByRole('main')).getByRole('button', { name: 'More' }));
  expect(screen.queryByRole('menuitem', { name: 'Share with the team' })).toBeNull();
});
