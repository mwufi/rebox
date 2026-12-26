import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { createClient, type GraphQuestion, type Monitor, type MonitorEvent } from '../src/api';
import { Sidebar } from '../src/frame/Sidebar';
import { clearCache, lookWith } from '../src/lib/hooks';
import { followable, followedBy, unreadText } from '../src/lib/monitors';
import { keepLens } from '../src/lib/see';
import { HOME, saveServer } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import ExplorePage from '../src/pages/Explore';
import InboxPage from '../src/pages/Inbox';
import { Toaster, TooltipProvider } from '../src/ui';
import { PREDICATES, fact, mockFetch, ref } from './fixtures';

const LIST = 'local:list:u1-prospects';
const bay = ref('rbx:company:bay', 'Bay');
const event = (id: string, name: string, more: Partial<MonitorEvent> = {}): MonitorEvent => {
  const entity = ref(`rbx:person:${id}`, name);
  return {
    id,
    event_at: '2024-03-01T00:00:00.000Z',
    noticed_at: '2026-12-26T09:11:52.000Z',
    read: false,
    entity,
    facts: [fact({ predicate: 'worked_at', subject: entity, object: bay, value: { title: 'Engineer' }, valid_to: '2024-03-01T00:00:00.000Z' })],
    ...more,
  };
};
const monitor = (more: Partial<Monitor> = {}): Monitor => ({
  id: 'm1',
  question: { op: 'monitor', network: { list: LIST }, predicate: 'worked_at', event: 'ended', during: { from: '2024-01-01' } },
  list: { ...ref(LIST, 'Prospects') },
  state: 'active',
  answer: 'complete',
  created_at: '2026-12-26T04:40:00.000Z',
  checked_at: '2026-12-26T09:12:30.000Z',
  unread: 0,
  ...more,
});
const refuse = (status: number, message: string) => new Response(JSON.stringify({ error: 'x', message }), { status });

/** A server with what it follows and found; `broken` makes a path fail. */
function server(monitors: Monitor[], events: MonitorEvent[] = [], role = 'user') {
  const state = { monitors, events, page: 50, broken: {} as Record<string, number> };
  const now = (m: Monitor): Monitor => (m.answer === 'unavailable' || m.answer === 'failed' ? m : { ...m, unread: state.events.filter((e) => !e.read).length });
  const fail = (what: string) => (state.broken[what] ? refuse(state.broken[what]!, `${what} refused`) : undefined);
  const one = () => state.monitors[0]!;
  const list = (unread: boolean) => () => {
    const left = state.events.filter((e) => !unread || !e.read);
    return fail('events') ?? { monitor: now(one()), events: left.slice(0, state.page), next: left.length > state.page ? 'more' : null };
  };
  const m = mockFetch({
    'GET /v0/server': () => ({ rebox: 'v0', name: 'Web', kinds: ['person', 'company'], access: 'public', you: { role, id: 'u1', can_read: true, can: { team: true } } }),
    'GET /v0/predicates': () => PREDICATES,
    'POST /v0/graph': (body) => ({ op: (body as GraphQuestion).op, as_of: '2026-12-26T09:12:30.000Z', truncated: false, results: [] }),
    'GET /v0/me/monitors': () => fail('monitors') ?? { monitors: state.monitors.map(now) },
    'POST /v0/me/monitors': (body) => {
      state.monitors.push(monitor({ question: (body as { question: Monitor['question'] }).question, answer: 'waiting', checked_at: null }));
      return now(state.monitors.at(-1)!);
    },
    'PATCH /v0/me/monitors/m1': (body) => {
      state.monitors[0] = { ...one(), state: (body as { paused: boolean }).paused ? 'paused' : 'active' };
      return now(one());
    },
    'DELETE /v0/me/monitors/m1': () => ((state.monitors = []), { deleted: 1 }),
    'GET /v0/me/monitors/m1/events?unread=true&limit=50': list(true),
    'GET /v0/me/monitors/m1/events?limit=50': list(false),
    'GET /v0/me/monitors/m1/events?limit=50&cursor=more': () => ({ monitor: now(one()), events: state.events.slice(state.page), next: null }),
    'POST /v0/me/monitors/m1/read': (body) => {
      const { events: ids, read } = body as { events: string[]; read: boolean };
      const no = fail('read');
      if (no) return no;
      state.events = state.events.map((e) => (ids.includes(e.id) ? { ...e, read } : e));
      return now(one());
    },
  });
  const sent = (method: string, path: string) => m.calls.filter((c) => c.method === method && c.url === path).map((c) => c.body);
  return { state, fetch: m.fetch, calls: m.calls, sent };
}
const show = (s: ReturnType<typeof server>, page: 'inbox' | 'explore' = 'inbox', path = '/inbox') =>
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: s.fetch })}>
      <MemoryRouter initialEntries={[path]}>
        <TooltipProvider>
          <Sidebar onSearch={() => {}} />
          <main>{page === 'inbox' ? <InboxPage /> : <ExplorePage />}</main>
          <Toaster />
        </TooltipProvider>
      </MemoryRouter>
    </ServerProvider>,
  );
