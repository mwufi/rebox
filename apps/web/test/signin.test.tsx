import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../src/App';
import { createClient, type ServerCard } from '../src/api';
import { clearCache } from '../src/lib/hooks';
import { HOME, entryFor, saveServer } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { clearArrival, lastArrival, returnFromProvider, startSignIn } from '../src/lib/signin';
import { mockFetch } from './fixtures';

const CARD: ServerCard = {
  rebox: 'v0',
  name: 'North Beam',
  description: null,
  access: 'private',
  kinds: [],
  sign_in: [{ id: 'google', name: 'Google' }],
  you: { role: 'anonymous', can_read: false, can: {} },
};
const CODE = 'a'.repeat(32);
const assign = vi.fn();
const reload = vi.fn();

function at(path: string, hash = '') {
  window.history.replaceState(null, '', path + hash);
  vi.stubGlobal('location', { origin: 'http://localhost:3000', host: 'localhost:3000', pathname: path, search: '', hash, assign, reload });
}

beforeEach(() => {
  at('/');
  sessionStorage.clear();
  clearArrival();
  clearCache();
});
afterEach(() => {
  vi.unstubAllGlobals();
  assign.mockClear();
  reload.mockClear();
});

function open(path: string, routes: Parameters<typeof mockFetch>[0], card: ServerCard = CARD) {
  const m = mockFetch({ 'GET /v0/server': () => card, ...routes });
  vi.stubGlobal('fetch', m.fetch);
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </ServerProvider>,
  );
  return m;
}

describe('a trip to a provider', () => {
  it('sends the hash of a secret, and trades the code that comes back for a token', async () => {
    const m = mockFetch({
      'POST /v0/auth/start': () => ({ url: 'http://localhost:3000/auth/go?state=s' }),
      'POST /v0/auth/token': () => ({ id: 'ada', name: 'Ada', token: 'rbxu_ada_x' }),
    });
    vi.stubGlobal('fetch', m.fetch);
    at('/e/rbx:person:a');
    await startSignIn({ key: HOME, url: '' }, 'google', { invite: CODE });
    expect(assign).toHaveBeenCalledWith('http://localhost:3000/auth/go?state=s');
    const start = m.calls[0]!.body as { challenge: string; return_to: string; invite: string };
    expect(start).toMatchObject({ provider: 'google', return_to: 'http://localhost:3000/e/rbx:person:a', invite: CODE });

    at('/e/rbx:person:a', '#rebox_code=abc');
    await returnFromProvider();
    const { code, verifier } = m.calls[1]!.body as { code: string; verifier: string };
    expect(code).toBe('abc');
    const digest = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url');
    expect(digest).toBe(start.challenge);
    expect(entryFor(HOME).token).toBe('rbxu_ada_x');
    expect(sessionStorage.length).toBe(0);
    expect(lastArrival()).toBeNull();
  });

  it('refuses a code this tab did not ask for, or one meant for another graph', async () => {
    const m = mockFetch({ 'POST /v0/auth/start': () => ({ url: 'x' }) });
    vi.stubGlobal('fetch', m.fetch);
    at('/', '#rebox_code=abc');
    await returnFromProvider();
    expect(lastArrival()?.error).toMatch(/expired/);
    await startSignIn({ key: 'books.example.com', url: 'https://books.example.com' }, 'google');
    at('/', '#rebox_code=abc');
    await returnFromProvider();
    expect(lastArrival()?.error).toMatch(/expired/);
    expect(m.calls.map((c) => c.url)).toEqual(['https://books.example.com/v0/auth/start']);
    expect(entryFor(HOME).token).toBeUndefined();
  });

  it('says why someone was turned away, and keeps their invite for the next try', async () => {
    const m = mockFetch({
      'POST /v0/auth/start': () => ({ url: 'x' }),
      'POST /v0/auth/token': () => new Response('{"error":"wrong_email","message":"this invite is for a different email address"}', { status: 403 }),
    });
    vi.stubGlobal('fetch', m.fetch);
    await startSignIn({ key: HOME, url: '' }, 'google', { invite: CODE });
    at('/', '#rebox_code=abc');
    await returnFromProvider();
    const again = open('/', { 'POST /v0/auth/start': () => ({ url: 'y' }) });
    expect((await screen.findByRole('alert')).textContent).toBe('This invite is for a different email address.');
    const buttons = screen.getAllByRole('button', { name: 'Continue with Google' });
    await userEvent.click(buttons[buttons.length - 1]!);
    await waitFor(() => expect(assign).toHaveBeenLastCalledWith('y'));
    expect(again.calls.at(-1)!.body).toMatchObject({ invite: CODE });
  });

  it('is quiet when the person turned back', async () => {
    at('/', '#rebox_error=cancelled');
    await returnFromProvider();
    expect(lastArrival()).toBeNull();
  });
});

