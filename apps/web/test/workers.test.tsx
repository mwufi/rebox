import userEvent from '@testing-library/user-event';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { createClient, type WorkerDetail, type WorkerSummary } from '../src/api';
import { ApiContext, clearCache } from '../src/lib/hooks';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { EntityPage } from '../src/pages/Entity';
import { WorkerPage, WorkersPage, duration } from '../src/pages/Workers';
import { ODILE, PREDICATES, fact, mockFetch, ref } from './fixtures';

const HN = 'hn-connector-104233';
const PARSER = 'xbio-parser-551021';
const now = Date.now();
const hourIso = (h: number) => new Date(Math.floor(now / 3600e3) * 3600e3 - h * 3600e3).toISOString();

const RUN_OK = {
  id: 12, worker: HN, source: 'hn', kind: 'sync', status: 'ok' as const, started_at: hourIso(1), finished_at: hourIso(0),
  duration_s: 94.2, stats: { fetched: 100, claims: 420, written: 380, minted: 40, matched: 60, review: 1, rejected: 0 }, error: null,
};
const RUN_FAILED = {
  ...RUN_OK, id: 11, status: 'failed' as const, kind: 'replay', duration_s: 3.1, error: 'WriterError: writer returned 503',
};

const WORKERS: WorkerSummary[] = [
  { id: PARSER, kind: 'parser', source: 'x_parse', owner: 'rebox', trust: 0.6, status: 'active', description: null,
    last_seen_at: hourIso(2), claims_total: 50, claims_24h: 12, runs_ok: 3, runs_failed: 0,
    last_run: { ...RUN_OK, id: 9, worker: PARSER, kind: 'parse', stats: { api_calls: 20, cost_usd: 0.04 } } },
  { id: HN, kind: 'connector', source: 'hn', owner: 'rebox', trust: 0.8, status: 'active', description: null,
    last_seen_at: hourIso(0), claims_total: 5400, claims_24h: 380, runs_ok: 7, runs_failed: 1, last_run: RUN_FAILED },
];

const DETAIL: WorkerDetail = {
  ...WORKERS[1]!, layers: ['public/hn'], config: { seeds: ['frontpage'] }, created_at: '2026-11-01T00:00:00.000Z',
  runs: [RUN_OK, RUN_FAILED],
  throughput: Array.from({ length: 48 }, (_, i) => ({ t: hourIso(47 - i), n: i === 46 ? 380 : 0 })),
  predicates: [{ predicate: 'name', n: 200 }, { predicate: 'posted', n: 120 }],
  recent_facts: [
    fact({ predicate: 'posted', subject: ref('rbx:person:odile', 'Odile Fernsby'), object: ref('rbx:launch:quill', 'Show HN: Quillwork'),
      layer: 'public/hn', source: 'hn', source_ref: 'hn:story:1', worker: HN, support: 1, evidence: null }),
  ],
};

function renderAt(path: string, extra: Parameters<typeof mockFetch>[0] = {}) {
  clearCache();
  const m = mockFetch({
    'GET /v0/predicates': () => PREDICATES,
    'GET /v0/workers': () => WORKERS,
    'GET /v0/stats/timeseries*': () => ({ buckets: [{ t: hourIso(1), key: HN, n: 380 }, { t: hourIso(2), key: PARSER, n: 12 }] }),
    [`GET /v0/workers/${HN}`]: () => DETAIL,
    ...extra,
  });
  render(
    <ApiContext.Provider value={createClient({ fetch: m.fetch })}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }} initialEntries={[path]}>
        <Routes>
          <Route path="/workers" element={<WorkersPage />} />
          <Route path="/workers/:id" element={<WorkerPage />} />
          <Route path="/e/:id" element={<EntityPage />} />
        </Routes>
      </MemoryRouter>
    </ApiContext.Provider>,
  );
  return m;
}

