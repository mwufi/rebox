import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SampleEntries } from '../src/pages/settings/Sample';
import { AppRoutes } from '../src/App';
import { createClient, type ServerCard, type Template } from '../src/api';
import { ApiContext, clearCache } from '../src/lib/hooks';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { mockFetch } from './fixtures';

const template = (id: string, name: string, sample: number): Template => ({ id, name, description: `About ${id}.`, kinds: [], access: 'public', writes: 'reviewed', sample });
const card = (manage: boolean): ServerCard => ({
  rebox: 'v0',
  name: 'North Beam',
  description: null,
  access: 'public',
  kinds: [],
  needs_template: true,
  you: { role: 'user', can_read: true, can: { manage } },
});
const assign = vi.fn();
beforeEach(() => {
  clearCache();
  vi.stubGlobal('location', { origin: 'http://localhost:3000', host: 'localhost:3000', pathname: '/', search: '', hash: '', assign, reload: vi.fn() });
});
afterEach(() => {
  vi.unstubAllGlobals();
  assign.mockClear();
});

function open(path: string, manage: boolean) {
  const m = mockFetch({
    'GET /v0/server': () => card(manage),
    'GET /v0/templates': () => [template('people', 'People and companies', 25), template('blank', 'Blank', 0)],
    'POST /v0/admin/template': () => ({ sample_facts: 3 }),
    'GET /v0/stats': () => ({ entities_by_kind: {}, claims_by_layer: {}, last_seq: 0 }),
    'GET /v0/changes': () => ({ changes: [], next: 0 }),
  });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </ServerProvider>,
  );
  return m;
}

it('takes the owner of a new graph from the home page to the templates, and applies the one they pick', async () => {
  const user = userEvent.setup();
  const m = open('/', true);
  await screen.findByRole('heading', { name: 'What is North Beam about?' });
  const start = screen.getByRole<HTMLButtonElement>('button', { name: 'Start' });
  expect(start.disabled).toBe(true);
  await user.click(await screen.findByRole('radio', { name: /Blank/ }));
  expect(screen.queryByRole('checkbox')).toBeNull();
  await user.click(screen.getByRole('radio', { name: /People and companies/ }));
  await user.click(screen.getByRole('checkbox', { name: 'Add sample entries' }));
  await user.click(start);
  await waitFor(() => expect(assign).toHaveBeenCalledWith('/'));
  expect(m.calls.find((c) => c.url === '/v0/admin/template')?.body).toEqual({ id: 'people', sample: false });
});

it('does not offer templates to anyone else', async () => {
  open('/start', false);
  await screen.findByText('Nothing here yet');
});

it('removes the sample entries and opens the graph without them', async () => {
  const user = userEvent.setup();
  const m = mockFetch({
    'GET /v0/stats': () => ({ entities: { book: 2 }, claims: 9, layers: [{ id: 'public/sample', claims: 9 }], last_seq: 9 }),
    'DELETE /v0/admin/sample': () => ({ removed: 26, kept: 2 }),
  });
  render(
    <ApiContext.Provider value={createClient({ fetch: m.fetch })}>
      <SampleEntries />
    </ApiContext.Provider>,
  );
  await user.click(await screen.findByRole('button', { name: 'Remove sample entries' }));
  await waitFor(() => expect(assign).toHaveBeenCalledWith('/'));
  expect(m.calls.map((c) => c.method)).toContain('DELETE');
});
