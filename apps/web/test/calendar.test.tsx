import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppRoutes } from '../src/App';
import { createClient, type Connection, type ServerCard } from '../src/api';
import { clearCache } from '../src/lib/hooks';
import { HOME, saveServer } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { mockFetch } from './fixtures';

const card = (team: boolean) =>
  ({ rebox: 'v0', name: 'North Beam', description: null, access: 'private', kinds: [], sign_in: [], you: { role: 'user', id: 'zen', name: 'Zen', can_read: true, can: { team } } }) as unknown as ServerCard;
const CONNECTION: Connection = { id: 'c1', type: 'calendar', name: 'zen@firm.test', share: 'when', synced_at: new Date().toISOString(), error: null, meetings: 12 };

beforeEach(clearCache);
afterEach(() => vi.unstubAllGlobals());

function open(routes: Parameters<typeof mockFetch>[0], team = true) {
  saveServer({ key: HOME, url: '', token: 'rbxu_zen_x' });
  const m = mockFetch({ 'GET /v0/server': () => card(team), ...routes });
  vi.stubGlobal('fetch', m.fetch);
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={['/settings/calendar']}>
        <AppRoutes />
      </MemoryRouter>
    </ServerProvider>,
  );
  return m;
}

it('connects a calendar and shares who and when unless told otherwise', async () => {
  let held: Connection[] = [];
  const connect = vi.fn((_body: unknown) => (held = [CONNECTION])[0]);
  open({
    'GET /v0/connections': () => ({ connections: held }),
    'POST /v0/connections': connect,
    'GET /v0/connections/c1/people': () => ({ people: [{ email: 'eve@acme.test', name: 'Eve Moss', entity: null, times: 3, last_at: new Date().toISOString() }] }),
  });
  await userEvent.type(await screen.findByLabelText('Your calendar’s private link'), 'https://calendar.test/basic.ics');
  await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
  await screen.findByRole('heading', { name: 'zen@firm.test' });
  expect(connect.mock.calls[0]![0]).toEqual({ type: 'calendar', link: 'https://calendar.test/basic.ics', share: 'when' });
  expect(await screen.findByRole('button', { name: 'Add Eve Moss' })).toBeTruthy();
});

it('says why a calendar can no longer be read, and disconnects it', async () => {
  let held = [{ ...CONNECTION, error: 'The calendar no longer opens with this link.' }];
  open({
    'GET /v0/connections': () => ({ connections: held }),
    'GET /v0/connections/c1/people': () => ({ people: [] }),
    'DELETE /v0/connections/c1': () => ((held = []), { deleted: 1 }),
  });
  await screen.findByText('The calendar no longer opens with this link.');
  await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disconnect' }));
  await screen.findByRole('heading', { name: 'Connect your calendar' });
});

it('is not offered to someone outside the team, or by a server that has none', async () => {
  open({ 'GET /v0/connections': () => ({ connections: [] }) }, false);
  await screen.findByRole('tab', { name: 'You' });
  await waitFor(() => expect(screen.queryByRole('tab', { name: 'Calendar' })).toBeNull());
});

it('is out of sight while its owner sees what the team sees', async () => {
  const connections = vi.fn(() => ({ connections: [CONNECTION] }));
  open({ 'GET /v0/server': () => ({ ...card(true), you: { ...card(true).you, seeing: 'team' } }), 'GET /v0/connections': connections });
  await screen.findByRole('tab', { name: 'You' });
  await waitFor(() => expect(connections).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole('tab', { name: 'Calendar' })).toBeNull();
});
