import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient, type Query } from '../src/api';
import { toCsv } from '../src/lib/csv';
import { ApiContext, clearCache } from '../src/lib/hooks';
import { defaultKeys, defaultSort, fieldsFor } from '../src/lib/kindTable';
import { readKept } from '../src/lib/views';
import { QueryRedirect, TablePage, forgetPicked } from '../src/pages/Table';
import { DataTable, Toaster, type DataColumn, type DataRow } from '../src/ui';
import { PREDICATES, mockFetch, ref } from './fixtures';

const company = (n: number, followers: number | null = 1000 - n) => ({
  ...ref(`rbx:company:c${n}`, `Company ${n}`),
  reasons: [],
  cells: { yc_batch: { items: [{ value: n % 2 ? 'W24' : 'S23' }] }, ...(followers === null ? {} : { x_followers: { items: [{ value: followers }] } }) },
});

function Where() {
  const l = useLocation();
  return <output data-testid="url">{l.pathname + l.search}</output>;
}
const url = () => screen.getByTestId('url').textContent!;

function open(path: string, answer: (q: Query) => unknown) {
  const m = mockFetch({ 'GET /v0/predicates': () => PREDICATES, 'POST /v0/query': (b) => answer(b as Query) });
  render(
    <ApiContext.Provider value={createClient({ fetch: m.fetch })}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }} initialEntries={[path]}>
        <Routes>
          <Route path="/query" element={<QueryRedirect />} />
          <Route path="/t/:kind" element={<TablePage />} />
          <Route path="/e/:id" element={null} />
        </Routes>
        <Where />
        <Toaster />
      </MemoryRouter>
    </ApiContext.Provider>,
  );
  return { queries: () => m.calls.filter((c) => c.method === 'POST').map((c) => c.body as Query) };
}

