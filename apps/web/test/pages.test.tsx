import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../src/App';
import { createClient, type Fact, type GraphAnswer, type PageBlock, type PageView, type QueryRow, type ServerCard } from '../src/api';
import { promptFor } from '../src/components/AskForView';
import { dayName, graphOf, lanesOf, periods } from '../src/lib/blocks';
import { clearCache } from '../src/lib/hooks';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { PREDICATES, fact, mockFetch, ref } from './fixtures';

const live = vi.hoisted(() => ({ tell: new Set<(changes: unknown[]) => void>(), lost: new Set<() => void>() }));
vi.mock('../src/lib/live', async (original) => {
  const { useEffect } = await import('react');
  return {
    ...(await original<typeof import('../src/lib/live')>()),
    useLive: (fn: (changes: unknown[]) => void, lost: () => void = () => {}) =>
      useEffect(() => {
        live.tell.add(fn);
        live.lost.add(lost);
        return () => {
          live.tell.delete(fn);
          live.lost.delete(lost);
        };
      }),
  };
});

const YOU: ServerCard['you'] = { role: 'user', id: 'ada', name: 'Ada', can_read: true, local_ids: 'u1-', team_ids: 't-', can: { publish: true, suggest: true, team: true }, spaces: ['team', 'me'] };
const quill = ref('rbx:company:quillwork', 'Quillwork');
const odile = ref('rbx:person:odile', 'Odile Fernsby');
const BLOCKS: PageBlock[] = [
  { show: 'number', title: 'How many people?', query: { find: 'person', where: [] } },
  { show: 'chart', title: 'Where do they work?', query: { find: 'person', where: [] }, group: { predicate: 'worked_at' } },
  { show: 'board', title: 'Who works where?', query: { find: 'person', where: [], columns: [{ predicate: 'headline' }] }, group: { predicate: 'worked_at' } },
  { show: 'text', text: 'Only what is **known**.' },
];

function open(over: Partial<PageView> = {}, you = YOU) {
  let page: PageView = { id: 'u1-p', space: 'me', name: 'People', updated_at: new Date().toISOString(), changed_by: { id: 'ada', name: 'Ada' }, via: 'Claude', blocks: BLOCKS, can_undo: true, ...over };
  let people = 3;
  const row = { ...odile, cells: { worked_at: { items: [{ entity: quill, source: 'x' }] }, headline: { items: [{ value: 'CEO', source: 'x' }] } } };
  const m = mockFetch({
    'GET /v0/server': () => ({ rebox: 'v0', name: 'North Beam', description: null, access: 'public', kinds: ['company', 'person', 'view'], you }),
    'GET /v0/predicates': () => PREDICATES,
    'GET /v0/stats': () => ({ entities: { person: 1 }, claims: 1, layers: [], predicates: [], last_seq: 0 }),
    'POST /v0/query': () => ({ results: [{ id: 'local:view:u1-p', kind: 'view', name: null, cells: { view_name: { items: [{ value: page.name }] }, view_kind: { items: [{ value: '@page' }] } } }], next: null }),
    'GET /v0/views/u1-p': () => page,
    'PUT /v0/views/u1-p': (body) => (page = { ...page, ...(body as Partial<PageView>) }),
    'POST /v0/views/u1-p/undo': () => (page = { ...page, name: 'Before' }),
    'DELETE /v0/views/u1-p': () => ({ deleted: 'u1-p' }),
    'POST /v0/views': (body) => (page = { ...page, ...(body as Partial<PageView>), id: 't-new' }),
    'GET /v0/views/t-new': () => page,
    'POST /v0/views/run': (body) => {
      const { show } = (body as { block: PageBlock }).block;
      if (show === 'number') return { count: people, results: [], next: null };
      if (show === 'chart') return { groups: [{ entity: quill, n: 2 }], group_count: 4, ungrouped: 1, results: [], next: null };
      return { results: [row], next: null, count: 1 };
    },
  });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={['/v/u1-p']}>
        <AppRoutes />
      </MemoryRouter>
    </ServerProvider>,
  );
  return { ...m, rename: (name: string) => (page = { ...page, name }), hire: () => people++, sent: (method: string) => m.calls.filter((c) => c.method === method && !/run|query/.test(c.url)) };
}
const main = () => within(screen.getByRole('main'));

beforeEach(() => {
  clearCache();
  localStorage.clear();
});

