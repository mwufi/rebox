import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient, type Offer, type Offers, type SentFacts, type ServerCard, type Upstream } from '../src/api';
import { SendTo } from '../src/components/SendTo';
import { clearCache } from '../src/lib/hooks';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { SettingsPage } from '../src/pages/Settings';
import { whatHappened } from '../src/pages/settings/SecurityLog';
import { Toaster } from '../src/ui';
import { mockFetch } from './fixtures';

const CARD = (role: 'owner' | 'steward' | 'editor', access: ServerCard['access'] = 'private'): ServerCard => ({
  rebox: 'v0', name: 'Harbor Ventures', description: null, access, kinds: ['company'],
  you: { role: 'user', can_read: true, id: 'ines', name: 'Ines', graph_role: role, layers: [], can: { suggest: true, publish: true, team: true, review: role !== 'editor', vocabulary: role !== 'editor', manage: role === 'owner', remove: role === 'owner' } },
});
const UP: Upstream = { id: 'u1', name: 'Open Graph', address: 'https://open.example', layer: 'public/open-graph', state: 'live', copied: 1200, heard_at: null, sends: 'suggest', error: null, skipped: [], key: { name: 'Harbor', can: 'suggest', error: null } };
const ACME = { id: 'rbx:company:acme', kind: 'company', name: 'Acme' };
const offer = (key: string, more: Partial<Offer>): Offer => ({ key, op: 'set', predicate: 'description', value: 'Rockets', object: null, valid_from: null, valid_to: null, layer: 'firm/notes', now: null, why: null, waiting: false, ...more });
const SENT: SentFacts = { id: 4, entity: ACME, facts: [offer('x', { value: 'Older' })], note: null, source: null, status: 'waiting', reason: null, page: null, by: { id: 'ines', name: 'Ines', avatar: null }, at: '2026-12-20T00:00:00Z' };

beforeEach(() => clearCache());

function open(node: 'settings' | 'send', over: Record<string, unknown> = {}, card = CARD('owner')) {
  const said = vi.fn();
  const m = mockFetch({
    'GET /v0/server': () => card,
    'GET /v0/predicates': () => [],
    'GET /v0/upstreams': () => ({ upstreams: [UP] }),
    'GET /v0/upstreams/u1/sent*': () => ({ sent: [], next: null }),
    'PUT /v0/upstreams/u1/key': (body: unknown) => (said(body), UP),
    'POST /v0/upstreams/u1/send': (body: unknown) => (said(body), SENT),
    'POST /v0/upstreams/u1/sent/4/withdraw': () => (said('withdraw'), SENT),
    ...over,
  });
  const onClose = vi.fn();
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={['/settings/public']}>
        <Routes>
          <Route path="/settings/:tab" element={node === 'settings' ? <SettingsPage /> : <SendTo entity={ACME} to={UP} onClose={onClose} />} />
        </Routes>
      </MemoryRouter>
      <Toaster />
    </ServerProvider>,
  );
  return { said, onClose, user: userEvent.setup() };
}
const offers = (more: Partial<Offers>) => ({ 'GET /v0/upstreams/u1/offers*': () => ({ entity: ACME, page: 'https://open.example/e/acme', why: null, as: 'suggest', offers: [], ...more }) });

describe('Public graphs in settings', () => {
  it('follows a graph at an address, and says why it cannot', async () => {
    let list: Upstream[] = [];
    const { user } = open('settings', {
      'GET /v0/upstreams': () => ({ upstreams: list }),
      'POST /v0/upstreams': (body: { address: string }) => {
        list = [{ ...UP, state: 'copying', copied: 40, sends: null, key: null }];
        return { ...list[0], address: body.address };
      },
    });
    await user.type(await screen.findByLabelText('Address of a public graph'), 'open.example');
    await user.click(screen.getByRole('button', { name: 'Follow' }));
    expect(await screen.findByText(/Copying it for the first time. 40 entries so far/)).toBeTruthy();
    expect(screen.getByText('Nothing can be sent back yet.')).toBeTruthy();
  });

  it('takes a key from an owner, and shows the team what was sent without the controls', async () => {
    const { said, user } = open('settings');
    expect(await screen.findByText('Stewards can send facts back as Harbor. A steward there reviews them first.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Change key' }));
    await user.type(screen.getByLabelText('Key'), 'rbxc_1');
    await user.click(screen.getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(said).toHaveBeenCalledWith({ key: 'rbxc_1' }));
  });

  it('shows the rest of the team what was sent, without the controls', async () => {
    const { key: _, skipped: __, error: ___, ...seen } = UP;
    open('settings', { 'GET /v0/upstreams': () => ({ upstreams: [seen] }), 'GET /v0/upstreams/u1/sent*': () => ({ sent: [SENT], next: null }) }, CARD('editor'));
    const list = await screen.findByRole('list', { name: 'Sent to Open Graph' });
    expect(within(list).getByRole('link', { name: 'Acme' })).toBeTruthy();
    expect(list.textContent).toMatch(/Older.*Waiting for review/);
    expect(screen.queryByRole('button', { name: /key|Stop|Follow/ })).toBeNull();
  });
});

