import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createClient, type Change, type EntityRef, type ServerCard } from '../src/api';
import { NOTHING, absorb, pictureOf } from '../src/lib/activity';
import { clearCache } from '../src/lib/hooks';
import { LiveUpdates, eventReader, follow, paced } from '../src/lib/live';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import LivePage from '../src/pages/Live';
import { SettingsPage } from '../src/pages/Settings';
import { PREDICATES, mockFetch, ref } from './fixtures';

const CARD: ServerCard = {
  rebox: 'v0',
  name: 'Harbor Ventures',
  description: null,
  access: 'private',
  kinds: ['person', 'company'],
  you: { role: 'user', can_read: true, id: 'ines', name: 'Ines', graph_role: 'editor', layers: [], can: { team: true } },
};
let seq = 0;
const change = (subject: string, predicate: string, more: Partial<Change> = {}): Change => ({
  seq: ++seq,
  op: 'insert',
  layer_id: 'public/x',
  subject,
  predicate,
  object_id: null,
  at: new Date(Date.UTC(2026, 11, 26, 0, 0, seq)).toISOString(),
  ...more,
});

/** A stream the test writes to. */
function stream() {
  let out!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (out = c) });
  const send = (event: string, data: object) => out.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  return { response: new Response(body, { headers: { 'content-type': 'text/event-stream' } }), send, end: () => out.close() };
}

beforeEach(() => clearCache());

