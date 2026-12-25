import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient, type Query, type ServerCard } from '../src/api';
import { AddToWorkspace, CrmEntryPanel, CrmNav } from '../src/crm';
import type { Board, Card, EntryPanel, Field, FieldType, Settings } from '../src/crm/client';
import CrmRoutes from '../src/crm/Pages';
import { clearCache } from '../src/lib/hooks';
import { clearTableCache } from '../src/lib/kindTable';
import { HOME, saveServer } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { GraphImportPage } from '../src/pages/Import';
import { TablePage, forgetPicked } from '../src/pages/Table';
import { Toaster } from '../src/ui';
import { PREDICATES, mockFetch, ref } from './fixtures';

type Mocks = Parameters<typeof mockFetch>[0];
type Role = 'editor' | 'member' | 'visitor';

const cardFor = (role: Role): ServerCard =>
  ({
    rebox: 'v0', name: 'Harbour', description: null, access: 'public', kinds: ['company', 'person'],
    you: role === 'visitor' ? { role: 'public', can_read: true } : { role: 'user', can_read: true, id: 'ada', name: 'Ada', level: role, can: { team: role === 'editor', publish: role !== 'visitor' } },
  }) as unknown as ServerCard;

const QUILL = ref('rbx:company:quillwork', 'Quillwork');
const MOSS = ref('rbx:company:mossgate', 'Mossgate');
const settings = (space: 'team' | 'me', more: Partial<Settings> = {}): Settings => ({
  space, can_manage: true, currency: 'USD', former_people: [],
  people: [{ id: 'ada', name: 'Ada Okonkwo', avatar: null }, { id: 'ben', name: 'Ben Lindqvist', avatar: null }],
  fields: [{ id: 'sector', kind: 'company', pipeline_id: null, name: 'Sector', type: 'select', position: 1, options: [{ id: 'bio', label: 'Bio', color: 'teal' }] }],
  pipelines: [{
    id: 'deals', name: 'Deals', kind: 'company', position: 1, cards: 2,
    stages: [{ id: 's1', name: 'Sourced', color: 'slate', type: 'open' }, { id: 's2', name: 'Met', color: 'blue', type: 'open' }],
  }],
  has_tasks: false,
  templates: [{ id: 'deal-flow', name: 'Deal flow', description: 'Companies you may invest in.' }],
  ...more,
});
const EMPTY = settings('me', { fields: [], pipelines: [], people: [{ id: 'ada', name: 'Ada Okonkwo', avatar: null }] });
const card = (id: string, entity: Card['entity'], stage_id: string, value: number | null): Card => ({
  id, entity, stage_id, value, pipeline_id: 'deals', title: null, owner: 'ada', stage_since: '2026-01-01T00:00:00Z', created_by: 'ada', created_at: '2026-01-01T00:00:00Z', last_touch_at: null, next_task: null, values: {},
});
const board = (): Board => ({
  pipeline: settings('team').pipelines[0]!,
  stages: [{ id: 's1', count: 1, total: 1_500_000 }, { id: 's2', count: 1, total: 12_000_000 }],
  cards: [card('c1', QUILL, 's1', 1_500_000), card('c2', MOSS, 's2', 12_000_000)],
});
const panel = (more: Partial<EntryPanel> = {}): EntryPanel => ({
  id: QUILL.id, in_space: true, owner: 'ada', added_by: 'ada', added_at: '2026-01-01T00:00:00Z', last_touch: null, values: {}, cards: [], notes: [], tasks: [], known_by: [], ...more,
});
const NOTE = { id: 'n1', type: 'note' as const, body: 'Team only: price is soft', happened_at: '2026-01-02T00:00:00Z', author: 'ben', entries: [QUILL], created_at: '2026-01-02T00:00:00Z', updated_at: '2026-01-02T00:00:00Z' };

const Where = () => {
  const l = useLocation();
  return <output data-testid="url">{l.pathname + l.search}</output>;
};
const url = () => screen.getByTestId('url').textContent!;