const badge = () => screen.queryByRole('link', { name: /^Inbox/ })?.textContent;

beforeEach(() => {
  localStorage.clear();
  lookWith('me');
  clearCache();
});

describe('the inbox', () => {
  it('says when it happened and when Rebox learned of it, and leads to the evidence', async () => {
    show(server([monitor()], [event('ana', 'Ana'), event('ben', 'Ben', { event_at: '2026-12-20T00:00:00.000Z' })]));
    const rows = within(await screen.findByRole('list', { name: 'Changes to Prospects' })).getAllByRole('listitem').filter((r) => r.className === 'inbox-event');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Ended Mar 1, 2024');
    expect(rows[0]!.textContent).toContain('Rebox learned Dec 26, 2026');
    expect(rows[0]!.textContent).toContain('New report of an earlier event');
    expect(rows[1]!.textContent).not.toContain('New report');
    expect(within(rows[0]!).getByRole('button', { name: /^Source:/ })).toBeTruthy();
    expect(screen.getByText(/Worked at, ended · events since Jan 1, 2024 · Checked/)).toBeTruthy();
    expect(badge()).toBe('Inbox2 unread');
  });

  it('is worked by keyboard, moves on to the next change, and takes a dismissal back', async () => {
    const s = server([monitor()], [event('ana', 'Ana'), event('ben', 'Ben')]);
    show(s);
    (await screen.findByRole('button', { name: 'Mark Ana read' })).focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Mark Ben read' })));
    expect(screen.queryByText('Ana')).toBeNull();
    expect(s.sent('POST', '/v0/me/monitors/m1/read')).toEqual([{ events: ['ana'], read: true }]);
    expect(badge()).toBe('Inbox1 unread');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Prospects' })));
    expect(screen.getByText('Nothing unread.')).toBeTruthy();
    expect(badge()).toBe('Inbox');
    await userEvent.click(screen.getAllByRole('button', { name: 'Undo' })[0]!);
    expect(await screen.findByRole('button', { name: 'Mark Ben read' })).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: /All/ }));
    expect(await screen.findByRole('button', { name: 'Mark Ana unread' })).toBeTruthy();
  });

  it('shows what another device dismissed, without a reload', async () => {
    const s = server([monitor()], [event('ana', 'Ana')]);
    show(s);
    await screen.findByText('Ana');
    s.state.events[0]!.read = true;
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(await screen.findByText('Nothing unread.')).toBeTruthy();
    expect(badge()).toBe('Inbox');
  });

  it('marks only what was shown', async () => {
    const s = server([monitor()], [event('ana', 'Ana'), event('ben', 'Ben'), event('cy', 'Cy')]);
    s.state.page = 2;
    show(s);
    await userEvent.click(await screen.findByRole('button', { name: 'Mark these 2 read' }));
    await waitFor(() => expect(s.sent('POST', '/v0/me/monitors/m1/read')).toEqual([{ events: ['ana', 'ben'], read: true }]));
    expect(s.state.events.map((e) => e.read)).toEqual([true, true, false]);
  });

  it('reads later pages in All', async () => {
    const s = server([monitor()], [event('ana', 'Ana'), event('ben', 'Ben'), event('cy', 'Cy')]);
    s.state.page = 2;
    show(s, 'inbox', '/inbox?show=all');
    await screen.findByText('Ben');
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('Cy')).toBeTruthy();
    expect(screen.getByText('Ana')).toBeTruthy();
  });

  it('says that a partial answer may miss some, and offers no way to read them all', async () => {
    const s = server([monitor({ answer: 'partial' })], [event('ana', 'Ana'), event('ben', 'Ben')]);
    show(s);
    await screen.findByText('Ana');
    expect(screen.getByText(/changes may be missing here/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Mark all|Mark these/ })).toBeNull();
    expect(badge()).toBe('Inbox2+ unread');
    expect(s.sent('POST', '/v0/me/monitors/m1/read')).toEqual([]);
  });

  it('a failed read marks nothing and leaves nothing old on the page', async () => {
    const s = server([monitor()], [event('ana', 'Ana')]);
    show(s);
    await screen.findByText('Ana');
    s.state.broken = { events: 500 };
    act(clearCache);
    expect(await screen.findByText(/Could not load these changes. Nothing was marked read/)).toBeTruthy();
    expect(screen.queryByText('Ana')).toBeNull();
    s.state.broken = { read: 500 };
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Mark Ana read' }));
    expect(await screen.findAllByText('Read refused.')).not.toHaveLength(0);
    expect(screen.getByText('Ana')).toBeTruthy();
    expect(badge()).toBe('Inbox1 unread');
  });

  it('forgets names, counts and evidence once the account or the list is out of reach', async () => {
    const s = server([monitor()], [event('ana', 'Ana')]);
    show(s);
    await screen.findByText('Ana');
    s.state.monitors = [monitor({ answer: 'unavailable', list: null, unread: null })];
    act(clearCache);
    expect(await screen.findByText('A list you can no longer see')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Ana|Prospects|Bay/);
    expect(badge()).toBe('Inbox');
    expect(screen.getByRole('button', { name: 'Stop following this list' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Pause/ })).toBeNull();
    s.state.monitors = [monitor()];
    act(clearCache);
    await screen.findByText('Ana');
    s.state.broken = { monitors: 401, events: 401 };
    act(clearCache);
    expect(await screen.findByText('Could not load your inbox')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Ana|Prospects|Bay/);
    expect(badge()).toBe('Inbox');
  });

  it.each([
    ['waiting', /first check has not finished/],
    ['failed', /last check did not finish/],
  ] as const)('does not call it empty while the answer is %s', async (answer, says) => {
    show(server([monitor({ answer, unread: null })]));
    expect(await screen.findByText(says)).toBeTruthy();
    expect(screen.queryByText('Nothing unread.')).toBeNull();
  });

  it('pauses, goes on, and stops after asking', async () => {
    const s = server([monitor()]);
    show(s);
    await userEvent.click(await screen.findByRole('button', { name: 'Pause Prospects' }));
    expect(await screen.findByText(/during the pause show up after you resume/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Resume Prospects' }));
    await screen.findByRole('button', { name: 'Pause Prospects' });
    await userEvent.click(screen.getByRole('button', { name: 'Stop following Prospects' }));
    const dialog = await screen.findByRole('dialog');
    expect(s.sent('DELETE', '/v0/me/monitors/m1')).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stop following' }));
    expect(await screen.findByText('Follow a list')).toBeTruthy();
  });

  it('is out of sight in Team mode, and for visitors', async () => {
    saveServer({ key: HOME, url: '', token: 't' });
    keepLens(HOME, 'team', true);
    const s = server([monitor()], [event('ana', 'Ana')]);
    const team = show({ ...s, fetch: (async (url: string, init: RequestInit) => {
      const res = await s.fetch(url, init);
      if (!String(url).endsWith('/v0/server')) return res;
      const card = await res.json();
      return new Response(JSON.stringify({ ...card, you: { ...card.you, seeing: 'team' } }));
    }) as typeof fetch });
    expect(await screen.findByText('Your inbox is only in your own view')).toBeTruthy();
    expect(badge()).toBeUndefined();
    expect(s.calls.some((c) => c.url.startsWith('/v0/me/monitors'))).toBe(false);
    team.unmount();
    localStorage.clear();
    const visitor = server([], [], 'anonymous');
    show(visitor);
    expect(await screen.findByText('Sign in to follow lists')).toBeTruthy();
    expect(visitor.calls.some((c) => c.url.startsWith('/v0/me/monitors'))).toBe(false);
  });

  it('is not offered by a server from before there was one', async () => {
    const s = server([]);
    s.state.broken = { monitors: 404 };
    show(s);
    expect(await screen.findByText('This graph cannot follow lists yet')).toBeTruthy();
    expect(badge()).toBeUndefined();
  });
});