describe('WorkersPage', () => {
  it('lists the bots by what they wrote today, with their trust, hours and last run', async () => {
    const m = renderAt('/workers');
    const link = await screen.findByRole('link', { name: 'Hacker News connector' });
    expect(link.getAttribute('href')).toBe(`/workers/${HN}`);
    const table = screen.getByRole('grid', { name: 'Bots' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.querySelector('a')!.textContent)).toEqual(['Hacker News connector', 'X parse parser']);
    const hn = rows[0]!;
    expect(within(hn).getByText('Reads a source')).toBeTruthy();
    expect(within(hn).getByText('80%')).toBeTruthy();
    expect(within(hn).getByText('380')).toBeTruthy();
    expect(within(hn).getByText('Failed').closest('[data-status]')!.getAttribute('title')).toBe('WriterError: writer returned 503');
    expect(within(hn).getByRole('img', { name: '380 facts in the last 48 hours' })).toBeTruthy();
    expect(within(rows[1]!).getByRole('img', { name: '12 facts in the last 48 hours' })).toBeTruthy();
    expect(screen.getByRole('figure').textContent).toContain('392 facts, last 48 hours');
    const ts = m.calls.find((c) => c.url.startsWith('/v0/stats/timeseries'))!;
    expect(ts.url).toMatch(/metric=claims&by=worker&bucket=hour&since=/);
  });

  it('says so when there are none', async () => {
    renderAt('/workers', { 'GET /v0/workers': () => [] });
    expect(await screen.findByRole('heading', { name: 'No bots yet' })).toBeTruthy();
  });
});