function open(path: string, routes: Mocks = {}, role: Role = 'editor') {
  saveServer({ key: HOME, url: '', token: 'rbxu_ada_x' });
  const m = mockFetch({
    'GET /v0/server': () => cardFor(role),
    'GET /v0/predicates': () => PREDICATES,
    'GET /v0/crm/team': () => settings('team'),
    'GET /v0/crm/me': () => EMPTY,
    'GET /v0/crm/team/pipelines/deals/cards*': board,
    ...routes,
  });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={[path]}>
        <nav aria-label="Main">
          <CrmNav />
        </nav>
        <Routes>
          <Route path="/crm/:space/*" element={<CrmRoutes />} />
          <Route path="/t/:kind" element={<TablePage />} />
          <Route path="/import" element={<GraphImportPage />} />
          <Route
            path="/entry"
            element={
              <>
                <AddToWorkspace entity={QUILL} />
                <CrmEntryPanel entity={QUILL} />
              </>
            }
          />
          <Route path="*" element={null} />
        </Routes>
        <Where />
        <Toaster />
      </MemoryRouter>
    </ServerProvider>,
  );
  const sent = (method: string, part: string) => m.calls.filter((c) => c.method === method && c.url.includes(part)).map((c) => c.body);
  return { calls: m.calls, sent };
}

beforeEach(() => {
  clearCache();
  clearTableCache();
  forgetPicked();
});
afterEach(() => vi.unstubAllGlobals());

const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));