describe('following from Explore', () => {
  it('tells a page from a subscription, and starts one with a fixed date', async () => {
    const s = server([]);
    show(s, 'explore', `/explore?op=monitor&list=${LIST}`);
    expect(await screen.findByText('On this page only')).toBeTruthy();
    expect(s.sent('POST', '/v0/me/monitors')).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Follow in inbox' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/ended on or after/), { target: { value: '2024-01-01' } });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Follow' }));
    expect(await screen.findByText('Following in your inbox')).toBeTruthy();
    expect(screen.getByText(/events since Jan 1, 2024/)).toBeTruthy();
    expect(s.sent('POST', '/v0/me/monitors')).toEqual([
      { question: { op: 'monitor', network: { list: LIST }, predicate: 'worked_at', event: 'ended', during: { from: '2024-01-01' } } },
    ]);
  });

  it('says what cannot be followed', async () => {
    show(server([]), 'explore', '/explore?op=monitor&from=rbx:person:ana');
    expect(await screen.findByText(/watch a saved list/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Follow in inbox' })).toBeNull();
  });
});

it('follows only what the server can', () => {
  const q = { op: 'monitor', network: { list: LIST }, predicate: 'worked_at', event: 'ended' } as const;
  expect(followable({ ...q, event: 'updated' })).toHaveProperty('why');
  expect(followable({ ...q, during: { to: 'today' } })).toHaveProperty('why');
  expect(followable({ ...q, during: { from: 'today-7d', to: '2026-01-31' } })).toMatchObject({ from: expect.stringMatching(/^\d{4}-\d\d-\d\d$/), to: '2026-01-31' });
  const early = monitor({ id: 'early', question: { ...q, during: { from: '2020-01-01' } } });
  expect(followedBy({ ...q, during: { from: '2024-01-01' } }, [early, monitor()])?.id).toBe('m1');
  expect(followedBy({ ...q, event: 'started' }, [early])).toBeUndefined();
  expect(unreadText([monitor({ unread: null }), monitor({ unread: 2 })])).toBe('2');
});