describe('Send to a public graph', () => {
  it('ticks nothing beforehand, says what is there now and what is private, and sends only what was picked', async () => {
    const { said, onClose, user } = open('send', offers({
      offers: [offer('a', { now: { value: 'Anvils', valid_from: null, valid_to: null } }), offer('b', { predicate: 'employees', value: 12, layer: 'user/ines/crm' }), offer('c', { predicate: 'secret_score', value: 5, why: 'no_field' }), offer('d', { op: 'remove', value: 'Wrong', layer: null })],
    }));
    const rows = await screen.findByRole('list', { name: 'What can be sent' });
    const boxes = within(rows).getAllByRole('checkbox');
    expect(boxes.map((b) => b.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false', 'false']);
    expect(rows.textContent).toMatch(/Now: Anvils/);
    expect(rows.textContent).toMatch(/Open Graph has no such field/);
    const go = screen.getByRole('button', { name: /^Suggest/ }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    await user.click(within(rows).getByRole('checkbox', { name: 'Description: Rockets' }));
    expect(screen.getByText(/This fact is private today. Once accepted, anyone can read it there/)).toBeTruthy();
    expect(go.disabled).toBe(true);
    await user.type(screen.getByLabelText(/^Note/), 'They told us');
    await user.click(screen.getByRole('button', { name: 'Suggest 1 fact' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(said).toHaveBeenCalledWith({ entity: ACME.id, keys: ['a'], as: 'suggest', note: 'They told us', source: null });
  });

  it('sends a new entry with its name, and says that it counts at once', async () => {
    const { said, user } = open('send', offers({ page: null, as: 'publish', offers: [offer('n', { predicate: 'name', value: 'Acme' }), offer('a', {})] }));
    expect(await screen.findByText(/Acme is not on Open Graph yet, so it goes as a new entry. Pick what to publish. It counts there at once/)).toBeTruthy();
    await user.click(screen.getByRole('checkbox', { name: 'Description: Rockets' }));
    await user.click(screen.getByRole('button', { name: 'Publish 2 facts' }));
    await waitFor(() => expect(said).toHaveBeenCalledWith(expect.objectContaining({ keys: ['n', 'a'], as: 'publish' })));
  });

  it('takes back what nobody has decided on', async () => {
    const { said, user } = open('send', { ...offers({}), 'GET /v0/upstreams/u1/sent*': () => ({ sent: [SENT, { ...SENT, id: 3, status: 'declined', reason: 'Not so' }], next: null }) });
    expect(await screen.findByText(/already says everything you know about Acme/)).toBeTruthy();
    expect(await screen.findByText(/Declined: “Not so”/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Take back' }));
    await waitFor(() => expect(said).toHaveBeenCalledWith('withdraw'));
  });
});

it('is in the security log in plain words', () => {
  const event = { id: 1, at: '', actor: { id: 'ines', name: 'Ines' }, target: null, address: null } as never as Parameters<typeof whatHappened>[0];
  expect(whatHappened({ ...event, action: 'upstream.sent', detail: { name: 'Open Graph', facts: 2, as: 'suggest' } })).toBe('suggested 2 facts to Open Graph');
  expect(whatHappened({ ...event, action: 'upstream.key_changed', detail: { name: 'Open Graph', can: null } })).toBe('removed the key for Open Graph');
});