describe('following the graph', () => {
  afterEach(() => vi.useRealTimers());

  it('reads events that arrive in pieces, and passes over comments', () => {
    const tell = vi.fn();
    const read = eventReader(tell);
    read(': ping\n\nevent: chan');
    read('ges\ndata: {"a":1}\n');
    expect(tell).not.toHaveBeenCalled();
    read('\nid: 3\nevent: ready\ndata: {}\n\n');
    expect(tell.mock.calls.map(([e]) => e)).toEqual([
      { event: 'changes', data: '{"a":1}' },
      { event: 'ready', data: '{}' },
    ]);
  });

  it('goes on from its last cursor after a lost connection, and stops where it is refused', async () => {
    vi.useFakeTimers();
    const [a, b] = [stream(), stream()];
    const live = vi.fn();
    live.mockResolvedValueOnce(a.response).mockRejectedValueOnce(new TypeError('network')).mockResolvedValueOnce(b.response).mockRejectedValue(new ApiError(403, null));
    const told = { changes: vi.fn(), reset: vi.fn(), state: vi.fn() };
    const stop = follow({ live }, told);
    a.send('ready', { cursor: '5.0' });
    a.send('changes', { cursor: '9.0', changes: [change('rbx:person:a', 'name')] });
    await vi.advanceTimersByTimeAsync(10);
    expect(told.changes).toHaveBeenCalledTimes(1);
    a.end();
    await vi.advanceTimersByTimeAsync(5000);
    expect(live.mock.calls.map(([after]) => after)).toEqual([null, '9.0', '9.0']);
    b.send('reset', { cursor: '20.0' });
    await vi.advanceTimersByTimeAsync(10);
    expect(told.reset).toHaveBeenCalledTimes(1);
    // Nothing for 40 seconds: the connection is gone, whatever the socket says.
    await vi.advanceTimersByTimeAsync(45_000);
    expect(live).toHaveBeenLastCalledWith('20.0', expect.anything());
    expect(told.state.mock.calls.at(-1)).toEqual(['off']);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(live).toHaveBeenCalledTimes(4);
    stop();
  });

  it('reads the page again less often while changes keep coming', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const p = paced(fn, 1000, 10_000);
    for (let i = 0; i < 60; i++) {
      p.ask();
      vi.advanceTimersByTime(1000);
    }
    expect(fn.mock.calls.length).toBeGreaterThan(6);
    expect(fn.mock.calls.length).toBeLessThan(15);
    vi.advanceTimersByTime(30_000);
    fn.mockClear();
    p.ask();
    vi.advanceTimersByTime(200);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('what changed, as a picture', () => {
  const A = ref('rbx:person:a', 'Ana');
  const B = ref('rbx:company:b', 'Bolt');
  const refs = (...all: EntityRef[]) => new Map(all.map((e) => [e.id, e]));

  it('grows with links, and loses what is gone', () => {
    let now = absorb(NOTHING, [change(A.id, 'name'), change(A.id, 'works_at', { object_id: B.id })], refs(A, B));
    expect(now.happenings).toMatchObject([{ id: A.id, what: 'added', space: null }]);
    const picture = pictureOf(now);
    expect(picture.nodes.map((n) => [n.id, n.from])).toEqual([[A.id, null], [B.id, A.id]]);
    expect(picture.links).toHaveLength(1);

    now = absorb(now, [change(A.id, 'works_at', { object_id: B.id, op: 'delete' })], refs(A, B));
    expect(pictureOf(now).links).toHaveLength(0);
    now = absorb(now, [change(A.id, 'name', { op: 'delete' })], refs());
    expect(pictureOf(now).nodes.map((n) => n.id)).toEqual([B.id]);
    expect(now.happenings[0]).toMatchObject({ id: A.id, what: 'removed', entity: { name: 'Ana' } });
  });

  it('says a change is private only when all of it is', () => {
    const mine = { layer_id: 'user/ines/x' };
    expect(absorb(NOTHING, [change(A.id, 'headline', mine)], refs(A)).happenings[0]!.space).toBe('me');
    expect(absorb(NOTHING, [change(A.id, 'headline', { layer_id: 'firm/x' })], refs(A)).happenings[0]!.space).toBe('team');
    expect(absorb(NOTHING, [change(A.id, 'headline', mine), change(A.id, 'name')], refs(A)).happenings[0]!.space).toBeNull();
  });
});

function open(path: string, routes: Parameters<typeof mockFetch>[0]) {
  const m = mockFetch({ 'GET /v0/server': () => CARD, 'GET /v0/predicates': () => PREDICATES, ...routes });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={[path]}>
        <LiveUpdates />
        <Routes>
          <Route path="/live" element={<LivePage />} />
          <Route path="/settings/:tab" element={<SettingsPage />} />
        </Routes>
      </MemoryRouter>
    </ServerProvider>,
  );
  return m;
}

describe('/live', () => {
  it('shows a new entry as it is written, with who can see it', async () => {
    const s = stream();
    const [ana, repo] = [ref('rbx:person:a', 'Ana'), ref('local:project:u1-p', 'Rebox')];
    const session = ref('local:session:u1-s', 'Fix the export');
    const all = new Map([ana, repo, session].map((e) => [e.id, e]));
    open('/live', {
      'GET /v0/live': () => s.response,
      'GET /v0/stats': () => ({ entities: {}, claims: 1, layers: [], last_seq: 1 }),
      'GET /v0/changes*': () => ({ changes: [change(ana.id, 'headline')], next: 1 }),
      'GET /v0/entities?*': () => [...all.values()],
      'GET /v0/entities/*': () => ({ ...ana, merged_from: [], facts: [], incoming: [], facts_counts: {}, incoming_counts: {} }),
    });
    const list = await screen.findByRole('region', { name: 'Live' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    const mine = { layer_id: 'user/ines/sessions' };
    act(() => {
      s.send('ready', { cursor: '1.0' });
      s.send('changes', { cursor: '2.0', changes: [change(session.id, 'name', mine), change(session.id, 'worked_on', { ...mine, object_id: repo.id })] });
    });
    const picture = screen.getByRole('group', { name: 'What changed last' });
    expect(await within(picture).findByRole('button', { name: /Fix the export/ })).toBeTruthy();
    expect(within(picture).getByRole('button', { name: /^Rebox/ })).toBeTruthy();
    const row = within(list).getAllByRole('listitem')[0]!;
    expect(row.textContent).toContain('Added');
    expect(row.textContent).toContain('Only me');
    expect(screen.getByRole('status').textContent).toBe('Following');
  });
});

describe('Apps', () => {
  it('makes a key that writes only for its person unless they say otherwise', async () => {
    const sent = vi.fn();
    const user = userEvent.setup();
    open('/settings/apps', {
      'GET /v0/me/apps': () => [],
      'POST /v0/me/apps': (body: unknown) => {
        sent(body);
        return { id: 'a', ...(body as object), created_at: '2026-12-26T00:00:00Z', last_used_at: null, key: 'rbxc_KEY' };
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Connect an app' }));
    expect(((await screen.findByLabelText(/^Source/)) as HTMLInputElement).value).toBe('sessions');
    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'My notes');
    expect((screen.getByRole('radio', { name: /^Only me/ }) as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Make a key' }));
    await waitFor(() => expect(sent).toHaveBeenCalledWith({ name: 'My notes', source: 'my-notes', team: false, reads: 'own' }));
    expect(((await screen.findByLabelText('Command line settings')) as HTMLInputElement).value).toBe(`REBOX_URL=${window.location.origin} REBOX_KEY=rbxc_KEY`);
  });
});