describe('WorkerPage', () => {
  it('shows what a bot wrote, its runs and what it is', async () => {
    renderAt(`/workers/${HN}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Hacker News connector' })).toBeTruthy();
    const runs = screen.getByRole('region', { name: 'Runs' });
    const rows = within(runs).getAllByRole('row').slice(1);
    expect(within(rows[0]!).getByText('1m 34s')).toBeTruthy();
    expect(within(rows[0]!).getByText('420')).toBeTruthy();
    expect(within(rows[1]!).getByText('Failed')).toBeTruthy();
    expect(within(runs).getByText('WriterError: writer returned 503')).toBeTruthy();
    const written = screen.getByRole('region', { name: 'Facts written' });
    const total = written.querySelector('figcaption')!;
    expect(total.textContent).toBe('380 facts, last 48 hours');
    // Hovering an hour reads it out.
    fireEvent.mouseEnter(written.querySelectorAll('.columns-plot span')[0]!);
    expect(total.textContent).toMatch(/^0 facts, \w{3}/);
    expect(screen.getByRole('list', { name: 'Facts by field' }).textContent).toContain('Posted');
    const recent = screen.getByRole('region', { name: 'Latest facts' });
    expect(within(recent).getByRole('link', { name: 'Show HN: Quillwork' }).getAttribute('href')).toBe('/e/rbx%3Alaunch%3Aquill');
    expect(within(recent).getByRole('button', { name: /^Source: Hacker News/ })).toBeTruthy();
    expect(screen.getByText('{"seeds":["frontpage"]}')).toBeTruthy();
  });

  it('404s for unknown workers', async () => {
    renderAt('/workers/nope-connector-000000');
    expect(await screen.findByRole('heading', { name: 'Not in the graph' })).toBeTruthy();
  });

  it('formats durations', () => {
    expect([duration(null), duration(3.14), duration(42), duration(94.2), duration(7322)]).toEqual(['—', '3.1s', '42s', '1m 34s', '2h 2m']);
  });
});

describe('looking after bots', () => {
  const owned: WorkerDetail = { ...DETAIL, id: 'shelf-external-000001', kind: 'external', source: 'shelf', owner: 'ada' };
  const as = (can: object) => ({ 'GET /v0/server': () => ({ rebox: 'v0', name: 'Shelf', description: null, access: 'public', kinds: [], you: { role: 'user', id: 'ada', name: 'Ada', can_read: true, can } }) });
  function page(path: string, can: object, routes: Parameters<typeof mockFetch>[0] = {}) {
    clearCache();
    const m = mockFetch({
      ...as(can),
      'GET /v0/predicates': () => PREDICATES,
      'GET /v0/workers': () => WORKERS,
      'GET /v0/stats/timeseries*': () => ({ buckets: [] }),
      [`GET /v0/workers/${owned.id}`]: () => owned,
      [`GET /v0/workers/${HN}`]: () => DETAIL,
      ...routes,
    });
    render(
      <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }} initialEntries={[path]}>
          <Routes>
            <Route path="/workers" element={<WorkersPage />} />
            <Route path="/workers/:id" element={<WorkerPage />} />
          </Routes>
        </MemoryRouter>
      </ServerProvider>,
    );
    return m;
  }
  const sent = (m: ReturnType<typeof mockFetch>, method: string) => m.calls.filter((c) => c.method === method && c.url.includes('/admin/')).map((c) => c.body);

  it('adds one under a name no other bot has, and shows its token once', async () => {
    const m = page('/workers', { review: true }, { 'POST /v0/admin/workers': () => ({ id: 'hn-2-external-000004', token: 'rbxw_secret' }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Add a bot' }));
    await userEvent.type(screen.getByLabelText('Name'), 'HN');
    await userEvent.type(screen.getByLabelText('What it reads'), 'Front page');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(((await screen.findByLabelText('Token')) as HTMLInputElement).value).toBe('rbxw_secret');
    expect(sent(m, 'POST')).toEqual([{ name: 'hn-2', source: 'hn_2', layers: ['public/hn_2'], owner: 'ada', description: 'Front page' }]);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByLabelText('Token')).toBeNull();
  });

  it('pauses one, and turns it off after asking', async () => {
    const m = page(`/workers/${owned.id}`, { review: true }, { [`PATCH /v0/admin/workers/${owned.id}`]: () => ({}) });
    await userEvent.click(await screen.findByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(sent(m, 'PATCH')).toEqual([{ status: 'paused' }]));
    await userEvent.click(screen.getByRole('button', { name: 'More for this bot' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Turn off for good' }));
    expect(sent(m, 'PATCH')).toHaveLength(1);
    await userEvent.click(await screen.findByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(sent(m, 'PATCH')).toEqual([{ status: 'paused' }, { status: 'revoked' }]));
  });

  it('gives a new token after asking', async () => {
    const m = page(`/workers/${owned.id}`, { review: true }, { [`POST /v0/admin/workers/${owned.id}/token`]: () => ({ token: 'rbxw_next' }) });
    await userEvent.click(await screen.findByRole('button', { name: 'More for this bot' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'New token' }));
    expect(sent(m, 'POST')).toEqual([]);
    await userEvent.click(await screen.findByRole('button', { name: 'Make a new token' }));
    expect(((await screen.findByLabelText('Token')) as HTMLInputElement).value).toBe('rbxw_next');
  });

  it("offers only a pause on the graph's own bots, and nothing to someone who is no steward", async () => {
    page(`/workers/${HN}`, { review: true });
    expect(await screen.findByRole('button', { name: 'Pause' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'More for this bot' })).toBeNull();
    cleanup();
    page(`/workers/${owned.id}`, { suggest: true });
    await screen.findByRole('heading', { level: 1, name: 'Shelf' });
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
  });
});

describe('fact provenance on the entity page', () => {
  it('shows support counts, evidence links with authors, and the worker', async () => {
    const quill = ref('rbx:company:quillwork', 'Quillwork');
    const view = {
      ...ODILE,
      facts: [
        ...ODILE.facts.filter((f) => f.predicate !== 'worked_at'),
        fact({ predicate: 'worked_at', object: quill, value: { title: 'CEO' }, worker: PARSER, support: 2,
          evidence: [{ url: 'javascript:alert(1)', author: 'mallory' }, { url: 'https://x.com/odile/status/9', author: 'odile', quote: 'CEO @quillwork' }] }),
      ],
    };
    renderAt('/e/rbx%3Aperson%3Aodile', { 'GET /v0/entities/rbx%3Aperson%3Aodile': () => view });
    const row = (await screen.findByText('CEO · Founded')).closest('li')!;
    await userEvent.click(within(row).getByRole('button', { name: /^Source:/ }));
    const worked = await screen.findByRole('region', { name: 'Worked at' });
    expect(within(worked).getByText(/2 sources agree/)).toBeTruthy();
    expect(within(worked).getByText('CEO @quillwork')).toBeTruthy();
    expect(within(worked).getByText('odile')).toBeTruthy();
    expect(within(within(worked).getByRole('list', { name: 'Sources' })).getAllByRole('link')).toHaveLength(1);
    const src = within(worked).getByRole('link', { name: 'x.com' });
    expect(src.getAttribute('href')).toBe('https://x.com/odile/status/9');
    expect(src.getAttribute('target')).toBe('_blank');
    expect(src.getAttribute('rel')).toContain('noopener');
    expect(within(worked).getByRole('link', { name: 'Xbio parser' }).getAttribute('href')).toBe(`/workers/${PARSER}`);
    // A fact without a worker or a link still names its source.
    expect(within(screen.getByRole('region', { name: 'Founded' })).queryByText('Added by')).toBeNull();
  });
});
