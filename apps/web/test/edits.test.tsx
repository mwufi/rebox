import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { createClient, type HistoryEvent, type ServerCard } from '../src/api';
import { EditFact, NewEntry, readDate } from '../src/components/EditFact';
import { ReportDuplicate } from '../src/components/EntryActions';
import { History } from '../src/components/History';
import { clearCache } from '../src/lib/hooks';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { EntityPage } from '../src/pages/Entity';
import { HistoryPage } from '../src/pages/History';
import { TablePage } from '../src/pages/Table';
import { Toaster } from '../src/ui';
import { ODILE, PREDICATES, QUILLWORK, fact, mockFetch, ref } from './fixtures';

const quill = ref(QUILLWORK.id, 'Quillwork');
const PUBLISHER: ServerCard['you'] = { role: 'user', id: 'ada', name: 'Ada', can_read: true, can: { publish: true, suggest: true } };
const STEWARD: ServerCard['you'] = { role: 'user', id: 'bo', name: 'Bo', can_read: true, can: { publish: true, suggest: true, review: true } };
const MEMBER: ServerCard['you'] = { role: 'user', id: 'cy', name: 'Cy', can_read: true, can: { suggest: true } };

function show(you: ServerCard['you'], ui: ReactNode, routes: Parameters<typeof mockFetch>[0] = {}, path = '/') {
  clearCache();
  const m = mockFetch({
    'GET /v0/server': () => ({ rebox: 'v0', name: 'North Beam', description: null, access: 'public', kinds: [], you }),
    'GET /v0/predicates': () => PREDICATES,
    'POST /v0/edits': () => ({ published: true, entities: {}, action: 'a1' }),
    ...routes,
  });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>{ui}</MemoryRouter>
      <Toaster />
    </ServerProvider>,
  );
  return { ...m, posts: () => m.calls.filter((c) => c.method === 'POST').map((c) => c.body) };
}