beforeEach(() => {
  clearCache();
  forgetPicked();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a kind as a table', () => {
  it('asks for sorted rows with their fields, and shows them', async () => {
    const t = open('/t/company', () => ({ results: [company(1, 12400), company(2)], next: null, count: 2 }));
    expect(await screen.findByRole('link', { name: 'Company 1' })).toBeTruthy();
    expect(t.queries()[0]).toMatchObject({ find: 'company', where: [], sort: { predicate: 'x_followers', dir: 'out', order: 'desc' }, count: true });
    expect(t.queries()[0]!.columns).toContainEqual({ predicate: 'founded', dir: 'in' });
    expect(screen.getByRole('columnheader', { name: /X followers/ }).getAttribute('aria-sort')).toBe('descending');
    expect(screen.getByText('12,400')).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: /Based in/ })).toBeNull();
  });

  it('opens by name when nothing has the size it would go by', async () => {
    const t = open('/t/company', () => ({ results: [company(1, null), company(2, null)], next: null, count: 2 }));
    await waitFor(() => expect(t.queries().at(-1)!.sort).toMatchObject({ predicate: 'name', order: 'asc' }));
    await waitFor(() => expect(screen.queryByRole('columnheader', { name: /X followers/ })).toBeNull());
  });

  it('says why it cannot be sorted that way, and goes back to the names', async () => {
    const message = 'more than 100,000 entries is too many to sort this way; add a filter, or sort by name or by a number';
    const t = open('/t/company?s=yc_batch~asc', (q) =>
      q.sort && 'predicate' in q.sort && q.sort.predicate === 'yc_batch'
        ? new Response(JSON.stringify({ error: 'validation', details: [{ index: -1, message }] }), { status: 400 })
        : { results: [company(1)], next: null, count: 1 },
    );
    expect(await screen.findByText(`M${message.slice(1)}.`)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sort by name' }));
    expect(await screen.findByRole('link', { name: 'Company 1' })).toBeTruthy();
    expect(t.queries().at(-1)!.sort).toMatchObject({ predicate: 'name', order: 'asc' });
  });

  it('keeps old query links working, and changes a filter from its chip', async () => {
    const t = open('/query?find=company&w=attr~yc_batch~eq~W24', () => ({ results: [company(1)], next: null, count: 1 }));
    fireEvent.click(await screen.findByRole('button', { name: 'YC batch is W24' }));
    expect(url()).toMatch(/^\/t\/company\?/);
    expect(t.queries()[0]!.where).toEqual([{ attr: { predicate: 'yc_batch', eq: 'W24' } }]);
    const input = await screen.findByRole('textbox', { name: 'YC batch' });
    fireEvent.change(input, { target: { value: 'S23' } });
    fireEvent.submit(input);
    await waitFor(() => expect(t.queries().at(-1)!.where).toEqual([{ attr: { predicate: 'yc_batch', eq: 'S23' } }]));
    fireEvent.click(screen.getByRole('button', { name: 'Remove filter: YC batch' }));
    await waitFor(() => expect(t.queries().at(-1)!.where).toEqual([]));
  });

  it('adds a filter from the menu by picking a value the table has', async () => {
    const t = open('/t/company', () => ({ results: [company(1), company(2)], next: null, count: 2 }));
    await screen.findByRole('link', { name: 'Company 1' });
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'YC batch' }));
    fireEvent.click(await screen.findByRole('button', { name: 'S23' }));
    await waitFor(() => expect(t.queries().at(-1)!.where).toEqual([{ attr: { predicate: 'yc_batch', eq: 'S23' } }]));
    expect(screen.getByRole('button', { name: 'YC batch is S23' })).toBeTruthy();
  });

  it('saves what is on screen as a view', async () => {
    open('/t/company?w=attr~yc_batch~eq~W24', () => ({ results: [company(1)], next: null, count: 1 }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save view' }));
    const name = await screen.findByRole('textbox', { name: 'View name' });
    fireEvent.change(name, { target: { value: 'Winter batch' } });
    fireEvent.submit(name);
    expect(await screen.findByRole('heading', { name: /Winter batch/ })).toBeTruthy();
    const [view] = readKept();
    expect(view).toMatchObject({ kind: 'company', name: 'Winter batch' });
    expect(decodeURIComponent(view!.params)).toBe('w=attr~yc_batch~eq~W24');
    expect(url()).toContain(`view=${view!.id}`);
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
  });

  it('loads the next page as the end comes near', async () => {
    const page = (from: number) => Array.from({ length: 30 }, (_, i) => company(from + i));
    const t = open('/t/company', (q) => (q.cursor ? { results: page(31), next: null } : { results: page(1), next: 'more', count: 60 }));
    await waitFor(() => expect(t.queries().some((q) => q.cursor === 'more')).toBe(true));
    await waitFor(() => expect(screen.getByRole('link', { name: 'Company 31' })).toBeTruthy());
  });

  it('drops the rows that are gone when it is opened again', async () => {
    let left = 4;
    const answer = () => ({ results: [1, 2, 3, 4].slice(0, left).map((n) => company(n)), next: null, count: left });
    open('/t/company?cols=yc_batch', answer);
    await screen.findByRole('link', { name: 'Company 4' });
    cleanup();
    left = 1;
    open('/t/company?cols=yc_batch', answer);
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Company 4' })).toBeNull());
    expect(screen.getByRole('link', { name: 'Company 1' })).toBeTruthy();
  });

  it('reads every page again after a change, on screen or not', async () => {
    const page = (from: number) => Array.from({ length: 30 }, (_, i) => company(from + i));
    let gone = 0;
    const answer = (q: Query) => (q.cursor ? { results: page(31), next: null } : { results: page(1).slice(gone), next: 'more', count: 60 - gone });
    open('/t/company?cols=yc_batch', answer);
    await screen.findByRole('link', { name: 'Company 31' });
    gone = 1;
    act(() => clearCache());
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Company 1' })).toBeNull());
    cleanup();
    gone = 2;
    clearCache();
    open('/t/company?cols=yc_batch', answer);
    await screen.findByRole('link', { name: 'Company 3' });
    expect(screen.queryByRole('link', { name: 'Company 2' })).toBeNull();
  });

  it('says so when the graph has no such kind', async () => {
    open('/t/planet', () => ({ results: [], next: null, count: 0 }));
    expect(await screen.findByText(/^No planet/)).toBeTruthy();
  });
});

describe('fields', () => {
  it('leaves private fields and the name out, and shows only filled ones first', () => {
    const fields = fieldsFor(PREDICATES, 'person');
    expect(fields.map((f) => f.key)).not.toEqual(expect.arrayContaining(['email']));
    expect(fields.some((f) => f.key === 'name' || f.key.endsWith('knows'))).toBe(false);
    const row = { ...ref('rbx:person:a', 'A'), reasons: [], cells: { headline: { items: [{ value: 'CEO', source: 'manual' }] } } };
    expect(defaultKeys(fields, [row], { id: 'name', order: 'asc' })).toEqual(['headline']);
    expect(defaultSort(fields)).toEqual({ id: 'x_followers', order: 'desc' });
  });
});