describe('a view made of blocks', () => {
  it('answers each question, says who made it, and is in the sidebar', async () => {
    const { calls } = open();
    expect(await screen.findByRole('heading', { name: 'People' })).toBeTruthy();
    expect((await main().findByText('3')).parentElement!.textContent).toBe('3 people');
    expect(await main().findByText('3 more not shown · 1 person with none')).toBeTruthy();
    const lane = within(await main().findByRole('region', { name: 'Quillwork' }));
    expect(lane.getByRole('link', { name: /Odile Fernsby/ }).textContent).toContain('CEO');
    expect(main().getByText('known').tagName).toBe('STRONG');
    expect(main().getByText(/by you with Claude/)).toBeTruthy();
    const link = await within(screen.getByRole('navigation', { name: 'Main' })).findByRole('link', { name: 'People' });
    expect([link.getAttribute('href'), link.getAttribute('aria-current')]).toEqual(['/v/u1-p', 'page']);
    expect(calls.find((c) => c.url.endsWith('/run'))!.body).toHaveProperty('tz');
  });

  it('reads again when the graph changes, and when somebody changes it', async () => {
    const it = open();
    await main().findByText('3');
    it.hire();
    it.rename('People we know');
    act(() => live.tell.forEach((fn) => fn([{ subject: 'local:view:u1-p', predicate: 'view_params' }])));
    expect(await screen.findByRole('heading', { name: 'People we know' })).toBeTruthy();
    expect(await main().findByText('4', {}, { timeout: 4000 })).toBeTruthy();
  });

  it('asks its questions again when changes were missed', async () => {
    const it = open();
    await main().findByText('3');
    it.hire();
    act(() => live.lost.forEach((fn) => fn()));
    expect(await main().findByText('4', {}, { timeout: 4000 })).toBeTruthy();
  });

  it('can be changed by hand, and back', async () => {
    const { sent } = open();
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Where do they work?' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Move up' }));
    await waitFor(() => expect((sent('PUT')[0]!.body as PageView).blocks.map((b) => b.show)).toEqual(['chart', 'number', 'board', 'text']));
    await userEvent.click(screen.getByRole('button', { name: 'Undo the last change' }));
    expect(await screen.findByRole('heading', { name: 'Before' })).toBeTruthy();
  });

  it('moves to the team as a new page, and the old one goes', async () => {
    const { sent } = open();
    await userEvent.click(await screen.findByRole('button', { name: 'View actions' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Share with the team' }));
    await waitFor(() => expect(sent('DELETE')).toHaveLength(1));
    expect(sent('POST')[0]!.body).toEqual({ space: 'team', name: 'People', blocks: BLOCKS });
    expect(await main().findByText('Team')).toBeTruthy();
  });

  it('offers no changes to someone who may not make them', async () => {
    open({ space: 'team' }, { ...YOU, can: { suggest: true }, spaces: ['me'] });
    await main().findByText('3');
    for (const name of ['View actions', 'Ask for a change', 'Undo the last change']) expect(screen.queryByRole('button', { name })).toBeNull();
  });
});

it('puts questions into words for an assistant', () => {
  expect(promptFor('North Beam', 'Who is new?\n\n- Where are they?')).toBe('In North Beam on Rebox, make me a view for these questions:\n- Who is new?\n- Where are they?');
  expect(promptFor('North Beam', 'Only this week', { id: 'u1-p', name: 'People' })).toBe('In North Beam on Rebox, change my view "People" (id u1-p):\n- Only this week');
});

describe('answers as they are drawn', () => {
  it('fill the gaps between periods', () => {
    expect(periods([{ from: '2026-02-01', n: 2 }, { from: '2025-12-01', n: 1 }], 'month').map((p) => p.n)).toEqual([1, 0, 2]);
    expect(periods([{ from: '1500-01-01', n: 1 }, { from: '2026-01-01', n: 1 }], 'day')).toHaveLength(2);
  });
  it('put the lanes of a list in its order, and what has none last', () => {
    const row = (id: string, value?: string) => ({ ...ref(`rbx:x:${id}`), reasons: [], cells: value ? { stage: { items: [{ value, source: 'x' }] } } : {} }) as QueryRow;
    const field = { id: 'stage', subject_kinds: ['x'], object_kind: null, cardinality: 'one' as const, meta: { options: ['New', 'Done'] } };
    expect(lanesOf([row('a'), row('b', 'Done'), row('c', 'Done'), row('d', 'New')], { predicate: 'stage' }, field).map((l) => [l.label, l.rows.length])).toEqual([['New', 1], ['Done', 2], ['None', 1]]);
  });
  it('name days as people do', () => {
    const now = new Date(2026, 11, 26, 12);
    expect(['2026-12-26', '2026-12-25', '2026-12-01', '2025-12-01'].map((d) => dayName(d, now))).toEqual(['Today', 'Yesterday', 'Tuesday, Dec 1', 'Dec 1, 2025']);
  });
  it('draw each entry and link once, and know what ties the rest together', () => {
    const people = ['a', 'b', 'c'].map((n) => ref(`rbx:person:${n}`, n));
    const works = (p: (typeof people)[number]): Fact => fact({ predicate: 'worked_at', subject: p, object: quill });
    const answer = { op: 'discover', as_of: '', truncated: false, results: people.map((p) => ({ entity: p, facts: [], context: [works(p), works(p)] })) } as GraphAnswer;
    const { graph, hubs, left } = graphOf(answer);
    expect([graph.nodes.length, graph.links.length, [...hubs], left]).toEqual([4, 3, [quill.id], 0]);
    expect(graph.nodes.every((n) => n.from)).toBe(true);
  });
});
