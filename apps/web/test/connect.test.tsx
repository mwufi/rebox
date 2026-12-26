import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppRoutes } from '../src/App';
import { ApiError, createClient, type ServerCard } from '../src/api';
import { clearCache } from '../src/lib/hooks';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { mockFetch } from './fixtures';

const YOU: ServerCard['you'] = { role: 'user', can_read: true, id: 'ines', name: 'Ines Duarte', graph_role: 'editor', layers: [], can: { suggest: true, publish: true, team: true, review: false, vocabulary: false, manage: false, remove: false } };
const CARD: ServerCard = { rebox: 'v0', name: 'Harbor Ventures', description: null, access: 'private', kinds: ['company'], you: YOU };
const ASKED = { client_id: 'https://claude.ai/oauth/client', redirect_uri: 'https://claude.ai/back', state: 'a b' };
const FROM = { from: 'claude.ai', name: 'Claude', local: false, decline: 'https://claude.ai/back?error=access_denied' };

const went = vi.fn();
const real = window.location;
beforeEach(() => {
  clearCache();
  went.mockClear();
  Object.defineProperty(window, 'location', { configurable: true, value: { ...real, origin: real.origin, href: real.href, pathname: '/connect', search: '', hash: '', assign: went } });
});
afterEach(() => Object.defineProperty(window, 'location', { configurable: true, value: real }));

function open(over: Record<string, unknown> = {}) {
  const said = vi.fn();
  const m = mockFetch({
    'GET /v0/server': () => CARD,
    'POST /v0/assistant-requests': () => FROM,
    'POST /v0/assistant-requests/approve': (body: unknown) => {
      said(body);
      return { go: 'https://claude.ai/back?code=c' };
    },
    ...over,
  });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={[`/connect?${new URLSearchParams(ASKED)}`]}>
        <AppRoutes />
      </MemoryRouter>
    </ServerProvider>,
  );
  return { said, user: userEvent.setup() };
}

it('names the site that asks, starts at what everyone sees, and goes back with the answer', async () => {
  const { said, user } = open();
  expect(await screen.findByRole('heading', { name: 'Let claude.ai read Harbor Ventures?' })).toBeTruthy();
  expect((screen.getByRole('radio', { name: /^All members/ }) as HTMLInputElement).checked).toBe(true);
  await user.click(screen.getByRole('radio', { name: /^Team/ }));
  await user.click(screen.getByRole('button', { name: 'Connect' }));
  await waitFor(() => expect(went).toHaveBeenCalledWith('https://claude.ai/back?code=c'));
  expect(said).toHaveBeenCalledWith({ request: ASKED, choice: { name: 'Claude', sees: 'team', writes: false } });
});

it('says no without connecting anything', async () => {
  const { said, user } = open();
  await user.click(await screen.findByRole('button', { name: 'Cancel' }));
  expect(went).toHaveBeenCalledWith(FROM.decline);
  expect(said).not.toHaveBeenCalled();
});

it('does not vouch for a program on this computer', async () => {
  open({ 'POST /v0/assistant-requests': () => ({ ...FROM, name: 'Claude Code', local: true }) });
  expect(await screen.findByRole('heading', { name: 'Let a program on this computer read Harbor Ventures?' })).toBeTruthy();
  expect(screen.getByText(/It says it is Claude Code\. Any program here can say that/)).toBeTruthy();
});

it('has somebody sign in first, and shows no way on when the request is refused', async () => {
  open({ 'GET /v0/server': () => ({ ...CARD, you: { ...YOU, role: 'anonymous' } }) });
  expect(await screen.findByRole('heading', { name: 'Sign in to connect an assistant' })).toBeTruthy();
  open({
    'POST /v0/assistant-requests': () => {
      throw new ApiError(400, { error: 'validation', details: [{ index: -1, message: 'this request is for another graph' }] } as never);
    },
  });
  expect(await screen.findByRole('heading', { name: 'This cannot be connected' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
});
