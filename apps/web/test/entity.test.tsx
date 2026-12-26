import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import userEvent from '@testing-library/user-event';
import { createClient, type ClientOptions, type EntityView } from '../src/api';
import { edgeTotal, groupFacts, sourcesOf } from '../src/lib/facts';
import { buildGraph, withoutKinds } from '../src/lib/graph';
import { ApiContext, clearCache } from '../src/lib/hooks';
import { EntityPage } from '../src/pages/Entity';
import { ODILE, PREDICATES, PRED_INDEX, QUILLWORK, fact, mockFetch, ref } from './fixtures';

/** S13: a hub whose view carries the first 12 of 30 incoming based_in edges, plus counts. */
const SF = ref('rbx:place:san-francisco', 'San Francisco');
const TENANTS = Array.from({ length: 30 }, (_, i) => ref(`rbx:company:t${String(i).padStart(2, '0')}`, `Tenant ${String(i).padStart(2, '0')}`));
const tenantFact = (c: ReturnType<typeof ref>) => fact({ predicate: 'based_in', subject: c, object: SF, source_ref: `t:${c.id}` });
const HUB: EntityView = {
  id: SF.id,
  kind: 'place',
  name: 'San Francisco',
  merged_from: [],
  facts: [fact({ predicate: 'name', value: 'San Francisco', subject: SF })],
  incoming: TENANTS.slice(0, 12).map(tenantFact),
  facts_counts: {},
  incoming_counts: { based_in: 30 },
};

describe('groupFacts', () => {
  it('splits key attributes, other attributes, outgoing and incoming edges', () => {
    const g = groupFacts(QUILLWORK, PRED_INDEX);
    expect(g.key.map((x) => x.predicate)).toEqual(['description', 'website', 'domain', 'yc_batch', 'founded_year']);
    expect(g.attributes).toEqual([]);
    expect(g.outgoing.map((x) => [x.predicate, x.label, x.facts.length])).toEqual([['based_in', 'Based in', 1]]);
    // Incoming groups read from this side and are ordered by size.
    expect(g.incoming.map((x) => [x.predicate, x.label, x.facts.length])).toEqual([
      ['founded', 'Founded by', 2],
      ['worked_at', 'People', 1],
    ]);
    // `name` is the title, never a row.
    expect(g.total).toBe(QUILLWORK.facts.length - 1 + QUILLWORK.incoming.length);
  });

  it('sorts edges current-first, then by most recent start', () => {
    const g = groupFacts(ODILE, PRED_INDEX);
    const worked = g.outgoing.find((x) => x.predicate === 'worked_at')!;
    expect(worked.label).toBe('Worked at');
    expect(worked.facts.map((f) => f.object!.name)).toEqual(['Quillwork', 'Tidewater Labs', 'Halyard Data']);
    expect(g.outgoing[0]!.predicate).toBe('worked_at');
    expect(g.attributes.map((x) => x.label)).toEqual(['Hacker News']);
    expect(g.key.map((x) => x.predicate)).toEqual(['headline']);
  });

  it('marks a total the server stopped counting', () => {
    const g = groupFacts({ ...HUB, incoming_counts: { based_in: 10_000 }, counts_capped: ['based_in'] });
    expect(g.incoming[0]).toMatchObject({ total: 10_000, capped: true });
    expect(groupFacts(HUB).incoming[0]!.capped).toBe(false);
  });

  it('uses the view counts for group totals (S13) and falls back to the facts carried', () => {
    const g = groupFacts(HUB, PRED_INDEX);
    expect(g.incoming.map((x) => [x.predicate, x.facts.length, x.total])).toEqual([['based_in', 12, 30]]);
    expect(g.total).toBe(30);
    expect(edgeTotal(HUB)).toBe(30);
    // Views without counts (older servers, fixtures) count what they carry.
    expect(groupFacts(QUILLWORK, PRED_INDEX).incoming.map((x) => x.total)).toEqual([2, 1]);
    expect(edgeTotal(QUILLWORK)).toBe(4);
  });

  it('draws a few links of a hub, counts the rest, and grows on request', () => {
    const key = `${HUB.id}|in|based_in`;
    const few = buildGraph([HUB], { [key]: 5 });
    expect(few.nodes.filter((n) => !n.more)).toHaveLength(6);
    expect(few.nodes.find((n) => n.more)!.more).toMatchObject({ key, shown: 5, total: 30, kind: 'company' });
    expect(buildGraph([HUB]).nodes.find((n) => n.more)!.more).toMatchObject({ shown: 12, total: 30 });
    const extra = Array.from({ length: 30 }, (_, i) => ({ ...HUB.incoming[0]!, subject: ref(`rbx:company:t${i}`, `T${i}`) }));
    expect(buildGraph([HUB], { [key]: 60 }, { [key]: extra }).nodes.length).toBeGreaterThan(30);
  });

  it('joins several links between two entries into one line, and drops what nothing leads to', () => {
    const g = buildGraph([QUILLWORK]);
    const both = g.links.find((l) => l.id.includes(ODILE.id))!;
    expect(both.facts.map((f) => f.predicate).sort()).toEqual(['founded', 'worked_at']);
    const stranger: EntityView = { ...HUB, id: 'rbx:place:nowhere' };
    expect(buildGraph([QUILLWORK, stranger]).nodes).toHaveLength(g.nodes.length);
    const less = withoutKinds(g, new Set(['person']));
    expect(less.nodes.some((n) => n.entity.kind === 'person')).toBe(false);
    expect(less.nodes[0]!.id).toBe(QUILLWORK.id);
  });

  it('counts facts per source layer', () => {
    expect(sourcesOf(QUILLWORK)).toEqual([
      { source: 'manual', layer: 'public/manual', n: 8 },
      { source: 'wikidata', layer: 'public/wikidata', n: 2 },
    ]);
  });
});