describe('who sees which space', () => {
  it('an editor has the team and their own', async () => {
    open('/');
    const nav = screen.getByRole('navigation');
    expect(await within(nav).findByRole('link', { name: /Deals/ })).toBeTruthy();
    expect(within(nav).getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(['Team']);
    expect(within(nav).queryByRole('link', { name: /Start/ })).toBeNull();
  });

  it('the sidebar shows a space once it is used, and until then one way to start', async () => {
    const none = { fields: [], pipelines: [] };
    const links = async (team: Partial<Settings>, me: Partial<Settings> = {}) => {
      open('/', { 'GET /v0/crm/team': () => settings('team', { ...none, ...team }), 'GET /v0/crm/me': () => ({ ...EMPTY, ...me }) });
      await settle();
      const found = screen.queryAllByRole('link').map((l) => `${l.textContent} ${l.getAttribute('href')}`);
      cleanup();
      clearCache();
      return found;
    };
    expect(await links({})).toEqual(['Start a pipeline /crm/team']);
    // Only a steward starts one for the team.
    expect(await links({ can_manage: false })).toEqual(['Start a pipeline /crm/me']);
    expect(await links({ can_manage: false }, { has_tasks: true })).toEqual(['Start a pipeline /crm/me', 'Tasks /crm/me/tasks', 'Fields and data /crm/me/settings']);
    expect(await links({}, { has_tasks: true })).toContain('Start a team pipeline /crm/team');
  });

  it('a member has only their own, and nothing is asked about the team', async () => {
    const t = open('/crm/team/p/deals', {}, 'member');
    expect(await screen.findByText('This is for the team')).toBeTruthy();
    expect((await screen.findByRole('link', { name: 'Start a pipeline' })).getAttribute('href')).toBe('/crm/me');
    expect(screen.queryByRole('group', { name: 'Team' })).toBeNull();
    expect(t.calls.filter((c) => c.url.includes('/crm/team'))).toEqual([]);
  });

  it('a team filter in a link tells an outsider what it is', async () => {
    open('/t/company?w=crm~team~tracked~is', { 'POST /v0/query': () => ({ results: [], next: null }) }, 'member');
    expect(await screen.findByRole('button', { name: 'Team only' })).toBeTruthy();
  });

  it('a visitor has neither, on any page', async () => {
    const t = open('/entry', {}, 'visitor');
    await settle();
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add to' })).toBeNull();
    expect(t.calls.filter((c) => c.url.includes('/crm/'))).toEqual([]);
  });
});

describe('the board', () => {
  const stage = (name: string) => screen.getByRole('region', { name });

  it('shows each stage with its cards and what they add up to', async () => {
    open('/crm/team/p/deals');
    await screen.findByRole('button', { name: /Quillwork/ });
    expect(within(stage('Sourced')).getByRole('button', { name: /Quillwork/ })).toBeTruthy();
    expect(within(stage('Met')).getAllByText('$12M')).toHaveLength(2);
  });

  it('shows one owner’s cards, also of someone who has left', async () => {
    const team = () => settings('team', { former_people: [{ id: 'cy', name: 'Cy Moreau', avatar: null }] });
    const t = open('/crm/team/p/deals', { 'GET /v0/crm/team': team });
    await userEvent.click(await screen.findByRole('combobox', { name: 'Whose cards' }));
    const names = (await screen.findAllByRole('option')).map((o) => o.textContent);
    expect(names).toEqual(['Everyone’s', 'Mine', 'Ben Lindqvist', 'Cy Moreau']);
    await userEvent.click(screen.getByRole('option', { name: 'Cy Moreau' }));
    await waitFor(() => expect(url()).toBe('/crm/team/p/deals?owner=cy'));
    await waitFor(() => expect(t.calls.some((c) => c.url.includes('/pipelines/deals/cards?owner=cy'))).toBe(true));
  });

  it('moves a dropped card at once, and puts it back when the server refuses', async () => {
    const t = open('/crm/team/p/deals', {
      'PATCH /v0/crm/team/cards': () => new Response(JSON.stringify({ error: 'gone', message: 'That stage is gone' }), { status: 409 }),
    });
    const tile = await screen.findByRole('button', { name: /Quillwork/ });
    const dataTransfer = { setData: () => {}, effectAllowed: '' };
    fireEvent.dragStart(tile, { dataTransfer });
    fireEvent.dragOver(stage('Met'), { dataTransfer, clientY: 1 });
    fireEvent.drop(stage('Met'), { dataTransfer });
    expect(within(stage('Met')).getByRole('button', { name: /Quillwork/ })).toBeTruthy();
    expect(t.sent('PATCH', '/cards')).toEqual([{ ids: ['c1'], patch: { stage: 's2', before: null } }]);
    expect((await screen.findAllByText('That stage is gone')).length).toBeGreaterThan(0);
    await waitFor(() => expect(within(stage('Sourced')).getByRole('button', { name: /Quillwork/ })).toBeTruthy());
  });

  it('says when something is on the pipeline already, however it was found', async () => {
    const user = userEvent.setup();
    const t = open('/crm/team/p/deals', {
      'GET /v0/search?q=Quill&*': () => [QUILL],
      'GET /v0/search*': () => [],
      'POST /v0/crm/team/entries': () => ({ id: QUILL.id, created: false, added: false }),
      'GET /v0/crm/team/entries/*': () => panel({ cards: [card('c1', QUILL, 's2', null)] }),
    });
    await user.click(await screen.findByRole('button', { name: 'Add to Sourced' }));
    await user.type(screen.getByRole('combobox', { name: 'Find or add a company' }), 'Quill{Enter}');
    expect(await screen.findByText('Already on Deals, in Met')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add another' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Change' }));
    await user.type(screen.getByRole('combobox', { name: 'Find or add a company' }), 'quillwork.example{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Add' }));
    await user.click(await screen.findByRole('link', { name: 'Open its card' }));
    expect(url()).toBe('/crm/team/p/deals?card=c1');
    expect(t.sent('POST', '/pipelines/deals/cards')).toEqual([]);
  });

  it('adds something new by its web address, with a value, a note and nothing left behind', async () => {
    const user = userEvent.setup();
    const t = open('/crm/team/p/deals', {
      'GET /v0/search*': () => [],
      'POST /v0/crm/team/entries': () => ({ id: 'local:company:t-1', created: true, added: true }),
      'POST /v0/crm/team/pipelines/deals/cards': () => card('c3', ref('local:company:t-1', 'Orchardsys'), 's2', 2_500_000),
      'POST /v0/crm/team/notes': () => NOTE,
      'GET /v0/crm/team/entries/*': () => panel({ id: 'local:company:t-1' }),
    });
    await user.click(await screen.findByRole('button', { name: 'Add to Met' }));
    // Enter at once: it waits for the search instead of being lost.
    await user.type(screen.getByRole('combobox', { name: 'Find or add a company' }), 'orchardsys.example{Enter}');
    await user.type(await screen.findByLabelText('Value'), '2.5m');
    await user.type(screen.getByLabelText('Note'), 'Intro from Ruth');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Orchardsys added to Deals')).toBeTruthy();
    expect(t.sent('POST', '/entries')).toEqual([{ kind: 'company', keys: { domain: 'orchardsys.example' } }]);
    expect(t.sent('POST', '/pipelines/deals/cards')).toEqual([{ entity: 'local:company:t-1', stage: 's2', owner: 'ada', value: 2_500_000 }]);
    expect(t.sent('POST', '/notes')).toEqual([{ body: 'Intro from Ruth', entries: ['local:company:t-1'] }]);
    await waitFor(() => expect(url()).toContain('card=c3'));
  });
});

