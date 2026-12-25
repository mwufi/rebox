import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it } from 'vitest';
import { AppRoutes } from '../src/App';
import { createClient } from '../src/api';
import { clearCache } from '../src/lib/hooks';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { mockFetch } from './fixtures';

beforeEach(() => clearCache());

it('asks only for kinds the graph has, even when its card is slow', async () => {
  const m = mockFetch({
    'GET /v0/server': () => ({ rebox: 'v0', name: 'Books', description: null, access: 'public', kinds: ['author', 'book'], you: { role: 'anonymous', can_read: true } }),
    'GET /v0/stats': () => ({ entities: { author: 12, book: 14 }, layers: [], last_seq: 26 }),
    'GET /v0/changes*': () => ({ changes: [], next: 26 }),
    'POST /v0/query': () => ({ results: [], next: null }),
  });
  // The page and its parts each ask for the counts, and the answers arrive one by one.
  let stats = 0;
  const slow: typeof fetch = async (input, init) => {
    const wait = String(input).endsWith('/v0/server') ? 300 : String(input).endsWith('/v0/stats') ? 70 * stats++ : 0;
    await new Promise((r) => setTimeout(r, wait));
    return m.fetch(input, init);
  };
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: slow })}>
      <MemoryRouter initialEntries={['/']}>
        <AppRoutes />
      </MemoryRouter>
    </ServerProvider>,
  );
  await screen.findAllByText('14');
  await expect.poll(() => m.calls.filter((c) => c.url === '/v0/query').map((c) => (c.body as { find: string }).find)).toEqual(['book', 'author']);
});
