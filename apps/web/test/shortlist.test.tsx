import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createClient, type ServerCard } from '../src/api';
import type { Board, Card, CardPatch, Settings } from '../src/crm/client';
import CrmRoutes from '../src/crm/Pages';
import { saveCard, Stale } from '../src/crm/saveCard';
import { clearCache } from '../src/lib/hooks';
import { HOME, saveServer } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { ListsPage } from '../src/pages/Lists';
import { Toaster } from '../src/ui';
import { PREDICATES, fact, mockFetch, ref } from './fixtures';

type Mocks = Parameters<typeof mockFetch>[0];

const SERVER = {
  rebox: 'v0', name: 'Harbour', description: null, access: 'public', kinds: ['company', 'list', 'person'],
  you: { role: 'user', can_read: true, id: 'ada', name: 'Ada', level: 'editor', local_ids: 'uaaa-', layers: ['user/ada/lists'], can: { team: true, publish: true } },
} as unknown as ServerCard;
const PEBBLE = ref('rbx:company:pebble', 'Pebble Ventures');
const SALT = ref('rbx:company:salt', 'Saltmarsh Capital');
const HIDDEN = ref('local:company:t-hidden', 'Stealth Partners');
const OWN = ref('local:company:uaaa-own', 'My uncle');
const pipeline = {
  id: 'seed', name: 'Seed round', kind: 'company', position: 1, layout: 'list' as const, cards: 3,
  stages: [{ id: 's1', name: 'To contact', color: 'slate' as const, type: 'open' as const }, { id: 's2', name: 'Meeting', color: 'violet' as const, type: 'open' as const }],
};
const settings = (more: Partial<Settings> = {}): Settings => ({
  space: 'team', can_manage: true, currency: 'USD', former_people: [], has_tasks: false, templates: [],
  people: [{ id: 'ada', name: 'Ada Okonkwo', avatar: null }, { id: 'ben', name: 'Ben Lindqvist', avatar: null }],
  fields: [{ id: 'tnote', kind: null, pipeline_id: 'seed', name: 'Team note', type: 'text', position: 0, options: [] }],
  pipelines: [pipeline],
  ...more,
});
const card = (id: string, entity: Card['entity'], more: Partial<Card> = {}): Card => ({
  id, entity, stage_id: 's1', value: null, pipeline_id: 'seed', title: null, owner: 'ada', stage_since: '2026-01-01T00:00:00Z', created_by: 'ada', created_at: '2026-01-01T00:00:00Z', last_touch_at: null, next_task: null, values: {}, revision: `${id}-1`, ...more,
});
const cards = (): Card[] => [
  card('c1', PEBBLE, { values: { tnote: 'Ask Kofi' }, next_task: { id: 't', title: 'Send the deck', due_on: '2030-01-15' } }),
  card('c2', SALT, { owner: 'ben', stage_id: 's2' }),
  card('c3', HIDDEN),
];
const board = (of = cards()): Board => ({ pipeline, stages: [{ id: 's1', count: 2, total: 0 }, { id: 's2', count: 1, total: 0 }], cards: of });
const stale = (now: Card) => new Response(JSON.stringify({ error: 'stale', message: 'This changed since you opened it.', cards: [now] }), { status: 409 });

const LIST = 'local:list:uaaa-mine';
/** Ada's own list: two firms, one with a note, and one entry only she can see. */
const listRoutes: Mocks = {
  'POST /v0/query': () => ({ results: [{ id: LIST, kind: 'list', name: 'Rich friends', reasons: [] }], next: null }),
  [`GET /v0/entities/${encodeURIComponent(LIST)}`]: () => ({ id: LIST, kind: 'list', name: 'Rich friends', merged_from: [], facts: [], incoming: [] }),
  [`GET /v0/entities/${encodeURIComponent(LIST)}/edges*`]: () => ({
    edges: [PEBBLE, SALT, OWN].map((object) => fact({ predicate: 'includes', subject: ref(LIST), object, value: object === PEBBLE ? { note: 'Owes me one' } : null })),
    next: null,
  }),
  'GET /v0/entities?*': () => [PEBBLE, SALT, OWN],
  'POST /v0/me/claims': () => ({ written: 1, minted: 0 }),
};