function Where() {
  const l = useLocation();
  return <span data-testid="where">{l.pathname + l.search + l.hash}</span>;
}

function renderEntity(path: string, routes: Parameters<typeof mockFetch>[0], options: ClientOptions = {}) {
  clearCache();
  const m = mockFetch({ 'GET /v0/predicates': () => PREDICATES, ...routes });
  const client = createClient({ ...options, fetch: m.fetch });
  render(
    <ApiContext.Provider value={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/e/:id" element={<EntityPage />} />
        </Routes>
        <Where />
      </MemoryRouter>
    </ApiContext.Provider>,
  );
  return m;
}

describe('EntityPage', () => {
  it('shows and copies the signed-in view of a private session without another request', async () => {
    const user = userEvent.setup();
    const session = ref('local:session:udemo-release', 'Prepare release notes');
    const view: EntityView = {
      ...session,
      merged_from: [],
      facts: [fact({ subject: session, predicate: 'name', value: session.name, layer: 'user/demo/sessions' })],
      incoming: [],
    };
    const id = encodeURIComponent(session.id);
    const m = renderEntity(`/e/${id}`, { [`GET /v0/entities/${id}`]: () => view }, { token: 'demo-token' });
    await user.click(await screen.findByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'View JSON' }));
    const dialog = await screen.findByRole('dialog', { name: 'Entry JSON' });
    const json = JSON.stringify(view, null, 2);
    expect(within(dialog).getByLabelText('JSON').textContent).toBe(json);
    expect(screen.getByTestId('where').textContent).toBe(`/e/${id}#json`);
    await user.click(within(dialog).getByRole('button', { name: 'Copy JSON' }));
    expect(await navigator.clipboard.readText()).toBe(json);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('where').textContent).toBe(`/e/${id}`);
    expect(m.calls.filter((c) => c.url === `/v0/entities/${id}`)).toMatchObject([{ headers: { authorization: 'Bearer demo-token' } }]);
  });

  it('keeps a JSON link and the current lens through a merge redirect', async () => {
    const m = renderEntity(
      '/e/rbx%3Aperson%3Aodile-hn?from=search#json',
      { 'GET /v0/entities/rbx%3Aperson%3Aodile-hn': () => ({ redirect: ODILE.id, entity: ODILE }) },
      { token: 'demo-token', see: 'team' },
    );
    const dialog = await screen.findByRole('dialog', { name: 'Entry JSON' });
    expect(within(dialog).getByLabelText('JSON').textContent).toBe(JSON.stringify(ODILE, null, 2));
    expect(m.calls.find((c) => c.url.startsWith('/v0/entities/'))?.headers['x-rebox-see']).toBe('team');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.getByTestId('where').textContent).toBe('/e/rbx%3Aperson%3Aodile?from=search');
    expect(screen.getByText(/was merged into this entry/)).toBeTruthy();
  });

  it('keeps an inaccessible entry hidden on a direct JSON link', async () => {
    renderEntity('/e/local%3Asession%3Audemo-release#json', {});
    expect(await screen.findByText('Not in the graph')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('lists each tied entry once with its roles and dates, and names every source', async () => {
    renderEntity('/e/rbx%3Aperson%3Aodile', { 'GET /v0/entities/rbx%3Aperson%3Aodile': () => ODILE });
    expect(screen.getByLabelText('Loading entry')).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 1, name: 'Odile Fernsby' })).toBeTruthy();
    expect(screen.getByText('CEO at Quillwork')).toBeTruthy();

    const companies = screen.getByRole('region', { name: 'Companies' });
    const rows = within(companies).getAllByRole('listitem');
    expect(within(companies).getAllByRole('link').map((a) => a.lastChild!.textContent)).toEqual(['Quillwork', 'Tidewater Labs', 'Halyard Data']);
    expect(within(rows[0]!).getByRole('link').getAttribute('href')).toBe('/e/rbx%3Acompany%3Aquillwork');
    expect(within(rows[0]!).getByText('CEO · Founded')).toBeTruthy();
    expect(within(rows[0]!).getByText('Since Jun 2023')).toBeTruthy();
    expect(within(rows[2]!).getByText('Mar 2017 – Aug 2021')).toBeTruthy();

    // The source panel says where each of the row's facts comes from.
    await userEvent.click(within(rows[0]!).getByRole('button', { name: /^Source:/ }));
    const panel = await screen.findByRole('dialog', { name: /^Source:/ });
    expect(within(panel).getByRole('region', { name: 'Worked at' }).textContent).toContain('Wikidata');
    expect(within(panel).getByRole('region', { name: 'Founded' }).textContent).toContain('By hand');

    // One group of a kind keeps the link's own name.
    expect(within(screen.getByRole('region', { name: 'Known by' })).getByRole('link').lastChild!.textContent).toBe('Tomás Reyes-Oduya');
    expect(screen.getByRole('note').textContent).toContain('rbx:person:odile-hn');
    expect(screen.getByRole('link', { name: 'Graph' }).getAttribute('href')).toBe('/e/rbx%3Aperson%3Aodile/graph');
  });

  it('follows merge redirects to the canonical URL', async () => {
    const m = renderEntity('/e/rbx%3Aperson%3Aodile-hn', {
      'GET /v0/entities/rbx%3Aperson%3Aodile-hn': () => ({ redirect: ODILE.id, entity: ODILE }),
      'GET /v0/entities/rbx%3Aperson%3Aodile': () => ODILE,
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Odile Fernsby' })).toBeTruthy();
    await waitFor(() => expect(decodeURIComponent(screen.getByTestId('where').textContent!)).toBe('/e/rbx:person:odile'));
    expect(screen.getByText(/was merged into this entry/).textContent).toContain('rbx:person:odile-hn');
    // The target view was primed from the redirect body: no second fetch.
    expect(m.calls.filter((c) => /^\/v0\/entities\/[^/]+$/.test(c.url)).length).toBe(1);
  });

  it('shows a hub group total and loads the rest from the edges endpoint (S13)', async () => {
    const enc = encodeURIComponent(SF.id);
    const m = renderEntity(`/e/${enc}`, {
      [`GET /v0/entities/${enc}`]: () => HUB,
      [`GET /v0/entities/${enc}/edges?predicate=based_in&dir=in&limit=112`]: () => ({
        edges: TENANTS.slice(0, 20).map(tenantFact),
        next: 'c1',
      }),
      [`GET /v0/entities/${enc}/edges?predicate=based_in&dir=in&limit=100&cursor=c1`]: () => ({
        edges: TENANTS.slice(20).map(tenantFact),
        next: null,
      }),
    });
    const group = await screen.findByRole('region', { name: 'Based here' });
    expect(within(group).getByText('30')).toBeTruthy();
    expect(within(group).getAllByRole('link')).toHaveLength(8);
    // Expanding fetches the first page (the 12 carried edges dedupe).
    await userEvent.click(within(group).getByRole('button', { name: '22 more' }));
    await waitFor(() => expect(within(group).getAllByRole('link')).toHaveLength(20));
    await userEvent.click(within(group).getByRole('button', { name: '10 more' }));
    await waitFor(() => expect(within(group).getAllByRole('link')).toHaveLength(30));
    expect(within(group).getAllByRole('link').map((a) => a.lastChild!.textContent)).toEqual(TENANTS.map((t) => t.name));
    expect(within(group).getByRole('button', { name: 'Show fewer' })).toBeTruthy();
    expect(m.calls.filter((c) => c.url.includes('/edges')).length).toBe(2);
    // The picture of the graph counts every link, and a long list opens as a table.
    expect(screen.getByRole('link', { name: '30 links, open the graph' })).toBeTruthy();
    await userEvent.click(within(group).getByRole('button', { name: 'Open as a table' }));
    expect(screen.getByTestId('where').textContent).toMatch(/^\/t\//);
  });

  it('shows a not-found page for unknown ids', async () => {
    renderEntity('/e/rbx%3Aperson%3Anope', {});
    expect(await screen.findByRole('heading', { name: 'Not in the graph' })).toBeTruthy();
  });
});

describe('EntityPage attributes sidebar (S19)', () => {
  const ACME = ref('rbx:company:acme', 'Acme');
  const preds = [
    ...PREDICATES,
    { id: 'milestone', subject_kinds: ['person', 'company'], object_kind: null, cardinality: 'many', meta: { label: 'Milestone', value_type: 'json', timeline: true } },
    { id: 'funding_round', subject_kinds: ['company'], object_kind: null, cardinality: 'one', meta: { label: 'Funding round', value_type: 'json' } },
  ];
  const ms = (i: number) =>
    fact({
      predicate: 'milestone',
      subject: ACME,
      value: { title: `Acme raised round ${i}`, kind: 'funding', url: `https://news.example/${i}` },
      valid_from: `2026-0${i}-01`,
      layer: 'public/exa_ai',
      source: 'exa_ai',
      source_ref: `exa_parse:a${i}:milestone`,
    });
  const VIEW: EntityView = {
    id: ACME.id,
    kind: 'company',
    name: 'Acme',
    merged_from: [],
    facts: [
      fact({ predicate: 'name', value: 'Acme', subject: ACME }),
      ms(1),
      ms(2),
      ms(3),
      fact({ predicate: 'funding_round', subject: ACME, value: { amount: '$5M', lead: 'Lux', url: 'https://lux.example/acme', note: null } }),
      fact({ predicate: 'x_followers', subject: ACME, value: 1234 }),
    ],
    incoming: [],
  };

  it('leaves milestones to the timeline and never shows raw JSON', async () => {
    const enc = encodeURIComponent(ACME.id);
    renderEntity(`/e/${enc}`, {
      'GET /v0/predicates': () => preds,
      [`GET /v0/entities/${enc}`]: () => VIEW,
      [`GET /v0/entities/${enc}/timeline*`]: () => ({ events: [] }),
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Acme' })).toBeTruthy();
    const facts = screen.getByRole('region', { name: 'Facts' });
    expect(within(facts).queryByText('Milestone')).toBeNull();
    expect(facts.textContent).not.toMatch(/[{}"]/);
    // Other JSON-valued attributes read as compact key: value text.
    expect(within(facts).getByText('amount: $5M · lead: Lux · url: lux.example/acme')).toBeTruthy();
    expect(within(facts).getByText('1,234')).toBeTruthy();
    expect(document.body.textContent).not.toContain('{"title"');
  });
});