describe('DataTable', () => {
  const columns: DataColumn[] = [
    { id: 'note', label: 'Note', type: 'text', editable: true },
    { id: 'stage', label: 'Stage', type: 'select', editable: true, options: [{ id: 'new', label: 'New' }, { id: 'won', label: 'Won' }] },
    { id: 'done', label: 'Done', type: 'checkbox', editable: true },
  ];
  const rows: DataRow[] = [1, 2, 3, 4].map((n) => ({ id: `c${n}`, entity: ref(`rbx:company:c${n}`, `Company ${n}`), values: { note: `note ${n}`, stage: 'new', done: false } }));
  const show = (props: Partial<Parameters<typeof DataTable>[0]> = {}) =>
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <DataTable label="Companies" rows={rows} columns={columns} hrefOf={(r) => `/e/${r.id}`} {...props} />
        <Where />
        <Toaster />
      </MemoryRouter>,
    );
  const grid = () => screen.getByRole('grid');

  it('edits a cell from the keyboard', async () => {
    const onEdit = vi.fn(async () => {});
    show({ onEdit });
    act(() => grid().focus());
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowRight', 'Enter']) fireEvent.keyDown(grid(), { key });
    const input = await screen.findByRole('textbox', { name: 'Note for Company 2' });
    fireEvent.change(input, { target: { value: 'call back' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onEdit).toHaveBeenCalledWith('c2', 'note', 'call back');
    expect(screen.getByText('call back')).toBeTruthy();
  });

  it('puts the old value back when saving fails', async () => {
    show({ onEdit: async () => Promise.reject(new Error('Sign in first.')) });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Done for Company 1' }));
    expect((await screen.findAllByText('Done was not saved. Sign in first.')).length).toBeGreaterThan(0);
    expect(screen.getByRole('checkbox', { name: 'Done for Company 1' }).getAttribute('aria-checked')).toBe('false');
  });

  it('ticks a range with shift, and opens a row with Enter', () => {
    const onSelectedChange = vi.fn();
    show({ selected: new Set(), onSelectedChange });
    fireEvent.click(within(grid()).getByRole('checkbox', { name: 'Select Company 1' }));
    fireEvent.click(within(grid()).getByRole('checkbox', { name: 'Select Company 3' }), { shiftKey: true });
    expect([...onSelectedChange.mock.calls.at(-1)![0]]).toEqual(['c1', 'c2', 'c3']);
    act(() => grid().focus());
    fireEvent.keyDown(grid(), { key: 'ArrowDown' });
    fireEvent.keyDown(grid(), { key: 'Enter' });
    expect(url()).toBe('/e/c1');
  });

  it('is a list on a phone, ordered from its own menu', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    const onSortChange = vi.fn();
    show({ sort: { id: 'note', order: 'asc' }, onSortChange });
    expect(screen.queryByRole('grid')).toBeNull();
    expect(within(screen.getByRole('list', { name: 'Companies' })).getByText('note 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sorted by Note' }));
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Stage' }));
    expect(onSortChange).toHaveBeenCalledWith({ id: 'stage', order: 'asc' });
  });

  it('says a thing once on a phone when two fields hold it', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    const text = (id: string) => ({ id, label: id, type: 'text' as const, width: 100 });
    show({ columns: [text('founded'), text('worked'), text('city')], rows: [{ ...rows[0]!, values: { founded: 'Zepto', worked: 'Zepto', city: 'Mumbai' } }], sort: null });
    expect(screen.getByText('Zepto · Mumbai')).toBeTruthy();
  });

  it('draws only the rows near the view', () => {
    show({ rows: Array.from({ length: 5000 }, (_, i) => ({ ...rows[0]!, id: `r${i}` })) });
    expect(screen.getAllByRole('row').length).toBeLessThan(80);
    expect(grid().getAttribute('aria-rowcount')).toBe('5001');
  });
});

describe('CSV', () => {
  it('quotes what needs it and defuses formulas', () => {
    expect(toCsv([['Name', 'Note'], ['Ada, "Countess"', '=HYPERLINK("x")'], ['-5', '-x']])).toBe('Name,Note\r\n"Ada, ""Countess""","\'=HYPERLINK(""x"")"\r\n-5,\'-x');
  });
});
