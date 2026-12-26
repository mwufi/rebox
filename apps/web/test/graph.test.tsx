import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { createClient, type EntityView } from '../src/api';
import { ApiContext, clearCache } from '../src/lib/hooks';
import GraphPage from '../src/pages/Graph';
import { ODILE, PREDICATES, QUILLWORK, fact, mockFetch, ref } from './fixtures';

const SF = ref('rbx:place:san-francisco', 'San Francisco');
const firms = Array.from({ length: 30 }, (_, i) => fact({ predicate: 'based_in', subject: ref(`rbx:company:t${i}`, `Tenant ${i}`), object: SF, source_ref: `t${i}` }));
const HUB: EntityView = { id: SF.id, kind: 'place', name: SF.name, merged_from: [], facts: [], incoming: firms.slice(0, 12), facts_counts: {}, incoming_counts: { based_in: 30 } };

function Where() {
  return <span data-testid="where">{useLocation().search}</span>;
}

function open(id: string, search = '') {
  clearCache();
  const at = (v: { id: string }) => `GET /v0/entities/${encodeURIComponent(v.id)}`;
  const m = mockFetch({
    'GET /v0/predicates': () => PREDICATES,
    [`${at(HUB)}/edges*`]: () => ({ edges: firms.slice(0, 24), next: null }),
    [at(QUILLWORK)]: () => QUILLWORK,
    [at(ODILE)]: () => ODILE,
    [at({ id: 'rbx:person:odile-hn' })]: () => ({ redirect: ODILE.id, entity: ODILE }),
    [at(HUB)]: () => HUB,
  });
  render(
    <ApiContext.Provider value={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={[`/e/${encodeURIComponent(id)}/graph${search}`]}>
        <Where />
        <Routes>
          <Route path="e/:id/graph" element={<GraphPage />} />
        </Routes>
      </MemoryRouter>
    </ApiContext.Provider>,
  );
  return m;
}

describe('the graph', () => {
  it('opens an entry in place, keeps it in the address, and puts it away again', async () => {
    open(QUILLWORK.id);
    const picture = await screen.findByRole('group', { name: 'Links of Quillwork' });
    expect(within(picture).queryByRole('button', { name: /Halyard Data/ })).toBeNull();
    await userEvent.click(within(picture).getByRole('button', { name: 'Odile Fernsby, person' }));
    expect(await within(picture).findByRole('button', { name: /Halyard Data/ })).toBeTruthy();
    expect(new URLSearchParams(screen.getByTestId('where').textContent!).getAll('open')).toEqual([ODILE.id]);

    const panel = screen.getByRole('complementary', { name: 'Odile Fernsby' });
    expect(within(panel).getByRole('link', { name: 'Open' }).getAttribute('href')).toBe(`/e/${encodeURIComponent(ODILE.id)}`);
    await userEvent.click(within(panel).getByRole('button', { name: 'Hide links' }));
    await waitFor(() => expect(within(picture).queryByRole('button', { name: /Halyard Data/ })).toBeNull());
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('starts from what the address says is open', async () => {
    open(QUILLWORK.id, `?open=${encodeURIComponent(ODILE.id)}`);
    expect(await screen.findByRole('button', { name: /Halyard Data/ })).toBeTruthy();
  });

  it('keeps expanded links when viewing the JSON of a merged entry', async () => {
    const search = `?open=${encodeURIComponent(QUILLWORK.id)}`;
    open('rbx:person:odile-hn', search + '#json');
    const dialog = await screen.findByRole('dialog', { name: 'Entry JSON' });
    expect(within(dialog).getByLabelText('JSON').textContent).toBe(JSON.stringify(ODILE, null, 2));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.getByTestId('where').textContent).toBe(search);
    expect(await screen.findByRole('group', { name: 'Links of Odile Fernsby' })).toBeTruthy();
  });

  it('draws more of a hub on request', async () => {
    open(SF.id);
    await userEvent.click(await screen.findByRole('button', { name: '+18 more companies' }));
    expect(await screen.findByRole('button', { name: '+6 more companies' })).toBeTruthy();
    await waitFor(() => expect(screen.getAllByRole('button', { name: /^Tenant/ })).toHaveLength(24));
  });

  it('hides a kind, with whatever only it led to', async () => {
    open(QUILLWORK.id, `?open=${encodeURIComponent(ODILE.id)}`);
    await screen.findByRole('button', { name: /Halyard Data/ });
    await userEvent.click(within(screen.getByRole('group', { name: 'Kinds shown' })).getByRole('button', { name: /People/ }));
    expect(screen.queryByRole('button', { name: /Halyard Data/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Odile Fernsby, person' })).toBeNull();
  });
});
