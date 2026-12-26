import userEvent from '@testing-library/user-event';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import { createClient } from '../src/api';
import { Boundary } from '../src/components/Boundary';
import { ApiContext, clearCache } from '../src/lib/hooks';
import { ApiPage, ENDPOINTS, curlOf } from '../src/pages/ApiDocs';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { mockFetch, ref } from './fixtures';

const x = { id: "rbx:company:o'neill", kind: 'company', word: "O'Neill" };
const find = (path: string) => ENDPOINTS.flatMap((g) => g.list).find((e) => e.path === path)!;

it('writes curl commands a shell reads as meant', () => {
  expect(curlOf(find('/v0/search'), 'https://g.example', x)).toBe(`curl -s 'https://g.example/v0/search?q=O'\\''Neill&kind=company&limit=5'`);
  expect(curlOf(find('/v0/query'), 'https://g.example', x)).toContain(`"name":"O'\\''Neill"`);
  expect(curlOf(find('/v0/graph'), 'https://g.example', x)).toContain('"op":"similar"');
  expect(curlOf(find('/v0/evidence'), 'https://g.example', x)).toContain('"predicate":"name"');
  expect(curlOf(find('/v0/resolve'), 'https://g.example', x)).toContain('"kind":"company"');
  expect(curlOf(find('/v0/admin/split'), 'https://g.example', x)).toContain('Bearer $TOKEN');
  expect(curlOf(find('/v0/admin/review/:id/dismiss'), 'https://g.example', x)).toMatch(/^curl -s -X POST /);
});

it('runs an example on an entry of this graph and shows the answer', async () => {
  clearCache();
  const m = mockFetch({
    'POST /v0/query': () => ({ results: [ref('rbx:company:quillwork', 'Quillwork')], next: null }),
    'GET /v0/entities/rbx%3Acompany%3Aquillwork': () => ({ id: 'rbx:company:quillwork', facts: [] }),
  });
  render(
    <ApiContext.Provider value={createClient({ fetch: m.fetch })}>
      <MemoryRouter>
        <ApiPage />
      </MemoryRouter>
    </ApiContext.Provider>,
  );
  await userEvent.click(screen.getByRole('button', { name: /One entry with its facts/ }));
  await screen.findByText(/entities\/rbx%3Acompany%3Aquillwork'/);
  await userEvent.click(screen.getByRole('button', { name: 'Run' }));
  expect((await screen.findByLabelText('Answer')).textContent).toContain('"facts": []');
  // What a steward does is never run from here.
  await userEvent.click(screen.getByRole('button', { name: /One entry with its facts/ }));
  await userEvent.click(screen.getByRole('button', { name: /Merge one entry/ }));
  expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
});

it('takes its example from a kind the graph has', async () => {
  clearCache();
  const m = mockFetch({
    'GET /v0/server': () => ({ rebox: 'v0', name: 'Books', description: null, access: 'public', kinds: ['author', 'book'], you: { role: 'anonymous', can_read: true } }),
    'POST /v0/query': () => ({ results: [ref('rbx:author:odile', 'Odile Fernsby')], next: null }),
  });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter>
        <ApiPage />
      </MemoryRouter>
    </ServerProvider>,
  );
  await userEvent.click(screen.getByRole('button', { name: /One entry with its facts/ }));
  await screen.findByText(/entities\/rbx%3Aauthor%3Aodile'/);
  expect(m.calls.filter((c) => c.method === 'POST').map((c) => (c.body as { find: string }).find)).toEqual(['author']);
});

it('keeps going after a page breaks, once another page is opened', () => {
  const Breaks = () => {
    throw new Error('no');
  };
  const quiet = console.error;
  console.error = () => {};
  const { rerender } = render(<Boundary at="/a"><Breaks /></Boundary>);
  expect(screen.getByRole('heading', { name: 'This page broke' })).toBeTruthy();
  rerender(<Boundary at="/b"><p>Fine</p></Boundary>);
  console.error = quiet;
  expect(screen.getByText('Fine')).toBeTruthy();
});