describe('an ended sign-in', () => {
  const ended = (card: ServerCard) =>
    mockFetch({
      'GET /v0/server': (_b, init) => ((init.headers as Record<string, string>).authorization ? new Response('{"error":"unauthorized"}', { status: 401 }) : card),
    });
  const visit = () =>
    render(
      <ServerProvider serverKey={HOME}>
        <MemoryRouter initialEntries={['/api']}>
          <AppRoutes />
        </MemoryRouter>
      </ServerProvider>,
    );

  it('asks again on a private one', async () => {
    saveServer({ key: HOME, url: '', token: 'rbxu_ada_old' });
    vi.stubGlobal('fetch', ended(CARD).fetch);
    visit();
    expect(await screen.findByRole('heading', { name: 'Your sign-in to North Beam has ended' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeTruthy();
  });
});

describe('/join', () => {
  const offer = { role: 'editor', invited_by: 'Ada', for_email: false, account: null, expires_at: '2027-01-01T00:00:00Z' };

  it('shows who invited you, and joins with a name where there is no provider', async () => {
    at('/join', `#${CODE}`);
    const m = open('/join', { 'POST /v0/auth/invite': () => offer, 'POST /v0/auth/join': () => ({ id: 'ben', name: 'Ben', token: 'rbxu_ben_x' }) }, { ...CARD, sign_in: [] });
    expect(await screen.findByRole('heading', { name: 'Ada invited you to North Beam' })).toBeTruthy();
    expect(screen.getByText('You will be an editor.')).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Your name'), 'Ben{Enter}');
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/'));
    expect(m.calls.at(-1)!.body).toEqual({ code: CODE, name: 'Ben' });
    expect(entryFor(HOME).token).toBe('rbxu_ben_x');
  });

  it('takes a sign-in link without asking for anything, and explains a dead one', async () => {
    at('/join', `#${CODE}`);
    open('/join', { 'POST /v0/auth/invite': () => ({ ...offer, account: { id: 'ada', name: 'Ada' } }), 'POST /v0/auth/join': () => ({ id: 'ada', name: 'Ada', token: 'rbxu_ada_x' }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(entryFor(HOME).token).toBe('rbxu_ada_x'));
    cleanup();
    open('/join', { 'POST /v0/auth/invite': () => new Response('{"error":"invalid_invite"}', { status: 404 }) });
    expect(await screen.findByRole('heading', { name: 'This link does not work' })).toBeTruthy();
  });
});

describe('/setup', () => {
  it('makes the owner and saves what they chose', async () => {
    at('/setup', '#secret');
    const m = open('/setup', { 'POST /v0/setup': () => ({ id: 'ada', name: 'Ada', token: 'rbxu_ada_x' }), 'PATCH /v0/settings': () => ({}) }, { ...CARD, access: 'public', setup: true });
    const graph = await screen.findByLabelText('Name of the graph');
    await userEvent.clear(graph);
    await userEvent.type(graph, 'Books');
    await userEvent.type(screen.getByLabelText('Your name'), 'Ada');
    await userEvent.click(screen.getByRole('button', { name: 'Create graph' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/settings/people'));
    expect(m.calls.find((c) => c.url === '/v0/setup')!.body).toEqual({ token: 'secret', name: 'Ada' });
    const saved = m.calls.find((c) => c.method === 'PATCH')!;
    expect(saved.body).toEqual({ name: 'Books', access: 'public' });
    expect(saved.headers.authorization).toBe('Bearer rbxu_ada_x');
  });

  it('leaves a members-only graph members-only', async () => {
    at('/setup', '#secret');
    const m = open('/setup', { 'POST /v0/setup': () => ({ id: 'ada', name: 'Ada', token: 'rbxu_ada_x' }), 'PATCH /v0/settings': () => ({}) }, { ...CARD, access: 'private', setup: true });
    const graph = await screen.findByLabelText('Name of the graph');
    await userEvent.clear(graph);
    await userEvent.type(graph, 'Acme');
    expect(screen.queryByLabelText('Who can read it')).toBeNull();
    await userEvent.type(screen.getByLabelText('Your name'), 'Ada');
    await userEvent.click(screen.getByRole('button', { name: 'Create graph' }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(m.calls.find((c) => c.url === '/v0/settings')!.body).toEqual({ name: 'Acme' });
  });

  it('is closed once there is an owner', async () => {
    open('/setup', {});
    expect(await screen.findByRole('heading', { name: 'North Beam is already set up' })).toBeTruthy();
  });
});

describe('/settings', () => {
  const owner: ServerCard = { ...CARD, you: { role: 'user', graph_role: 'owner', id: 'ada', name: 'Ada', can_read: true, can: { manage: true } } };
  const person = (id: string, role: string, sign_ins: unknown[] = []) => ({ id, name: id, avatar: null, role, status: 'active', created_at: '', last_seen_at: null, sign_ins });

  it('shows a member their account only', async () => {
    open('/settings/people', { 'GET /v0/me': () => ({ ...person('Cleo', 'member'), sessions: 1, entries: [] }) }, { ...owner, you: { ...owner.you, graph_role: 'member', can: { suggest: true } } });
    expect(await screen.findByLabelText('Your name')).toBeTruthy();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['You', 'Assistants', 'Apps']);
  });

  it('shows who else made a way in, and ends it without leaving this device', async () => {
    const entries = [{ by: { id: 'ada', name: 'Ada' }, how: 'link', at: new Date().toISOString() }, { by: { id: 'admin', name: null }, how: 'token', at: '2026-12-01T00:00:00Z' }];
    let sessions = 2;
    const m = open(
      '/settings',
      {
        'GET /v0/me': () => ({ ...person('Cleo', 'member'), sessions, entries }),
        'POST /v0/auth/sign-out?others=true': () => ((sessions = 1), { ok: true }),
        'POST /v0/me/sign-in-link': () => ({ link: 'https://g.example/join#abc', expires_at: '' }),
      },
      { ...owner, you: { ...owner.you, graph_role: 'member', can: { suggest: true } } },
    );
    expect(await screen.findByText('Ada made a sign-in link that was used')).toBeTruthy();
    expect(screen.getByText('The server’s operator made an access token')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out other devices' }));
    expect(await screen.findByText('Signed in on 1 device')).toBeTruthy();
    expect(m.calls.find((c) => c.method === 'POST')!.url).toBe('/v0/auth/sign-out?others=true');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in on another device' }));
    expect(((await screen.findByLabelText('Link')) as HTMLInputElement).value).toBe('https://g.example/join#abc');
  });

  it('changes a role, and offers a sign-in link only for someone without a provider', async () => {
    const m = open(
      '/settings/people',
      {
        'GET /v0/admin/users': () => [person('ada', 'owner'), person('ben', 'member', [{ provider: 'google', email: 'ben@x.example' }]), person('cleo', 'member')],
        'GET /v0/admin/invites': () => [],
        'GET /v0/settings': () => ({ access: 'private', joining: 'invited', join_domains: [] }),
        'PATCH /v0/admin/users/ben': () => ({ id: 'ben', role: 'steward' }),
      },
      owner,
    );
    await userEvent.click(await screen.findByRole('combobox', { name: 'Role of ben' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Steward' }));
    await waitFor(() => expect(m.calls.at(-1)).toMatchObject({ method: 'PATCH', body: { role: 'steward' } }));
    await userEvent.click(screen.getByRole('button', { name: 'More for ben' }));
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual(['Remove access']);
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'More for cleo' }));
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual(['Make a sign-in link', 'Remove access']);
  });

  it('tells an owner in words who did what, and shows more or one kind of event on request', async () => {
    const [ada, ben] = [{ id: 'ada', name: 'Ada' }, { id: 'ben', name: 'Ben' }];
    const event = (id: number, action: string, more: object = {}) => ({ id, at: new Date().toISOString(), action, actor: ada, target: null, address: '192.0.2.1', detail: {}, ...more });
    const m = open(
      '/settings/security',
      {
        'GET /v0/admin/log': () => ({
          events: [
            event(6, 'token.refused', { actor: null, detail: { times: 39 } }),
            event(5, 'account.changed', { target: ben, detail: { role: ['member', 'editor'] } }),
            event(4, 'account.made', { actor: ben, target: ben, detail: { role: 'member' } }),
            event(3, 'settings.changed', { actor: { id: 'admin', name: null }, detail: { access: ['public', 'private'], name: ['A', 'B'] } }),
            event(2, 'team.exported', { detail: { format: 'json' } }),
          ],
          next: 2,
        }),
        'GET /v0/admin/log?before=2': () => ({ events: [event(1, 'sign_in', { detail: { how: 'google' } })], next: null }),
        'GET /v0/admin/log?action=*': () => ({ events: [event(6, 'token.refused', { actor: null })], next: null }),
      },
      owner,
    );
    const lines = () => [...document.querySelectorAll('.log .grow')].map((x) => x.textContent);
    await waitFor(() => expect(lines()).toHaveLength(5));
    expect(lines()).toEqual([
      'Someone used an access token that does not work · 39 more times that minute',
      'Ada changed Ben from Member to Editor',
      'Ben joined as Member',
      'The server’s operator changed who can read and the name',
      'Ada downloaded everything in the Team space',
    ]);
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    await waitFor(() => expect(lines()[5]).toBe('Ada signed in with Google'));
    await userEvent.click(screen.getByRole('combobox', { name: 'Show' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Refused' }));
    await waitFor(() => expect(m.calls.at(-1)!.url).toBe('/v0/admin/log?action=sign_in.refused%2Ctoken.refused%2Caccess.refused'));
    await waitFor(() => expect(lines()).toEqual(['Someone used an access token that does not work']));
  });
});