describe('an entry on its page', () => {
  it('shows what the team keeps, and says who can see it', async () => {
    open('/entry', { 'GET /v0/crm/team/entries/*': () => panel({ notes: [NOTE] }), 'GET /v0/crm/me/entries/*': () => panel({ in_space: false, owner: null }) });
    expect(await screen.findByText('Team only: price is soft')).toBeTruthy();
    expect(screen.getByText('Only your team sees this')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Only me' }));
    expect(await screen.findByText('You keep nothing private about this yet.')).toBeTruthy();
    expect(screen.queryByText('Team only: price is soft')).toBeNull();
  });

  const field = (id: string, name: string, type: FieldType, more: Partial<Field> = {}): Field => ({ id, kind: 'company', pipeline_id: null, name, type, options: [], position: 1, ...more });
  const withFields = (fields: Field[], more: Partial<EntryPanel> = {}): Mocks => ({
    'GET /v0/crm/team': () => settings('team', { fields }),
    'GET /v0/crm/team/entries/*': () => panel(more),
    'GET /v0/crm/me/entries/*': () => panel({ in_space: false, owner: null }),
    'PATCH /v0/crm/team/entries/*': () => panel(more),
  });

  it('shows and changes a rating, a percentage and an email address', async () => {
    const user = userEvent.setup();
    const t = open('/entry', withFields([field('r', 'Conviction', 'rating'), field('p', 'Ownership', 'percent'), field('e', 'Mail', 'email')], { values: { r: 3, p: 12.5, e: 'ir@quill.example' } }));
    await user.click(within(await screen.findByRole('group', { name: 'Conviction' })).getByRole('button', { name: '5 of 5' }));
    expect(screen.getByRole('link', { name: 'Open Mail' }).getAttribute('href')).toBe('mailto:ir@quill.example');
    await user.click(screen.getByRole('button', { name: 'Ownership: 12.5' }));
    await user.clear(screen.getByRole('textbox', { name: 'Ownership' }));
    await user.type(screen.getByRole('textbox', { name: 'Ownership' }), '15%{Enter}');
    expect(t.sent('PATCH', '/entries/')).toEqual([{ values: { r: 5 } }, { values: { p: 15 } }]);
  });

  it('keeps several entries in a field, and adds one the graph does not have', async () => {
    const user = userEvent.setup();
    const ruth = ref('rbx:person:ruth', 'Ruth Amsel');
    const t = open('/entry', {
      ...withFields([field('a', 'Advisers', 'entries', { target_kind: 'person', inverse_name: 'Advises' })], { values: { a: [ruth.id] } }),
      'GET /v0/entities?*': () => [ruth],
      'GET /v0/search*': () => [],
      'POST /v0/crm/team/entries': () => ({ id: 'local:person:t-1', created: true, added: true }),
    });
    expect(await screen.findByRole('link', { name: /Ruth Amsel/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Advisers: change' }));
    await user.type(screen.getByRole('textbox', { name: 'Advisers' }), 'Bo Li');
    await user.click(await screen.findByRole('option', { name: /Add “Bo Li”/ }));
    await waitFor(() => expect(t.sent('PATCH', '/entries/')).toEqual([{ values: { a: [ruth.id, 'local:person:t-1'] } }]));
    expect(t.calls.find((c) => c.url.includes('/v0/search'))!.url).toContain('kind=person');
    expect(t.sent('POST', '/entries')).toEqual([{ kind: 'person', name: 'Bo Li' }]);
  });

  it('shows the other side of a field, and changes only what was changed there', async () => {
    const user = userEvent.setup();
    const t = open('/entry', withFields(
      [field('s', 'Spun out of', 'entry', { target_kind: 'company', inverse_name: 'Spin-outs' }), field('d', 'Introduced', 'entry', { kind: null, pipeline_id: 'deals', inverse_name: 'Deals introduced' }), field('h', 'Hidden', 'entry', { inverse_name: 'Never used' })],
      { linked: { s: [{ entity: MOSS, card: null }], d: [{ entity: MOSS, card: 'c2' }] } },
    ));
    await screen.findByText('Spin-outs');
    expect(screen.queryByText('Never used')).toBeNull();
    expect(screen.getAllByRole('link', { name: /Mossgate/ }).map((a) => a.getAttribute('href'))).toEqual([`/e/${encodeURIComponent(MOSS.id)}`, '/crm/team/p/deals?card=c2']);
    await user.click(screen.getByRole('button', { name: 'Spin-outs: change' }));
    await user.click(await screen.findByRole('option', { name: /Mossgate/ }));
    expect(t.sent('PATCH', '/entries/')).toEqual([{ linked: { s: { add: [], remove: [MOSS.id] } } }]);
  });
});

describe('team columns on a table', () => {
  const rows = () => ({
    results: [{ ...QUILL, reasons: [], cells: { 'crm:owner': { items: [{ value: 'ben' }] }, 'crm:pipelines': { items: [{ value: { pipeline: 'deals', stage: 's2' } }] } } }],
    next: null, count: 1,
  });

  it('asks for them, reads them, and filters by them in words', async () => {
    const t = open('/t/company?w=crm~team~pipelines~not~deals&cols=crm:pipelines,crm:owner', { 'POST /v0/query': rows });
    expect(await screen.findByRole('button', { name: 'Not on Deals' })).toBeTruthy();
    const row = (await screen.findByRole('link', { name: 'Quillwork' })).closest('[role=row]') as HTMLElement;
    expect(within(row).getByText('Met')).toBeTruthy();
    expect(within(row).getByText('Ben Lindqvist')).toBeTruthy();
    const q = t.sent('POST', '/v0/query').at(-1) as Query;
    expect(q.where).toEqual([{ crm: { space: 'team', pipeline: 'deals', not: true } }]);
    expect(q.columns).toContainEqual({ crm: 'owner', space: 'team' });
  });

  it('puts ticked rows on a pipeline', async () => {
    const user = userEvent.setup();
    const t = open('/t/company', { 'POST /v0/query': rows, 'POST /v0/crm/team/pipelines/deals/cards/many': () => ({ added: 1, already: 0 }) });
    await user.click(await screen.findByRole('checkbox', { name: /Quillwork/ }));
    await user.click(screen.getByRole('button', { name: 'Add to' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Deals' }));
    expect(await screen.findByText('1 entry added to Deals')).toBeTruthy();
    expect(t.sent('POST', '/cards/many')).toEqual([{ entities: [QUILL.id] }]);
  });

  it('a member is never asked to look at the team side', async () => {
    const t = open('/t/company', { 'POST /v0/query': () => ({ results: [{ ...QUILL, reasons: [] }], next: null, count: 1 }) }, 'member');
    await screen.findByRole('link', { name: 'Quillwork' });
    expect(JSON.stringify(t.calls)).not.toMatch(/"space":"team"|crm\/team/);
  });
});

describe('importing a CSV', () => {
  const text = 'Company,Stage,Lunch\nBolt,Met,soup\nQuillwork,Sourced,\n';
  // jsdom's File cannot be read.
  const file = Object.assign(new File([text], 'deals.csv', { type: 'text/csv' }), { text: () => Promise.resolve(text) });
  const importing = (more: Mocks = {}) =>
    open('/crm/team/import?pipeline=deals', {
      'POST /v0/crm/team/imports/preview': () => ({
        rows: [
          { key: 'a', name: 'Bolt', action: 'create', match: null, others: [], problems: [] },
          { key: 'b', name: 'Quillwork', action: 'create', match: null, others: [QUILL], problems: [] },
        ],
      }),
      'POST /v0/crm/team/imports': () => ({ id: 'i1' }),
      'POST /v0/crm/team/imports/i1/rows': () => ({ created: 1, updated: 1, skipped: 0, problems: [] }),
      'POST /v0/crm/team/imports/i1/finish': () => ({ id: 'i1' }),
      'POST /v0/crm/team/imports/i1/undo': () => ({ id: 'i1', kept: 0 }),
      ...more,
    });
  const check = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.upload(await screen.findByLabelText('CSV file'), file);
    await user.click(await screen.findByRole('button', { name: 'Check it' }));
    return screen.findByRole('button', { name: 'Import 2 rows' });
  };

  it('guesses the columns, writes nothing until asked, and can be undone', async () => {
    const user = userEvent.setup();
    const t = importing();
    const go = await check(user);
    expect(t.sent('POST', '/preview')).toEqual([expect.objectContaining({ kind: 'company', pipeline_id: 'deals', mapping: [{ to: 'name' }, { to: 'stage' }], rows: [['Bolt', 'Met'], ['Quillwork', 'Sourced']] })]);
    expect(t.calls.some((c) => c.url.endsWith('/imports') && c.method === 'POST')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Yes to all with one match' }));
    await user.click(go);
    expect(await screen.findByText(/1 new company, 1 matched to one already here/)).toBeTruthy();
    expect(t.sent('POST', '/i1/rows')).toEqual([expect.objectContaining({ offset: 0, decisions: { 1: QUILL.id } })]);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Everything this import added is out again.')).toBeTruthy();
  });

  it('goes on from where it stopped', async () => {
    const user = userEvent.setup();
    let fail = true;
    const t = importing({
      'POST /v0/crm/team/imports/i1/rows': () => (fail ? new Response(JSON.stringify({ error: 'internal', message: 'The server is busy' }), { status: 500 }) : { created: 2, updated: 0, skipped: 0, problems: [] }),
    });
    await user.click(await check(user));
    expect(await screen.findByText(/stopped at row 2/)).toBeTruthy();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Go on' }));
    expect(await screen.findByText(/^2 new companies/)).toBeTruthy();
    expect(t.sent('POST', '/i1/finish')).toHaveLength(1);
  });
});

describe('importing into the graph itself', () => {
  const text = 'Company,Website\nBolt,bolt.example\n';
  const file = Object.assign(new File([text], 'list.csv', { type: 'text/csv' }), { text: () => Promise.resolve(text) });

  it('says who will see it, makes one import of it, and takes it back with one undo', async () => {
    const user = userEvent.setup();
    let id = '';
    const t = open('/import?kind=company', {
      'POST /v0/imports/preview': () => ({ rows: [{ key: 'a', name: 'Bolt', action: 'create', match: null, others: [], adds: [{ kind: 'person', name: 'Ann' }, { kind: 'person', name: 'ann' }], problems: [] }] }),
      'POST /v0/imports/*': () => ({ created: 1, updated: 0, skipped: 0, problems: [] }),
      'POST /v0/edits/*': () => ({ action: 'x', kept: 2 }),
    });
    expect(await screen.findByText(/Everyone who can read this graph/)).toBeTruthy();
    await user.upload(screen.getByLabelText('CSV file'), file);
    await user.click(await screen.findByRole('button', { name: 'Check it' }));
    const go = await screen.findByRole('button', { name: 'Import 1 row' });
    expect(screen.getByText(/Everyone who can read this graph/)).toBeTruthy();
    expect(screen.getByText('new person')).toBeTruthy();
    await user.click(go);
    expect(await screen.findByText(/1 new company/)).toBeTruthy();
    id = /imports\/(import-[a-z0-9]{24})\/rows/.exec(t.calls.find((c) => c.url.endsWith('/rows'))!.url)![1]!;
    expect(t.sent('POST', '/rows')).toEqual([expect.objectContaining({ kind: 'company', offset: 0, rows: [['Bolt', 'bolt.example']] })]);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(/2 facts stayed, because someone has worked on those entries since/)).toBeTruthy();
    expect(t.sent('POST', `/v0/edits/${id}/undo`)).toHaveLength(1);
  });

  it('leaves out names that were taken down before, until told that they are somebody else', async () => {
    const user = userEvent.setup();
    const t = open('/import?kind=company', {
      'POST /v0/imports/preview': (body: unknown) => {
        const on = (body as { options: { taken_down?: boolean } }).options.taken_down === true;
        return { rows: [{ key: 'a', name: on ? 'Bolt' : null, action: on ? 'create' : 'skip', match: null, others: [], adds: [], taken_down: [{ kind: 'company', name: 'Bolt' }], problems: [] }] };
      },
      'POST /v0/imports/*': () => ({ created: 1, updated: 0, skipped: 0, problems: [] }),
    });
    await user.upload(await screen.findByLabelText('CSV file'), file);
    await user.click(await screen.findByRole('button', { name: 'Check it' }));
    expect(await screen.findByText('Bolt was taken down before')).toBeTruthy();
    expect(screen.getByText('row left out')).toBeTruthy();
    await user.click(screen.getByRole('checkbox', { name: 'Add it anyway' }));
    await user.click(await screen.findByRole('button', { name: 'Import 1 row' }));
    await waitFor(() => expect(t.sent('POST', '/rows')).toEqual([expect.objectContaining({ options: expect.objectContaining({ taken_down: true }) })]));
  });

  it('is offered in a table only to editors, not to a member who may publish', async () => {
    const user = userEvent.setup();
    open('/t/company', { 'POST /v0/query': () => ({ results: [], next_cursor: null }) }, 'member');
    await user.click(await screen.findByRole('button', { name: 'More' }));
    expect(await screen.findByRole('menuitem', { name: 'Export CSV' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Import CSV' })).toBeNull();
    cleanup();
    open('/t/company', { 'POST /v0/query': () => ({ results: [], next_cursor: null }) });
    await user.click(await screen.findByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Import CSV' }));
    expect(url()).toBe('/import?kind=company');
  });
});

describe('fields and data', () => {
  it('closes the question once an import is undone', async () => {
    const user = userEvent.setup();
    open('/crm/team/settings', {
      'GET /v0/crm/team/imports': () => ({ imports: [{ id: 'i1', kind: 'company', pipeline_id: null, filename: 'deals.csv', status: 'done', counts: { rows: 2, created: 2 }, created_by: 'ada', created_at: '2026-01-01T00:00:00Z' }] }),
      'POST /v0/crm/team/imports/i1/undo': () => ({ id: 'i1', kept: 1 }),
    });
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await user.click(await screen.findByRole('button', { name: 'Undo import' }));
    expect(await screen.findByText(/1 entry someone has worked on since stayed/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Undo deals.csv?')).toBeNull());
  });

  it('an editor sees the fields but cannot change them', async () => {
    open('/crm/team/settings', { 'GET /v0/crm/team': () => settings('team', { can_manage: false }), 'GET /v0/crm/team/imports': () => ({ imports: [] }) });
    expect(await screen.findByText('Sector')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Add field|Delete|New pipeline|^Sector/ })).toBeNull();
  });
});