describe('EditFact', () => {
  const batch = QUILLWORK.facts.find((f) => f.predicate === 'yc_batch')!;

  it('publishes a changed value', async () => {
    const done = vi.fn();
    const { posts } = show(PUBLISHER, <EditFact entity={quill} fact={batch} onDone={done} />);
    const field = await screen.findByLabelText('YC batch');
    expect((field as HTMLInputElement).value).toBe('W24');
    await userEvent.clear(field);
    await userEvent.type(field, 'S24');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(posts()).toEqual([{ changes: [{ op: 'set', subject: { id: quill.id }, predicate: 'yc_batch', value: 'S24' }] }]);
  });

  it('asks someone who suggests where it comes from', async () => {
    const { posts } = show(MEMBER, <EditFact entity={quill} fact={batch} />, { 'POST /v0/edits': () => ({ published: false, suggestion: {} }) });
    await userEvent.type(await screen.findByLabelText('YC batch'), '!');
    await userEvent.click(screen.getByRole('button', { name: 'Suggest' }));
    expect(screen.getByRole('alert').textContent).toContain('Say where this comes from');
    expect(posts()).toEqual([]);
    await userEvent.type(screen.getByLabelText('Where this comes from'), 'https://example.com/a');
    await userEvent.click(screen.getByRole('button', { name: 'Suggest' }));
    expect(await screen.findByText('Sent to the stewards')).toBeTruthy();
    expect(posts()).toMatchObject([{ source: 'https://example.com/a' }]);
  });

  it('keeps what it does not show when a link changes, and replaces the old one', async () => {
    const job = ODILE.facts.find((f) => f.object?.name === 'Halyard Data')!;
    const { posts } = show(PUBLISHER, <EditFact entity={ref(ODILE.id, ODILE.name)} fact={job} />, {
      'GET /v0/entities?*': () => [job.object],
      'GET /v0/search*': () => [],
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Clear Worked at' }));
    await userEvent.click(screen.getByRole('button', { name: 'Not here yet? Add it' }));
    await userEvent.type(screen.getByLabelText('Name of the new company'), 'Halyard Two');
    const until = screen.getByLabelText('Until');
    await userEvent.clear(until);
    await userEvent.type(until, 'soon');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').textContent).toContain('Write a date as');
    await userEvent.clear(until);
    await userEvent.type(until, '2021-08');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      new: { it: { kind: 'company' } },
      changes: [
        { op: 'remove', subject: { id: ODILE.id }, predicate: 'worked_at', object: { id: job.object!.id } },
        { op: 'set', subject: { new: 'it' }, predicate: 'name', value: 'Halyard Two' },
        { op: 'set', subject: { id: ODILE.id }, predicate: 'worked_at', object: { new: 'it' }, value: { title: 'Product Manager' }, valid_from: '2017-03-01', valid_to: '2021-08-01' },
      ],
    });
  });

  it('asks for dates only when somebody has some to give', async () => {
    show(PUBLISHER, <EditFact entity={ref(ODILE.id, ODILE.name)} predicate="worked_at" />);
    expect(await screen.findByLabelText('Worked at')).toBeTruthy();
    expect(screen.queryByLabelText('From')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Add dates' }));
    expect(screen.getByLabelText('From')).toBeTruthy();
  });

  it('goes on to the value once the field is picked, and keeps the name typed when it is not here yet', async () => {
    show(PUBLISHER, <EditFact entity={ref(ODILE.id, ODILE.name)} />, { 'GET /v0/search*': () => [] });
    await userEvent.click(await screen.findByRole('combobox', { name: 'What to add' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Worked at' }));
    const find = await screen.findByRole('combobox', { name: 'Worked at' });
    await waitFor(() => expect(document.activeElement).toBe(find));
    await userEvent.type(find, 'Halyard Two');
    await userEvent.click(screen.getByRole('button', { name: 'Not here yet? Add it' }));
    expect((screen.getByLabelText('Name of the new company') as HTMLInputElement).value).toBe('Halyard Two');
  });

  it('removes after asking', async () => {
    const { posts } = show(PUBLISHER, <EditFact entity={quill} fact={batch} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(posts()).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(posts()).toEqual([{ changes: [{ op: 'remove', subject: { id: quill.id }, predicate: 'yc_batch', value: 'W24' }] }]));
  });

  it('is not there for a visitor', async () => {
    const m = show({ role: 'anonymous', can_read: true, can: {} }, <><p>page</p><EditFact entity={quill} fact={batch} /></>);
    await screen.findByText('page');
    await waitFor(() => expect(m.calls.length).toBeGreaterThan(0));
    expect(screen.queryByLabelText('YC batch')).toBeNull();
  });
});

it('reads a date written in parts, and nothing else', () => {
  expect(['2023', '2023-5', '2023-05-09', 'May 2023', ''].map(readDate)).toEqual(['2023-01-01', '2023-05-01', '2023-05-09', null, null]);
});

it('NewEntry says so when the entry is already here', async () => {
  show(PUBLISHER, <NewEntry kind="company" open onClose={() => {}} />, {
    'POST /v0/edits': () => new Response(JSON.stringify({ error: 'exists', message: 'exists', entities: { it: quill } }), { status: 409 }),
  });
  await userEvent.type(await screen.findByLabelText('Name'), 'Quillwork');
  await userEvent.type(screen.getByLabelText('Domain'), 'quillwork.example');
  await userEvent.click(screen.getByRole('button', { name: 'Add' }));
  expect((await screen.findByRole('alert')).textContent).toBe('That is already here: Quillwork');
});

it('asks before adding somebody with the name of one that was taken down', async () => {
  const { posts } = show(PUBLISHER, <NewEntry kind="company" open onClose={() => {}} />, {
    'POST /v0/edits': (body) =>
      (body as { taken_down?: boolean }).taken_down
        ? { published: true, entities: { it: 'rbx:company:quillwork' }, action: 'a' }
        : new Response(JSON.stringify({ error: 'taken_down', message: 'Quillwork: an entry with this name was removed for good. Add it only if you know this is not the same one' }), { status: 409 }),
  });
  await userEvent.type(await screen.findByLabelText('Name'), 'Quillwork');
  await userEvent.click(screen.getByRole('button', { name: 'Add' }));
  expect((await screen.findByRole('alert')).textContent).toContain('press the button again');
  await userEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(posts().map((b: any) => b.taken_down)).toEqual([undefined, true]));
});

describe('History', () => {
  const edit = (id: string, by: string, undone = false): HistoryEvent => ({
    type: 'edit',
    id,
    at: '2026-12-01T10:00:00.000Z',
    by: { id: by, name: by },
    layer: 'public/people',
    approved_by: null,
    note: null,
    source: null,
    undoes: null,
    undone,
    changes: [{ subject: quill, predicate: 'yc_batch', object: null, before: { value: 'W24', valid_from: null, valid_to: null }, after: { value: 'S24', valid_from: null, valid_to: null } }],
  }) as HistoryEvent;
  const page = '/v0/entities/rbx%3Acompany%3Aquillwork/history';

  it('offers Undo on the changes this person may take back', async () => {
    const onChange = vi.fn();
    const m = show(PUBLISHER, <History id={quill.id} onChange={onChange} />, {
      [`GET ${page}`]: () => ({ events: [edit('a1', 'ada'), edit('b1', 'bo'), edit('a0', 'ada', true)], next: null }),
      'POST /v0/edits/a1/undo': () => ({ action: 'a2' }),
    });
    const items = await screen.findAllByRole('listitem');
    expect(items.map((li) => within(li).queryByRole('button', { name: 'Undo' }) !== null)).toEqual([true, false, false]);
    expect(within(items[2]!).getByText('undone')).toBeTruthy();
    await userEvent.click(within(items[0]!).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(m.calls.some((c) => c.url === '/v0/edits/a1/undo')).toBe(true);
  });

  it('goes to the table when the undo removed the entry itself', async () => {
    const at = () => screen.getByTestId('at').textContent;
    const Where = () => <span data-testid="at">{useLocation().pathname}</span>;
    let there = true;
    show(PUBLISHER, <><History id={quill.id} /><Where /></>, {
      [`GET ${page}`]: () => ({ events: [edit('a1', 'ada')], next: null }),
      'GET /v0/entities/rbx%3Acompany%3Aquillwork': () => (there ? ODILE : new Response('{"error":"not_found"}', { status: 404 })),
      'POST /v0/edits/a1/undo': () => ((there = false), { action: 'a2' }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(at()).toBe('/t/company'));
  });

  it('lets a steward take back a merge that still stands', async () => {
    const merge = (from: string, undone: boolean): HistoryEvent => ({ type: 'merge', at: '2026-12-01T10:00:00.000Z', by: { id: 'bo', name: 'Bo' }, from: ref(from, 'Quill Works'), into: quill, undone });
    const routes = { [`GET ${page}`]: () => ({ events: [merge('rbx:company:q2', false), merge('rbx:company:q3', true)], next: null }), 'POST /v0/admin/split': () => ({}) };
    const m = show(STEWARD, <History id={quill.id} />, routes);
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(m.posts()).toEqual([{ id: 'rbx:company:q2' }]));
  });
});

describe('ReportDuplicate', () => {
  const other = ref('rbx:company:q2', 'Quill Works');
  const routes = {
    'GET /v0/entities?*': () => [other],
    'GET /v0/search?*': () => [{ ...other, score: 1 }],
    [`POST /v0/entities/rbx%3Acompany%3Aquillwork/duplicate`]: () => ({ review_id: 1 }),
    'POST /v0/admin/merge': () => ({}),
  };
  const pick = async () => {
    await userEvent.type(await screen.findByRole('combobox', { name: 'The same as' }), 'Quill');
    await userEvent.click(within(await screen.findByRole('listbox')).getByText('Quill Works'));
  };

  it('goes to the stewards when a member reports it', async () => {
    const m = show(MEMBER, <ReportDuplicate entity={quill} onClose={() => {}} />, routes);
    await pick();
    expect(screen.queryByText('Keep')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Send to the stewards' }));
    expect(await screen.findByText('Sent to the stewards')).toBeTruthy();
    expect(m.posts()).toEqual([{ of: other.id }]);
  });

  it('merges at once for a steward, into the entry they keep', async () => {
    const m = show(STEWARD, <ReportDuplicate entity={quill} onClose={() => {}} />, routes);
    await pick();
    await userEvent.click(screen.getByRole('combobox', { name: 'Keep' }));
    await userEvent.click(await screen.findByRole('option', { name: 'The other entry' }));
    await userEvent.click(screen.getByRole('button', { name: 'Merge' }));
    expect(await screen.findByText('Merged')).toBeTruthy();
    expect(m.posts()).toEqual([{ from: quill.id, into: other.id }]);
  });
});

describe('on the pages', () => {
  const at = '/v0/entities/rbx%3Acompany%3Aquillwork';
  const open = (you: ServerCard['you'], path: string, routes: Parameters<typeof mockFetch>[0] = {}) =>
    show(
      you,
      <Routes>
        <Route path="/e/:id" element={<EntityPage />} />
        <Route path="/e/:id/history" element={<HistoryPage />} />
        <Route path="/t/:kind" element={<TablePage />} />
      </Routes>,
      { [`GET ${at}`]: () => QUILLWORK, [`GET ${at}/timeline`]: () => ({ events: [] }), [`GET ${at}/wiki?missing=null`]: () => ({ content_md: null, can_generate: false, public: false }), ...routes },
      path,
    );

  it('shows a changed fact on the entry without a reload', async () => {
    let batch = 'W24';
    const m = open(PUBLISHER, '/e/rbx%3Acompany%3Aquillwork', {
      [`GET ${at}`]: () => ({ ...QUILLWORK, facts: QUILLWORK.facts.map((f) => (f.predicate === 'yc_batch' ? { ...f, value: batch } : f)) }),
      'POST /v0/edits': () => ((batch = 'S24'), { published: true, entities: {}, action: 'a1' }),
    });
    const facts = await screen.findByRole('region', { name: 'Facts' });
    await userEvent.click(await within(facts).findByRole('button', { name: 'Edit YC batch' }));
    const field = await screen.findByLabelText('YC batch');
    await userEvent.clear(field);
    await userEvent.type(field, 'S24');
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
    expect(await within(facts).findByText('S24')).toBeTruthy();
    expect(screen.queryByLabelText('YC batch')).toBeNull();
    expect(m.posts()).toHaveLength(1);
  });

  it('offers a visitor the sources and the history, and nothing to change', async () => {
    open({ role: 'anonymous', can_read: true, can: {} }, '/e/rbx%3Acompany%3Aquillwork');
    const facts = await screen.findByRole('region', { name: 'Facts' });
    await waitFor(() => expect(within(facts).getAllByRole('button').length).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: /^(Edit|Add)/ })).toBeNull();
    await userEvent.click(within(facts).getAllByRole('button', { name: /^Source/ })[0]!);
    expect(await screen.findByText('Visible to')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.getByRole('link', { name: 'History' }).getAttribute('href')).toBe('/e/rbx%3Acompany%3Aquillwork/history');
  });

  it('tells a visitor whom to write to about a removal, when the graph says so', async () => {
    const card = (contact: string | null) => ({ 'GET /v0/server': () => ({ rebox: 'v0', name: 'North Beam', description: null, access: 'public', kinds: [], contact, you: { role: 'anonymous', can_read: true, can: {} } }) });
    open(MEMBER, '/e/rbx%3Acompany%3Aquillwork', card('hello@north.example'));
    await userEvent.click(await screen.findByRole('button', { name: /^More/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Ask to remove' }));
    expect((await screen.findByRole('link', { name: 'hello@north.example' })).getAttribute('href')).toMatch(/^mailto:hello@north\.example\?subject=Remove%20Quillwork&body=/);
    cleanup();
    open(MEMBER, '/e/rbx%3Acompany%3Aquillwork', card(null));
    await userEvent.click(await screen.findByRole('button', { name: /^More/ }));
    expect(await screen.findByRole('menuitem', { name: 'Copy link' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Ask to remove' })).toBeNull();
  });

  it('saves the ticked rows a list does not hold yet', async () => {
    let pages = 0;
    const m = open({ ...MEMBER, local_ids: 'u1-' }, '/t/company', {
      'POST /v0/query': (body) =>
        (body as { find: string }).find === 'list'
          ? { results: [{ id: 'local:list:u1-aa', kind: 'list', name: 'Meet' }], next: null }
          : { results: [quill, ref('rbx:company:halyard', 'Halyard')], next: null, count: 2 },
      'GET /v0/entities/local%3Alist%3Au1-aa': () => ({ id: 'local:list:u1-aa', kind: 'list', name: 'Meet', merged_from: [], facts: [], incoming: [], facts_counts: {}, incoming_counts: {} }),
      'GET /v0/entities/local%3Alist%3Au1-aa/edges*': () => (pages++ ? { edges: [fact({ predicate: 'includes', object: ref('rbx:company:halyard', 'Halyard') })], next: null } : { edges: [], next: 'c2' }),
      'POST /v0/me/claims': () => ({ written: 2, minted: 0 }),
    });
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Select Quillwork' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Halyard' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await userEvent.click(await screen.findByRole('button', { name: /^Meet/ }));
    expect(await screen.findByText('1 entry added to Meet')).toBeTruthy();
    const sent = m.calls.filter((c) => c.url === '/v0/me/claims').map((c) => c.body as { claims: { object: { id: string } }[] });
    expect(sent.map((b) => b.claims.map((c) => c.object.id))).toEqual([[quill.id]]);
    expect(screen.queryByRole('checkbox', { checked: true })).toBeNull();
  });
});