const Where = () => <output data-testid="url">{useLocation().pathname}</output>;
function open(path: string, routes: Mocks = {}) {
  saveServer({ key: HOME, url: '', token: 'rbxu_ada_x' });
  const m = mockFetch({
    ...routes,
    'GET /v0/server': () => SERVER,
    'GET /v0/predicates': () => PREDICATES,
    ...(routes['GET /v0/crm/team'] ? {} : { 'GET /v0/crm/team': () => settings() }),
    ...(routes['GET /v0/crm/team/pipelines/seed/cards*'] ? {} : { 'GET /v0/crm/team/pipelines/seed/cards*': () => board() }),
  });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/crm/:space/*" element={<CrmRoutes />} />
          <Route path="/lists/:id" element={<ListsPage />} />
          <Route path="*" element={null} />
        </Routes>
        <Where />
        <Toaster />
      </MemoryRouter>
    </ServerProvider>,
  );
  return { sent: (method: string, part: string) => m.calls.filter((c) => c.method === method && c.url.includes(part)).map((c) => c.body as any) };
}

beforeEach(() => clearCache());
afterEach(() => vi.unstubAllGlobals());

const row = async (name: string) => (await screen.findByRole('link', { name })).closest<HTMLElement>('[role=row]')!;

describe('saveCard', () => {
  const crm = (...answers: (Card | Error | null)[]) => {
    const updateCards = vi.fn(async (_ids: string[], _patch: CardPatch, _revisions?: Record<string, string>) => {
      const next = answers.shift();
      if (next instanceof Error) throw next;
      if (next) throw new ApiError(409, { error: 'stale', cards: [next] });
      return { cards: [] };
    });
    return { updateCards };
  };
  const seen = card('c1', PEBBLE, { values: { tnote: 'Old' } });

  it('sends the revision, and none to a server that has none', async () => {
    const a = crm(null);
    await saveCard(a, seen, { owner: 'ben' });
    expect(a.updateCards.mock.calls).toEqual([[['c1'], { owner: 'ben' }, { c1: 'c1-1' }]]);
    const b = crm(null);
    await saveCard(b, { ...seen, revision: undefined }, { owner: 'ben' });
    expect(b.updateCards.mock.calls[0]![2]).toBeUndefined();
  });

  it('goes on when someone changed another part, and stops when it was the same one', async () => {
    const a = crm({ ...seen, owner: 'ben', revision: 'c1-2' }, null);
    await saveCard(a, seen, { values: { tnote: 'New' } });
    expect(a.updateCards.mock.calls.map((c) => c[2])).toEqual([{ c1: 'c1-1' }, { c1: 'c1-2' }]);

    const theirs = { ...seen, values: { tnote: 'Theirs' }, revision: 'c1-2' };
    const b = crm(theirs);
    await expect(saveCard(b, seen, { values: { tnote: 'New' } })).rejects.toMatchObject({ now: theirs });
    expect(b.updateCards).toHaveBeenCalledTimes(1);
  });

  it('knows that the page loaded again under an open editor', async () => {
    const a = crm(null);
    await expect(saveCard(a, { ...seen, values: { tnote: 'Theirs' }, revision: 'c1-2' }, { values: { tnote: 'New' } }, { values: { tnote: 'Old' } })).rejects.toBeInstanceOf(Stale);
    expect(a.updateCards).not.toHaveBeenCalled();
  });

  it('passes on any other failure', async () => {
    await expect(saveCard(crm(new Error('offline')), seen, { owner: null })).rejects.toThrow('offline');
  });
});

describe('the shortlist', () => {
  it('has a row for each entry with its status, assignee, next step and note, and says who sees it', async () => {
    open('/crm/team/p/seed');
    const cells = within(await row('Pebble Ventures'));
    for (const text of ['To contact', 'Ada Okonkwo', /Send the deck/, 'Ask Kofi']) expect(cells.getByText(text)).toBeTruthy();
    expect(screen.getByText('Only your team can see and change this list.')).toBeTruthy();
  });

  const editNote = async (text: string) => {
    const cell = within(await row('Pebble Ventures')).getByText('Ask Kofi').closest<HTMLElement>('[role=gridcell]')!;
    fireEvent.click(cell);
    fireEvent.click(cell);
    const input = await screen.findByLabelText('Team note for Pebble Ventures');
    fireEvent.change(input, { target: { value: text } });
    fireEvent.keyDown(input, { key: 'Enter' });
  };

  it('asks when a teammate changed the same note first, and saves mine only when told to', async () => {
    let held = card('c1', PEBBLE, { values: { tnote: 'Ask Kofi' } });
    const { sent } = open('/crm/team/p/seed', {
      'GET /v0/crm/team/pipelines/seed/cards*': () => board([held]),
      'PATCH /v0/crm/team/cards': (body: any) => {
        if (body.revisions.c1 !== held.revision) return stale(held);
        held = { ...held, values: { ...held.values, ...body.patch.values }, revision: 'c1-3' };
        return { cards: [held] };
      },
    });
    await screen.findByText('Ask Kofi');
    held = { ...held, values: { tnote: 'Ben already asked' }, revision: 'c1-2' };
    await editNote('Ask Kofi on Friday');
    const dialog = within(await screen.findByRole('dialog', { name: 'Pebble Ventures changed while you were editing' }));
    expect(dialog.getByText('Ben already asked')).toBeTruthy();
    expect(dialog.getByText('Ask Kofi on Friday')).toBeTruthy();
    expect(held.values.tnote).toBe('Ben already asked');
    fireEvent.click(dialog.getByRole('button', { name: 'Use mine' }));
    await waitFor(() => expect(held.values.tnote).toBe('Ask Kofi on Friday'));
    expect(sent('PATCH', '/cards').map((b) => b.revisions.c1)).toEqual(['c1-1', 'c1-2']);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps theirs when told to', async () => {
    let held = card('c1', PEBBLE, { values: { tnote: 'Ask Kofi' } });
    const { sent } = open('/crm/team/p/seed', { 'GET /v0/crm/team/pipelines/seed/cards*': () => board([held]), 'PATCH /v0/crm/team/cards': () => stale(held) });
    await screen.findByText('Ask Kofi');
    held = { ...held, values: { tnote: 'Ben already asked' }, revision: 'c1-2' };
    await editNote('Mine');
    fireEvent.click(await screen.findByRole('button', { name: 'Keep theirs' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText('Ben already asked')).toBeTruthy();
    expect(sent('PATCH', '/cards')).toHaveLength(1);
  });
});

describe('taking an entry off', () => {
  const remove = async (restorable?: true) => {
    const user = userEvent.setup();
    let held = cards();
    const page = open('/crm/team/p/seed', {
      'GET /v0/crm/team/pipelines/seed/cards*': () => board(held),
      'POST /v0/crm/team/cards/remove': () => ((held = held.slice(1)), { deleted: 1, restorable }),
      'POST /v0/crm/team/cards/restore': () => ((held = cards()), { restored: 1, already: 0 }),
    });
    await user.click(within(await row('Pebble Ventures')).getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Take off' }));
    await screen.findByText('1 entry taken off Seed round');
    await waitFor(() => expect(screen.queryByText('Ask Kofi')).toBeNull());
    return { ...page, user };
  };

  it('can be undone, and the note is back', async () => {
    const { user, sent } = await remove(true);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Ask Kofi')).toBeTruthy();
    expect(sent('POST', '/cards/restore')).toEqual([{ ids: ['c1'] }]);
  });

  it('offers no undo on a server that cannot', async () => {
    await remove();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });
});

describe('copying', () => {
  it('to a list of my own takes only the chosen public entries, and nothing said about them', async () => {
    const user = userEvent.setup();
    const { sent } = open('/crm/team/p/seed', { ...listRoutes, 'POST /v0/query': () => ({ results: [], next: null }) });
    await row('Pebble Ventures');
    await user.click(screen.getByRole('button', { name: 'Pipeline actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Copy to a list of my own' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Copy to a list of your own' }));
    expect(dialog.queryByText('Stealth Partners')).toBeNull();
    expect(dialog.getByText('1 entry only your team can see will stay here.')).toBeTruthy();
    await user.click(dialog.getByLabelText('Copy Saltmarsh Capital'));
    const go = dialog.getByRole('button', { name: 'Copy 1 entry' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true); // The name is chosen on purpose: it is what a reader of the link sees.
    await user.type(dialog.getByLabelText('List name'), 'For Dana');
    await waitFor(() => expect(go.disabled).toBe(false));
    await user.click(go);
    await waitFor(() => expect(sent('POST', '/v0/me/claims')).toHaveLength(2));
    const written = sent('POST', '/v0/me/claims');
    expect(written.map((b) => b.layer)).toEqual(['user/ada/lists', 'user/ada/lists']);
    expect(written[1].claims.map((c: any) => [c.object.id, c.value])).toEqual([[PEBBLE.id, null]]);
    expect(JSON.stringify(written)).not.toMatch(/Ask Kofi|Seed round|To contact|Stealth|share/);
    expect(sent('POST', 'list-share')).toEqual([]);
  });

  it('to the team leaves my list, its name, my notes and my private entries where they are', async () => {
    const user = userEvent.setup();
    const { sent } = open(`/lists/${encodeURIComponent(LIST)}`, { ...listRoutes, 'POST /v0/crm/team/shortlists': () => ({ pipeline, added: 2 }) });
    await user.click(await screen.findByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Copy to your team' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Copy to your team' }));
    expect(dialog.queryByText('My uncle')).toBeNull();
    expect(dialog.getByText(/1 entry private to you/)).toBeTruthy();
    await user.type(dialog.getByLabelText('Shortlist name'), 'Seed round');
    await user.click(dialog.getByRole('button', { name: 'Copy 2 entries' }));
    await waitFor(() => expect(screen.getByTestId('url').textContent).toBe('/crm/team/p/seed'));
    expect(sent('POST', '/shortlists')).toEqual([{ name: 'Seed round', kind: 'company', entities: [PEBBLE.id, SALT.id] }]);
    expect([...sent('POST', '/v0/me/claims'), ...sent('POST', '/v0/me/forget')]).toEqual([]);
  });

  it('an editor adds to a shortlist that is there, and cannot start one', async () => {
    const user = userEvent.setup();
    const { sent } = open(`/lists/${encodeURIComponent(LIST)}`, {
      ...listRoutes,
      'GET /v0/crm/team': () => settings({ can_manage: false }),
      'POST /v0/crm/team/pipelines/seed/cards/many': () => ({ added: 1, already: 1 }),
    });
    await user.click(await screen.findByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Copy to your team' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Copy to your team' }));
    expect(dialog.queryByLabelText('Shortlist name')).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Copy 2 entries' }));
    await waitFor(() => expect(sent('POST', '/cards/many')).toEqual([{ entities: [PEBBLE.id, SALT.id] }]));
    await act(() => new Promise((r) => setTimeout(r, 30)));
  });
});
